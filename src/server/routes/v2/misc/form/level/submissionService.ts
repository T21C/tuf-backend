import fs from 'fs';
import type { Request } from 'express';
import type { Transaction } from 'sequelize';

import sequelize from '@/config/db.js';
import { safeTransactionRollback } from '@/misc/utils/Utility.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { sseManager, SSE_SOURCES } from '@/misc/utils/server/sse.js';
import { isYsmodOnlyState } from '@/server/submissions/submissionEvidenceRules.js';

import EvidenceService from '@/server/services/data/EvidenceService.js';

import LevelSubmission from '@/models/submissions/LevelSubmission.js';
import LevelSubmissionCreatorRequest from '@/models/submissions/LevelSubmissionCreatorRequest.js';
import LevelSubmissionTeamRequest from '@/models/submissions/LevelSubmissionTeamRequest.js';
import LevelSubmissionSongRequest from '@/models/submissions/LevelSubmissionSongRequest.js';
import LevelSubmissionArtistRequest from '@/models/submissions/LevelSubmissionArtistRequest.js';
import type Artist from '@/models/artists/Artist.js';
import LevelSubmissionEvidence from '@/models/submissions/LevelSubmissionEvidence.js';
import Song from '@/models/songs/Song.js';
import { OAuthProvider, User } from '@/models/index.js';

import { levelSubmissionHook } from '@/server/routes/v2/webhooks/webhook.js';
import { broadcastSubmissionQueueChange } from '@/server/services/submissions/submissionQueueEvents.js';
import { safeSyncPendingSubmissionDocument } from '@/server/services/elasticsearch/indexing/submissionQueueIndex.js';
import {
  isUuidJobId,
  jobProgressService,
} from '@/server/services/core/JobProgressService.js';

import { FormError, formError } from '../shared/errors.js';
import { parseAndSanitizeLevelForm, type LevelFormSanitised } from './dto.js';
import { applyResolvedVideoLinkToPayload } from '../shared/videoUrl.js';
import { computeEvidenceRequirements, validateLevelReferences } from './referenceCheck.js';
import { assertNoDuplicateLevelSubmission } from './duplicateCheck.js';
import { notifyChartSubmission } from '@/server/services/notifications/levelSubmissionNotify.js';
import {
  LevelZipSessionError,
  cancelIngestedLevelZipSession,
  discardIngestedLevelZip,
  ingestOwnedLevelZip,
  type IngestedLevelZip,
  type IngestedLevelZipChart,
} from '@/server/domain/levels/levelZipSessionIngest.js';
import { ingestLevelZipFromUserLink } from '@/server/domain/levels/levelZipUrlIngest.js';
import { encodeZipFilenameForCdn } from '@/server/domain/levels/levelZipFilename.js';

const evidenceService = EvidenceService.getInstance();

export interface CreateLevelSubmissionInput {
  req: Request;
  userId: string;
  formPayload: Record<string, unknown>;
  uploadSessionId: string | null;
  /**
   * Optional client-generated UUID used to stream CDN-upload progress back to
   * the caller over SSE (`GET /v2/jobs/:jobId/stream`). When present and valid,
   * the service claims the job in Redis before calling the CDN and the CDN
   * ingest endpoint will publish live phase/percent updates.
   */
  uploadJobId: string | null;
  evidenceFiles: Express.Multer.File[];
}

export interface CreateLevelSubmissionResult {
  success: true;
  submissionId: number;
  message: string;
  requiresLevelSelection?: boolean;
  fileId?: string | null;
  levelFiles?: Array<{
    name: string;
    relativePath?: string;
    fullPath?: string;
    storagePath?: string;
    size: number;
    hasYouTubeStream: boolean;
    songFilename?: string;
    artist?: string;
    song?: string;
    author?: string;
    difficulty?: number;
    bpm?: number;
  }>;
}

interface SubmissionRowIds {
  submissionId: number;
  songRequestId: number | null;
  artistRequestId: number | null;
}

/**
 * Runs the full validate ➔ CDN upload ➔ DB rows ➔ evidence ➔ hooks pipeline.
 *
 * Design notes:
 * - The slow CDN upload happens *outside* the database transaction so the tx
 *   only wraps quick writes and commits in hundreds of milliseconds instead
 *   of tens of seconds.
 * - All validation is re-run here; `/validate` is purely a client hint.
 * - Failure paths must clean up (a) the CDN file if we got that far and
 *   (b) the upload session workspace. Evidence tempfiles are cleaned up by
 *   the route (they may originate from multer paths that this service
 *   shouldn't touch).
 */
export async function createLevelSubmission(
  input: CreateLevelSubmissionInput,
): Promise<CreateLevelSubmissionResult> {
  const { req, userId, formPayload, uploadSessionId, evidenceFiles } = input;
  const uploadJobId =
    input.uploadJobId && isUuidJobId(input.uploadJobId) ? input.uploadJobId : null;

  const markCdnJobFailed = async (message: string) => {
    if (!uploadJobId) return;
    await jobProgressService
      .patchTrusted(uploadJobId, {
        phase: 'failed',
        error: message,
        percent: null,
      })
      .catch(() => undefined);
  };

  // Phase 1: Parse + pure validation (no DB).
  const resolvedPayload = await applyResolvedVideoLinkToPayload(formPayload);
  const { sanitized, errors } = parseAndSanitizeLevelForm(resolvedPayload);
  if (errors.length > 0) {
    throw formError.bad('Invalid level submission payload', { details: { fields: errors } });
  }

  // Phase 2: DB-backed validation. Short transaction so we fail fast before uploading.
  let songRequiresYsModFlag = false;
  {
    const preTx = await sequelize.transaction();
    try {
      await validateLevelReferences(sanitized, preTx);
      if (sanitized.songId != null) {
        const song = await Song.findByPk(sanitized.songId, {
          attributes: ['verificationState'],
          transaction: preTx,
        });
        songRequiresYsModFlag = isYsmodOnlyState(song?.verificationState);
      } else if (sanitized.isNewSongRequest) {
        songRequiresYsModFlag = isYsmodOnlyState(sanitized.songVerificationState);
      }
      await assertNoDuplicateLevelSubmission(sanitized, userId, preTx);
      const evidence = await computeEvidenceRequirements(sanitized, preTx);
      if (evidence.requiresEvidence && evidenceFiles.length === 0) {
        throw formError.bad('Evidence is required for this submission', { field: 'evidence' });
      }
      await preTx.commit();
    } catch (err) {
      await safeTransactionRollback(preTx);
      throw err;
    }
  }

  // Phase 3: ingest the zip to CDN (chunked upload or import from a submitted link),
  // OUTSIDE the main tx. The stored directDL is always the CDN object.
  let ingested: IngestedLevelZip | null = null;
  let directDLFromCdn: string | null = null;
  let levelFiles: IngestedLevelZipChart[] = [];

  const importUrl = sanitized.directDL.trim() || sanitized.wsLink.trim();
  const importField = sanitized.directDL.trim() ? 'directDL' : 'wsLink';
  if (!uploadSessionId && !importUrl) {
    throw formError.bad('Provide a zip file, download link, or workshop link', { field: 'directDL' });
  }

  const abortFromRequest = abortSignalFromRequest(req);
  try {
    try {
      if (uploadSessionId) {
        ingested = await ingestOwnedLevelZip({
          uploadSessionId,
          userId,
          uploadJobId,
          purpose: 'submission',
          jobKind: 'level_submission_upload',
          jobSource: 'level_submission',
        });
      } else {
        ingested = await ingestLevelZipFromUserLink({
          url: importUrl,
          userId,
          uploadJobId,
          encodedZipFileName: encodeZipFilenameForCdn(sanitized.song, sanitized.artist),
          field: importField,
          signal: abortFromRequest.signal,
        });
      }
    } catch (err) {
      if (err instanceof LevelZipSessionError) {
        if (err.field === 'uploadSessionId') {
          if (err.status === 401) throw formError.unauth(err.message);
          if (err.status === 403) throw formError.forbid(err.message);
          if (err.status === 404) throw formError.notFound(err.message);
          if (err.status === 409) {
            throw formError.conflict(err.message, { field: err.field, details: err.details });
          }
        }
        if (err.status === 413) {
          throw new FormError(413, err.message, { field: err.field, details: err.details });
        }
        throw formError.bad(err.message, { field: err.field, details: err.details });
      }
      throw err;
    }
  } finally {
    abortFromRequest.dispose();
  }

  if (!ingested) {
    throw formError.server('Failed to ingest level zip');
  }

  directDLFromCdn = ingested.directDl;
  levelFiles = ingested.levelFiles;

  if (
    songRequiresYsModFlag &&
    levelFiles.length > 0 &&
    !levelFiles.some((f) => f.hasYouTubeStream)
  ) {
    await markCdnJobFailed('Level is missing the required YSMod (YouTubeStream) flag');
    await discardIngestedLevelZip(ingested);
    throw formError.bad(
      'This song is YSMod-only: the submitted level must require the YouTubeStream mod',
      { field: 'directDL' },
    );
  }

  // Phase 4: DB write transaction — quick, tight, commits before any more I/O.
  let rowIds: SubmissionRowIds;
  let transaction: Transaction | undefined;
  try {
    transaction = await sequelize.transaction();

    rowIds = await createSubmissionRows({
      sanitized,
      userId,
      directDLFromCdn,
      transaction,
    });

    if (evidenceFiles.length > 0) {
      await uploadEvidenceForSubmission({
        submissionId: rowIds.submissionId,
        songRequestId: rowIds.songRequestId,
        artistRequestId: rowIds.artistRequestId,
        evidenceFiles,
        evidenceType: sanitized.evidenceType,
        transaction,
      });
    }

    const submissionWithAssociations = await LevelSubmission.findByPk(rowIds.submissionId, {
      include: [
        { model: LevelSubmissionCreatorRequest, as: 'creatorRequests' },
        { model: LevelSubmissionTeamRequest, as: 'teamRequestData' },
        { model: LevelSubmissionSongRequest, as: 'songRequest' },
        { model: LevelSubmissionArtistRequest, as: 'artistRequests' },
        { model: LevelSubmissionEvidence, as: 'evidence' },
        {
          model: User,
          as: 'levelSubmitter',
          attributes: ['id', 'username', 'playerId', 'nickname', 'avatarUrl'],
          include: [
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

    if (submissionWithAssociations) {
      await notifyChartSubmission({
        outcome: 'submitted',
        submissionId: submissionWithAssociations.id,
        userId: submissionWithAssociations.userId,
        level: {
          song: submissionWithAssociations.song,
          artist: submissionWithAssociations.artist,
          suffix: submissionWithAssociations.suffix,
        },
        actorId: userId,
        transaction,
      });
    }

    await transaction.commit();

    // Phase 5: post-commit side effects. Best-effort, never block the response.
    if (submissionWithAssociations) {
      try {
        await levelSubmissionHook(submissionWithAssociations);
      } catch (hookError) {
        logger.warn('levelSubmissionHook failed:', hookError);
      }
    }

    sseManager.broadcastToSources([SSE_SOURCES.admin], {
      type: 'submissionUpdate',
      data: { action: 'create', submissionId: rowIds.submissionId, submissionType: 'level' },
    });
    broadcastSubmissionQueueChange({
      kind: 'level',
      id: rowIds.submissionId,
      change: 'created',
    });
    await safeSyncPendingSubmissionDocument('level', rowIds.submissionId);

    if (ingested) {
      await cancelIngestedLevelZipSession(ingested);
    }

    if (levelFiles.length > 1) {
      return {
        success: true,
        submissionId: rowIds.submissionId,
        message: 'Level submission saved successfully',
        requiresLevelSelection: true,
        fileId: ingested?.fileId ?? null,
        levelFiles,
      };
    }

    return {
      success: true,
      submissionId: rowIds.submissionId,
      message: 'Level submission saved successfully',
    };
  } catch (err) {
    if (transaction) {
      await safeTransactionRollback(transaction);
    }
    await markCdnJobFailed(err instanceof Error ? err.message : String(err));
    await discardIngestedLevelZip(ingested);
    throw err;
  }
}

async function createSubmissionRows(args: {
  sanitized: LevelFormSanitised;
  userId: string;
  directDLFromCdn: string | null;
  transaction: Transaction;
}): Promise<SubmissionRowIds> {
  const { sanitized, userId, directDLFromCdn, transaction } = args;

  const submission = await LevelSubmission.create(
    {
      artist: sanitized.artist,
      song: sanitized.song,
      suffix: sanitized.suffix,
      songId: sanitized.songId,
      artistId: sanitized.artistId,
      diff: sanitized.diff,
      videoLink: sanitized.videoLink,
      directDL: directDLFromCdn || sanitized.directDL || '',
      userId,
      wsLink: sanitized.wsLink || '',
      notes: sanitized.notes,
      requestedTagIds: sanitized.tagIds.length > 0 ? sanitized.tagIds : null,
      genAiAcknowledged: sanitized.genAiAcknowledged,
      skipAnnouncement: sanitized.skipAnnouncement,
      announceAt: sanitized.announceAt,
      status: 'pending',
      charter: '',
      vfxer: '',
      team: '',
    },
    { transaction },
  );

  if (sanitized.creatorRequests.length > 0) {
    await Promise.all(
      sanitized.creatorRequests.map((request) =>
        LevelSubmissionCreatorRequest.create(
          {
            submissionId: submission.id,
            creatorName: request.creatorName,
            creatorId: request.creatorId ?? null,
            role: request.role,
            isNewRequest: request.isNewRequest ?? false,
          },
          { transaction },
        ),
      ),
    );
  }

  if (sanitized.teamRequest) {
    await LevelSubmissionTeamRequest.create(
      {
        submissionId: submission.id,
        teamName: sanitized.teamRequest.teamName,
        teamId: sanitized.teamRequest.teamId ?? null,
        isNewRequest: sanitized.teamRequest.isNewRequest ?? false,
      },
      { transaction },
    );
  }

  let songRequestId: number | null = null;
  if (sanitized.isNewSongRequest || sanitized.songId) {
    const songRequest = await LevelSubmissionSongRequest.create(
      {
        submissionId: submission.id,
        songId: sanitized.songId,
        songName: sanitized.isNewSongRequest ? sanitized.song : null,
        isNewRequest: sanitized.isNewSongRequest,
        verificationState: sanitized.isNewSongRequest
          ? ((sanitized.songVerificationState as Song['verificationState'] | null) || 'pending')
          : null,
      },
      { transaction },
    );
    songRequestId = songRequest.id;
    await submission.update({ songRequestId: songRequest.id }, { transaction });
  }

  let artistRequestId: number | null = null;
  if (sanitized.artistRequests.length > 0) {
    const createdRequests = await Promise.all(
      sanitized.artistRequests.map((request) =>
        LevelSubmissionArtistRequest.create(
          {
            submissionId: submission.id,
            artistId: request.artistId,
            artistName: request.artistName,
            isNewRequest: request.isNewRequest,
            verificationState: (request.verificationState as Artist['verificationState'] | null) || 'pending',
          },
          { transaction },
        ),
      ),
    );
    if (createdRequests.length > 0) artistRequestId = createdRequests[0].id;
  } else if (sanitized.isNewArtistRequest || sanitized.artistId) {
    const artistRequest = await LevelSubmissionArtistRequest.create(
      {
        submissionId: submission.id,
        artistId: sanitized.artistId,
        artistName: sanitized.isNewArtistRequest ? sanitized.artist : null,
        isNewRequest: sanitized.isNewArtistRequest,
        verificationState: 'pending',
      },
      { transaction },
    );
    artistRequestId = artistRequest.id;
  }

  if (artistRequestId) {
    await submission.update({ artistRequestId }, { transaction });
  }

  return { submissionId: submission.id, songRequestId, artistRequestId };
}

async function uploadEvidenceForSubmission(args: {
  submissionId: number;
  songRequestId: number | null;
  artistRequestId: number | null;
  evidenceFiles: Express.Multer.File[];
  evidenceType: 'song' | 'artist';
  transaction: Transaction;
}): Promise<void> {
  const { submissionId, songRequestId, artistRequestId, evidenceFiles, evidenceType, transaction } =
    args;

  const requestId = evidenceType === 'song' ? songRequestId : artistRequestId;

  const evidenceBuffers = await Promise.all(
    evidenceFiles.map((file) => fs.promises.readFile(file.path)),
  );

  await evidenceService.uploadEvidenceImages(
    submissionId,
    evidenceFiles.map(
      (file, idx) =>
        ({
          buffer: evidenceBuffers[idx],
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
          fieldname: file.fieldname,
        } as Express.Multer.File),
    ),
    evidenceType,
    requestId,
    transaction,
  );
}

function abortSignalFromRequest(req: Request | undefined): { signal?: AbortSignal; dispose: () => void } {
  if (!req) return { dispose: () => undefined };
  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.once('close', onClose);
  return {
    signal: controller.signal,
    dispose: () => {
      req.removeListener('close', onClose);
    },
  };
}

