import type { Request } from 'express';
import { Op, type Transaction } from 'sequelize';

import sequelize from '@/config/db.js';
import { safeTransactionRollback } from '@/misc/utils/Utility.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { sseManager, SSE_SOURCES } from '@/misc/utils/server/sse.js';

import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import Creator from '@/models/credits/Creator.js';
import {
  PassSubmission,
  PassSubmissionJudgements,
  PassSubmissionFlags,
} from '@/models/submissions/PassSubmission.js';
import Pass from '@/models/passes/Pass.js';
import Judgement from '@/models/passes/Judgement.js';
import { OAuthProvider, User } from '@/models/index.js';
import Player from '@/models/players/Player.js';

import {
  computePassScoreV2,
  PassScoreCalculationError,
} from '@/misc/utils/pass/scoreService.js';
import { passSubmissionHook } from '@/server/routes/v2/webhooks/webhook.js';
import { notifyPassSubmissionSubmitted } from '@/server/services/notifications/passSubmissionNotify.js';
import { broadcastSubmissionQueueChange } from '@/server/services/submissions/submissionQueueEvents.js';
import { safeSyncPendingSubmissionDocument } from '@/server/services/elasticsearch/indexing/submissionQueueIndex.js';

import { formError } from '../shared/errors.js';
import { assertPassKeyCountForDifficulty, MAX_PASS_KEY_COUNT } from '@/misc/utils/pass/keyCount.js';
import { isGqOrUqDifficulty } from '@/misc/utils/data/communityTagEligibility.js';
import { collectLevelReferenceIds, rerateComparisonLabel } from '@/misc/utils/data/levelRequestValidation.js';
import { parseAndSanitizePassForm, type PassFormSanitised } from './dto.js';
import { applyResolvedVideoLinkToPayload } from '../shared/videoUrl.js';
import { preparePassJudgementsForPersist } from '@/misc/utils/pass/passEraApply.js';
import { getVideoDetails } from '@/misc/utils/data/videoDetailParser.js';
import { validateDateInput } from '../shared/sanitize.js';

export interface CreatePassSubmissionInput {
  req: Request;
  userId: string;
  formPayload: Record<string, unknown>;
}

export interface CreatePassSubmissionResult {
  success: true;
  submissionId: number;
  message: string;
}

export interface UpdatePassSubmissionInput {
  userId: string;
  submissionId: number;
  formPayload: Record<string, unknown>;
}

export interface UpdatePassSubmissionResult {
  success: true;
  message: string;
  submission: Record<string, unknown>;
}

const OWNER_PASS_INCLUDES = [
  { model: PassSubmissionJudgements, as: 'judgements' },
  { model: PassSubmissionFlags, as: 'flags' },
  {
    model: Player,
    as: 'assignedPlayer',
    required: false,
    attributes: ['id', 'name'],
  },
];

/**
 * Pure-JSON pass submission flow. The pass branch is much simpler than the
 * level branch — no uploads, no evidence, no multi-phase orchestration.
 */
async function attachPassVideoMeta(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const videoLink = typeof payload.videoLink === 'string' ? payload.videoLink : '';
  let details: Awaited<ReturnType<typeof getVideoDetails>> = null;
  if (videoLink) {
    try {
      details = await getVideoDetails(videoLink);
    } catch {
      details = null;
    }
  }

  const apiTitle = typeof details?.title === 'string' ? details.title.trim() : '';
  const payloadTitle = typeof payload.title === 'string' ? payload.title.trim() : '';
  const title = apiTitle || payloadTitle;

  const apiTime = details?.timestamp ? validateDateInput(details.timestamp) : null;
  const payloadTime = validateDateInput(payload.rawTime);
  const rawTime = (apiTime ?? payloadTime ?? new Date()).toISOString();

  return { ...payload, title, rawTime };
}

export async function createPassSubmission(
  input: CreatePassSubmissionInput,
): Promise<CreatePassSubmissionResult> {
  const { userId, formPayload } = input;

  const resolvedPayload = await applyResolvedVideoLinkToPayload(formPayload);
  const withVideoMeta = await attachPassVideoMeta(resolvedPayload);
  const sanitized = parseAndSanitizePassForm(withVideoMeta);

  let transaction: Transaction | undefined;
  try {
    transaction = await sequelize.transaction();

    const level = await loadLevelOr404(sanitized.levelId, transaction);
    try {
      assertPassKeyCountForDifficulty(level.difficulty?.name, sanitized.keyCount);
    } catch (err) {
      throw formError.bad(
        err instanceof Error
          ? err.message
          : `Missing or invalid keyCount — must be an integer between 1 and ${MAX_PASS_KEY_COUNT}`,
        { field: 'keyCount' },
      );
    }
    const feelingExplanation = isGqOrUqDifficulty(level.difficulty?.name)
      ? sanitized.feelingExplanation
      : null;
    if (feelingExplanation) {
      await assertFeelingExplanationComparisons(feelingExplanation, sanitized.levelId, transaction);
    }
    const prepared = preparePassJudgementsForPersist({
      judgements: sanitized.judgements,
      adofaiVersion: sanitized.adofaiVersion,
      isXPerfectMode: sanitized.isXPerfectMode,
      isXPerfectCombined: sanitized.isXPerfectCombined,
      passMetaFlags: 0,
      midspinCount: (level as { midspinCount?: unknown }).midspinCount,
    });
    await assertNoDuplicatePassSubmission(sanitized, prepared, transaction);
    await assertNoDuplicatePass(sanitized, prepared, transaction);

    const { score, accuracy } = computeScoreAndAccuracy(sanitized, prepared.judgements, level);
    if (!Number.isFinite(score) || !Number.isFinite(accuracy)) {
      throw formError.bad('Computed score/accuracy is not a finite number', {
        details: { score, accuracy, levelId: sanitized.levelId },
      });
    }

    const submission = await PassSubmission.create(
      {
        levelId: sanitized.levelId,
        speed: sanitized.speed,
        scoreV2: score,
        accuracy,
        passer: sanitized.passer,
        passerId: sanitized.passerId,
        passerRequest: sanitized.passerRequest,
        feelingDifficulty: sanitized.feelingDifficulty,
        expectedDifficulty: sanitized.expectedDifficulty,
        details: sanitized.details,
        feelingExplanation,
        keyCount: sanitized.keyCount,
        title: sanitized.title,
        videoLink: sanitized.videoLink,
        rawTime: sanitized.rawTime,
        status: 'pending',
        assignedPlayerId: !sanitized.passerRequest ? sanitized.passerId : null,
        userId,
        skipAnnouncement: sanitized.skipAnnouncement,
        announceAt: sanitized.announceAt,
      },
      { transaction },
    );

    await PassSubmissionJudgements.create(
      {
        ...prepared.judgements,
        passSubmissionId: submission.id,
      },
      { transaction },
    );

    await PassSubmissionFlags.upsert(
      {
        passSubmissionId: submission.id,
        is12K: sanitized.is12K,
        isNoHoldTap: sanitized.isNoHoldTap,
        is16K: sanitized.is16K,
        isAdofaiV2: prepared.isAdofaiV2,
        adofaiVersion: sanitized.adofaiVersion,
        isXPerfectMode: prepared.isXPerfectMode,
        isXPerfectCombined: prepared.isXPerfectCombined,
        passMetaFlags: prepared.passMetaFlagsDb,
      },
      { transaction },
    );

    const passObj = await PassSubmission.findByPk(submission.id, {
      include: [
        { model: PassSubmissionJudgements, as: 'judgements' },
        { model: PassSubmissionFlags, as: 'flags' },
        {
          model: Level,
          as: 'level',
          include: [
            { model: Difficulty, as: 'difficulty' },
            {
              model: LevelCredit,
              as: 'levelCredits',
              include: [{ model: Creator, as: 'creator' }],
            },
          ],
        },
        {
          model: User,
          as: 'passSubmitter',
          attributes: ['id', 'username', 'playerId', 'avatarUrl'],
          include: [
            { model: Player, as: 'player' },
            {
              model: OAuthProvider,
              as: 'providers',
              required: false,
              where: { provider: 'discord' },
              attributes: ['id', 'userId', 'provider', 'providerId'],
            },
          ],
        },
      ],
      transaction,
    });

    if (!passObj) throw formError.server('Failed to create pass submission');

    await notifyPassSubmissionSubmitted({
      submission: passObj,
      transaction,
    });

    await transaction.commit();
    transaction = undefined;

    try {
      await passSubmissionHook(passObj, prepared.judgements);
    } catch (hookError) {
      logger.warn('passSubmissionHook failed:', hookError);
    }

    sseManager.broadcastToSources([SSE_SOURCES.admin], {
      type: 'submissionUpdate',
      data: { action: 'create', submissionId: submission.id, submissionType: 'pass' },
    });
    broadcastSubmissionQueueChange({
      kind: 'pass',
      id: submission.id,
      change: 'created',
    });
    await safeSyncPendingSubmissionDocument('pass', submission.id);

    return {
      success: true,
      submissionId: submission.id,
      message: 'Pass submission saved successfully',
    };
  } catch (err) {
    if (transaction) await safeTransactionRollback(transaction);
    throw mapPassSubmissionDbError(err);
  }
}

export async function getOwnedPassSubmission(
  userId: string,
  submissionId: number,
): Promise<Record<string, unknown>> {
  const submission = await PassSubmission.findOne({
    where: { id: submissionId, userId },
    include: [...OWNER_PASS_INCLUDES],
  });
  if (!submission) throw formError.notFound('Submission not found');
  return submission.get({ plain: true }) as Record<string, unknown>;
}

/**
 * Owner update of a pending pass submission. Video URL is resolved/cleaned;
 * upload time and title are not overwritten from video metadata. rawTime comes
 * from the editor as-is when valid, otherwise the stored value is kept.
 */
export async function updatePassSubmission(
  input: UpdatePassSubmissionInput,
): Promise<UpdatePassSubmissionResult> {
  const { userId, submissionId, formPayload } = input;

  const existing = await PassSubmission.findOne({
    where: { id: submissionId, userId },
    include: [...OWNER_PASS_INCLUDES],
  });
  if (!existing) throw formError.notFound('Submission not found');
  if (existing.status !== 'pending') {
    throw formError.bad('Only pending pass submissions can be edited');
  }

  const resolvedPayload = await applyResolvedVideoLinkToPayload(
    flattenEditorPassPayload(formPayload, existing),
  );
  const sanitized = parseAndSanitizePassForm(resolvedPayload);

  let transaction: Transaction | undefined;
  try {
    transaction = await sequelize.transaction();

    const submission = await PassSubmission.findOne({
      where: { id: submissionId, userId },
      include: [...OWNER_PASS_INCLUDES],
      transaction,
    });
    if (!submission) throw formError.notFound('Submission not found');
    if (submission.status !== 'pending') {
      throw formError.bad('Only pending pass submissions can be edited');
    }

    const playerId = sanitized.passerId;
    if (playerId == null) {
      throw formError.bad('Missing or invalid required field: playerId', { field: 'playerId' });
    }
    const player = await Player.findByPk(playerId, { transaction });
    if (!player) throw formError.notFound('Player not found');
    sanitized.passer = player.name;
    sanitized.passerId = player.id;
    sanitized.passerRequest = false;

    const level = await loadLevelOr404(sanitized.levelId, transaction);
    try {
      assertPassKeyCountForDifficulty(level.difficulty?.name, sanitized.keyCount);
    } catch (err) {
      throw formError.bad(
        err instanceof Error
          ? err.message
          : `Missing or invalid keyCount — must be an integer between 1 and ${MAX_PASS_KEY_COUNT}`,
        { field: 'keyCount' },
      );
    }

    const feelingExplanation = isGqOrUqDifficulty(level.difficulty?.name)
      ? submission.feelingExplanation
      : null;

    const prepared = preparePassJudgementsForPersist({
      judgements: sanitized.judgements,
      adofaiVersion: sanitized.adofaiVersion,
      isXPerfectMode: sanitized.isXPerfectMode,
      isXPerfectCombined: sanitized.isXPerfectCombined,
      passMetaFlags: submission.flags?.passMetaFlags ?? 0,
      midspinCount: (level as { midspinCount?: unknown }).midspinCount,
    });
    await assertNoDuplicatePassSubmission(sanitized, prepared, transaction, submission.id);
    await assertNoDuplicatePass(sanitized, prepared, transaction);

    const { score, accuracy } = computeScoreAndAccuracy(sanitized, prepared.judgements, level);
    if (!Number.isFinite(score) || !Number.isFinite(accuracy)) {
      throw formError.bad('Computed score/accuracy is not a finite number', {
        details: { score, accuracy, levelId: sanitized.levelId },
      });
    }

    await submission.update(
      {
        levelId: sanitized.levelId,
        speed: sanitized.speed,
        scoreV2: score,
        accuracy,
        passer: sanitized.passer,
        passerId: sanitized.passerId,
        passerRequest: false,
        feelingDifficulty: sanitized.feelingDifficulty,
        expectedDifficulty: sanitized.expectedDifficulty,
        details: sanitized.details,
        feelingExplanation,
        keyCount: sanitized.keyCount,
        videoLink: sanitized.videoLink,
        rawTime: sanitized.rawTime,
        assignedPlayerId: sanitized.passerId,
        is12K: sanitized.is12K,
        is16K: sanitized.is16K,
        isNoHoldTap: sanitized.isNoHoldTap,
        ...(sanitized.hasAnnouncementRequest
          ? {
              skipAnnouncement: sanitized.skipAnnouncement,
              announceAt: sanitized.announceAt,
            }
          : {}),
      },
      { transaction },
    );

    if (submission.judgements) {
      await submission.judgements.update({ ...prepared.judgements }, { transaction });
    } else {
      await PassSubmissionJudgements.create(
        { ...prepared.judgements, passSubmissionId: submission.id },
        { transaction },
      );
    }

    await PassSubmissionFlags.upsert(
      {
        passSubmissionId: submission.id,
        is12K: sanitized.is12K,
        isNoHoldTap: sanitized.isNoHoldTap,
        is16K: sanitized.is16K,
        isAdofaiV2: prepared.isAdofaiV2,
        adofaiVersion: sanitized.adofaiVersion,
        isXPerfectMode: prepared.isXPerfectMode,
        isXPerfectCombined: prepared.isXPerfectCombined,
        passMetaFlags: prepared.passMetaFlagsDb,
      },
      { transaction },
    );

    await submission.reload({
      include: [...OWNER_PASS_INCLUDES],
      transaction,
    });

    await transaction.commit();
    transaction = undefined;

    sseManager.broadcastToSources([SSE_SOURCES.admin], {
      type: 'submissionUpdate',
      data: {
        action: 'update',
        submissionId: String(submission.id),
        submissionType: 'pass',
      },
    });
    await safeSyncPendingSubmissionDocument('pass', submission.id);

    return {
      success: true,
      message: 'Pass submission updated successfully',
      submission: submission.get({ plain: true }) as Record<string, unknown>,
    };
  } catch (err) {
    if (transaction) await safeTransactionRollback(transaction);
    throw mapPassSubmissionDbError(err);
  }
}

function flattenEditorPassPayload(
  body: Record<string, unknown>,
  existing: PassSubmission,
): Record<string, unknown> {
  const nested =
    body.judgements && typeof body.judgements === 'object'
      ? (body.judgements as Record<string, unknown>)
      : {};
  const vidUploadTime = body.vidUploadTime ?? body.rawTime;
  const rawTime = validateDateInput(vidUploadTime) ?? existing.rawTime ?? new Date();
  const feelingRaw = body.feelingDifficulty ?? body.feelingRating;
  const feelingTrimmed = typeof feelingRaw === 'string' ? feelingRaw.trim() : '';
  return {
    levelId: body.levelId,
    videoLink: body.videoLink,
    title: existing.title || '',
    rawTime,
    passer: existing.passer,
    passerId: body.playerId ?? body.passerId ?? existing.passerId,
    passerRequest: false,
    speed: body.speed,
    feelingDifficulty: feelingTrimmed || existing.feelingDifficulty || '',
    expectedDifficulty: body.expectedDifficulty ?? body.expectedRating,
    details: body.details,
    keyCount: body.keyCount,
    isNoHoldTap: body.isNoHoldTap,
    isAdofaiV2: body.isAdofaiV2,
    adofaiVersion: body.adofaiVersion,
    isXPerfectMode: body.isXPerfectMode,
    isXPerfectCombined: body.isXPerfectCombined,
    earlyDouble: nested.earlyDouble ?? body.earlyDouble,
    earlySingle: nested.earlySingle ?? body.earlySingle,
    ePerfect: nested.ePerfect ?? body.ePerfect,
    perfectMinus: nested.perfectMinus ?? body.perfectMinus,
    perfect: nested.perfect ?? body.perfect,
    perfectPlus: nested.perfectPlus ?? body.perfectPlus,
    lPerfect: nested.lPerfect ?? body.lPerfect,
    lateSingle: nested.lateSingle ?? body.lateSingle,
    lateDouble: nested.lateDouble ?? body.lateDouble,
    skipAnnouncement: body.skipAnnouncement,
    announceAt: body.announceAt,
  };
}

function mapPassSubmissionDbError(err: unknown): unknown {
  const parent = (err as { parent?: { code?: string; sqlMessage?: string }; original?: { code?: string } })
    ?.parent;
  const code = parent?.code || (err as { original?: { code?: string } })?.original?.code;
  if (code === 'ER_WARN_DATA_OUT_OF_RANGE' || code === 'ER_DATA_OUT_OF_RANGE') {
    const msg = parent?.sqlMessage || 'One or more numeric fields are out of range';
    return formError.bad(msg, { details: { code } });
  }
  return err;
}

async function assertFeelingExplanationComparisons(
  text: string,
  excludeLevelId: number,
  transaction: Transaction,
): Promise<void> {
  const ids = collectLevelReferenceIds(text).filter((id) => id !== excludeLevelId);
  if (ids.length === 0) return;
  const levels = await Level.findAll({
    where: { id: { [Op.in]: ids } },
    attributes: ['id', 'song', 'artist', 'suffix', 'toRate'],
    transaction,
  });
  const byId = new Map(levels.map((level) => [level.id, level]));
  for (const id of ids) {
    const level = byId.get(id);
    if (!level?.toRate) continue;
    const label = rerateComparisonLabel(level.artist, level.song, level.suffix);
    throw formError.bad(
      `${label} is currently being rerated, it cannot be used for comparison`,
      { field: 'feelingExplanation', details: { label, levelId: level.id } },
    );
  }
}

async function loadLevelOr404(levelId: number, transaction: Transaction): Promise<Level> {
  const level = await Level.findByPk(levelId, {
    include: [{ model: Difficulty, as: 'difficulty' }],
    transaction,
  });
  if (!level) throw formError.notFound('Level not found');
  if (!level.difficulty) throw formError.notFound('Difficulty not found');
  return level;
}

async function assertNoDuplicatePassSubmission(
  sanitized: PassFormSanitised,
  prepared: ReturnType<typeof preparePassJudgementsForPersist>,
  transaction: Transaction,
  excludeSubmissionId?: number,
): Promise<void> {
  const existingSubmission = await PassSubmission.findOne({
    where: {
      status: 'pending',
      levelId: sanitized.levelId,
      speed: sanitized.speed,
      passer: sanitized.passer,
      passerRequest: sanitized.passerRequest,
      title: sanitized.title,
      videoLink: sanitized.videoLink,
      rawTime: sanitized.rawTime,
      ...(excludeSubmissionId != null ? { id: { [Op.ne]: excludeSubmissionId } } : {}),
    },
    transaction,
  });
  if (!existingSubmission) return;

  const existingJudgements = await PassSubmissionJudgements.findOne({
    where: {
      passSubmissionId: existingSubmission.id,
      ...prepared.judgements,
    },
    transaction,
  });
  const existingFlags = await PassSubmissionFlags.findOne({
    where: {
      passSubmissionId: existingSubmission.id,
      is12K: sanitized.is12K,
      isNoHoldTap: sanitized.isNoHoldTap,
      is16K: sanitized.is16K,
      isAdofaiV2: prepared.isAdofaiV2,
      adofaiVersion: sanitized.adofaiVersion,
      isXPerfectMode: prepared.isXPerfectMode,
    },
    transaction,
  });
  if (existingJudgements && existingFlags) {
    throw formError.bad('Identical submission already exists', {
      details: {
        levelId: sanitized.levelId,
        speed: sanitized.speed,
        videoLink: sanitized.videoLink,
      },
    });
  }
}

async function assertNoDuplicatePass(
  sanitized: PassFormSanitised,
  prepared: ReturnType<typeof preparePassJudgementsForPersist>,
  transaction: Transaction,
): Promise<void> {
  const existingJudgement = await Judgement.findOne({
    where: { ...prepared.judgements },
    transaction,
  });
  if (!existingJudgement) return;

  const existingPass = await Pass.findOne({
    where: {
      id: existingJudgement.id,
      levelId: sanitized.levelId,
      speed: sanitized.speed,
      videoLink: sanitized.videoLink,
      is12K: sanitized.is12K,
      isNoHoldTap: sanitized.isNoHoldTap,
      is16K: sanitized.is16K,
      isAdofaiV2: prepared.isAdofaiV2,
      adofaiVersion: sanitized.adofaiVersion,
      isXPerfectMode: prepared.isXPerfectMode,
    },
    transaction,
  });
  if (existingPass) {
    throw formError.bad(
      'A pass with identical video, judgements, and flags already exists for this level and speed',
      {
        details: {
          levelId: sanitized.levelId,
          speed: sanitized.speed,
          videoLink: sanitized.videoLink,
          title: sanitized.title,
        },
      },
    );
  }
}

function computeScoreAndAccuracy(
  sanitized: PassFormSanitised,
  judgements: PassFormSanitised['judgements'],
  level: Level,
): { score: number; accuracy: number } {
  try {
    const { scoreV2, accuracy } = computePassScoreV2(
      {
        speed: sanitized.speed,
        judgements,
        isNoHoldTap: sanitized.isNoHoldTap,
      },
      level,
    );
    return { score: scoreV2, accuracy };
  } catch (err) {
    if (err instanceof PassScoreCalculationError) {
      throw formError.bad(err.message, {
        details: {
          judgements,
          speed: sanitized.speed,
          levelId: sanitized.levelId,
        },
      });
    }
    throw err;
  }
}
