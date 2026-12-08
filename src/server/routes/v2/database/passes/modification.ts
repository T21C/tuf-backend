import { Router, Request, Response } from 'express';
import { Auth } from '@/server/middleware/auth.js';
import { ApiDoc } from '@/server/middleware/apiDoc.js';
import { standardErrorResponses403404500, standardErrorResponses500, idParamSpec, errorResponseSchema } from '@/server/schemas/v2/database/passes/index.js';
import Pass from '@/models/passes/Pass.js';
import PassLikes from '@/models/passes/PassLikes.js';
import Player from '@/models/players/Player.js';
import Level from '@/models/levels/Level.js';
import Judgement from '@/models/passes/Judgement.js';
import Difficulty from '@/models/levels/Difficulty.js';
import { logger } from '@/server/services/core/LoggerService.js';
import sequelize, { getSequelizeForModelGroup } from '@/config/db.js';
import { CacheInvalidation } from '@/server/middleware/cache.js';
import { updateWorldsFirstFlags, updateWorldsFirstPPStatus } from './index.js';
import { safeTransactionRollback, sanitizeTextInput } from '@/misc/utils/Utility.js';
import { LARGE_TEXT_MAX } from '@/misc/utils/textLimits.js';
import { optionalReasonFromBody, sanitizePassDetails } from '@/server/routes/v2/misc/form/shared/sanitize.js';
import { IJudgements, unwrapJudgements } from '@/misc/utils/pass/CalcAcc.js';
import { isWrongJudgementFromChart } from '@/misc/utils/pass/wrongJudgementSync.js';
import {
  computePassScoreV2,
  PassScoreCalculationError,
} from '@/misc/utils/pass/scoreService.js';
import { sanitizeJudgements } from '@/misc/utils/pass/SanitizeJudgements.js';
import { parseAdofaiVersion } from '@/misc/utils/pass/adofaiVersion.js';
import { preparePassJudgementsForPersist } from '@/misc/utils/pass/passEraApply.js';
import { deriveKeyFlags, MAX_PASS_KEY_COUNT, normalizeKeyCount } from '@/misc/utils/pass/keyCount.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import { User } from '@/models/index.js';
import Creator from '@/models/credits/Creator.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import Team from '@/models/credits/Team.js';
import { notifyPassLifecycle } from '@/server/services/notifications/passSubmissionNotify.js';
import { NOTIFICATION_TYPES } from '@/server/services/notifications/types.js';

const elasticsearchService = ElasticsearchService.getInstance();
const router = Router();

function buildKeyCountUpdateFields(keyCountBody: unknown): {
  keyCount: number | null;
  is12K: boolean;
  is16K: boolean;
} {
  const keyCount = normalizeKeyCount(keyCountBody);
  const derived = deriveKeyFlags(keyCount);
  return { keyCount, is12K: derived.is12K, is16K: derived.is16K };
}

router.put(
  '/:id([0-9]{1,20})',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'updatePass',
    summary: 'Update pass',
    description: 'Update a pass by ID (super admin). Body: levelId, vidUploadTime, speed, feelingRating, expectedRating, details, vidTitle, videoLink, is12K, is16K, isNoHoldTap, accuracy, scoreV2, isDeleted, judgements, playerId, isAnnounced, isDuplicate, isAdofaiV2, adofaiVersion, isXPerfectMode, isXPerfectCombined. Recalculates accuracy/score when judgements or era/X-Perfect fields provided.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'Pass fields to update', schema: { type: 'object' } },
    responses: { 200: { description: 'Updated pass' }, 404: { description: 'Pass not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    let sanitizedDetails: string | null | undefined;
    if (req.body.details !== undefined) {
      try {
        sanitizedDetails = sanitizePassDetails(req.body.details);
      } catch (err: any) {
        if (err?.code === 400) {
          return res.status(400).json({ error: err.error });
        }
        throw err;
      }
    }

    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const {id} = req.params;
      let {
        levelId,
        vidUploadTime,
        speed,
        feelingRating,
        expectedRating,
        keyCount,
        vidTitle,
        videoLink,
        is12K,
        is16K,
        isNoHoldTap,
        accuracy,
        scoreV2,
        isDeleted,
        judgements,
        playerId,
        isAnnounced,
        isDuplicate,
        isAdofaiV2,
        adofaiVersion,
        isXPerfectMode,
        isXPerfectCombined,
      } = req.body;


      // First fetch the pass with its current level data
      const pass = await Pass.findOne({
        where: {id: parseInt(id)},
        include: [
          {
            model: Level,
            as: 'level',
            include: [
              {
                model: Difficulty,
                as: 'difficulty',
                attributes: ['id', 'baseScore'],
              },
              {
                model: LevelCredit,
                as: 'levelCredits',
                include: [{
                  model: Creator,
                  as: 'creator',
                }],
              },
              {
                model: Team,
                as: 'teamObject',
              },
            ],
          },
          {
            model: Player,
            as: 'player',
          },
          {
            model: Judgement,
            as: 'judgements',
          },
        ],
        transaction,
      });

      if (!pass) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Pass not found'});
      }
      const oldPass = pass.dataValues;
      levelId = levelId || pass.levelId;

      const keyCountFields =
        keyCount !== undefined ? buildKeyCountUpdateFields(keyCount) : null;

      // If levelId is changing, fetch the new level data and check for duplicates
      let newLevel = null;
      if (levelId !== pass.levelId) {
        newLevel = await Level.findOne({
          where: {id: levelId},
          include: [
            {
              model: Difficulty,
              as: 'difficulty',
              attributes: ['id', 'baseScore'],
            },
            {
              model: LevelCredit,
              as: 'levelCredits',
              include: [{
                model: Creator,
                as: 'creator',
              }],
            },
            {
              model: Team,
              as: 'teamObject',
            },
          ],
          transaction,
        });

        if (!newLevel) {
          await safeTransactionRollback(transaction);
          return res.status(404).json({error: 'New level not found'});
        }
      }

      const resolvedAdofaiVersion =
        adofaiVersion !== undefined
          ? parseAdofaiVersion(adofaiVersion)
          : isAdofaiV2 !== undefined
            ? (isAdofaiV2 ? 1 : parseAdofaiVersion(pass.adofaiVersion) === 1 ? 2 : parseAdofaiVersion(pass.adofaiVersion))
            : parseAdofaiVersion(pass.adofaiVersion);
      const resolvedXPerfectMode =
        isXPerfectMode !== undefined ? !!isXPerfectMode : !!pass.isXPerfectMode;
      const resolvedXPerfectCombined =
        isXPerfectCombined !== undefined ? !!isXPerfectCombined : !!pass.isXPerfectCombined;
      const shouldRecalcJudgements =
        !!judgements ||
        adofaiVersion !== undefined ||
        isXPerfectMode !== undefined ||
        isXPerfectCombined !== undefined ||
        isAdofaiV2 !== undefined;

      if (shouldRecalcJudgements) {
        const rawJudgements: IJudgements = judgements
          ? sanitizeJudgements(judgements)
          : unwrapJudgements(pass.judgements);
        const levelData = newLevel || pass.level;
        const prepared = preparePassJudgementsForPersist({
          judgements: rawJudgements,
          adofaiVersion: resolvedAdofaiVersion,
          isXPerfectMode: resolvedXPerfectMode,
          isXPerfectCombined: resolvedXPerfectCombined,
          passMetaFlags: pass.passMetaFlags,
          midspinCount: (levelData as { midspinCount?: unknown } | null)?.midspinCount,
        });
        logger.debug('updatedJudgements', prepared.judgements);

        await Judgement.update(
          { ...prepared.judgements },
          {
            where: { id: parseInt(id) },
            transaction,
          },
        );

        if (!levelData || !levelData.difficulty) {
          await safeTransactionRollback(transaction);
          return res
            .status(500)
            .json({error: 'Level or difficulty data not found'});
        }

        let calculatedAccuracy: number;
        let calculatedScore: number;
        try {
          ({ accuracy: calculatedAccuracy, scoreV2: calculatedScore } =
            computePassScoreV2(
              {
                speed: speed || pass.speed || 1.0,
                judgements: prepared.judgements,
                isNoHoldTap:
                  isNoHoldTap !== undefined
                    ? isNoHoldTap
                    : pass.isNoHoldTap || false,
              },
              levelData,
            ));
        } catch (err) {
          await safeTransactionRollback(transaction);
          if (err instanceof PassScoreCalculationError) {
            return res.status(400).json({ error: err.message });
          }
          throw err;
        }

        await pass.update(
          {
            levelId: levelId || pass.levelId,
            vidUploadTime: vidUploadTime || pass.vidUploadTime,
            speed: speed || pass.speed,
            feelingRating:
              feelingRating !== undefined ? sanitizeTextInput(feelingRating) : pass.feelingRating,
            expectedRating:
              expectedRating !== undefined
                ? expectedRating
                  ? sanitizeTextInput(expectedRating)
                  : null
                : pass.expectedRating,
            details: sanitizedDetails !== undefined ? sanitizedDetails : pass.details,
            ...(keyCountFields ?? {}),
            vidTitle: vidTitle !== undefined ? sanitizeTextInput(vidTitle) : pass.vidTitle,
            videoLink: videoLink !== undefined ? sanitizeTextInput(videoLink) : pass.videoLink,
            is12K:
              keyCountFields !== null
                ? keyCountFields.is12K
                : is12K !== undefined
                  ? is12K
                  : pass.is12K,
            is16K:
              keyCountFields !== null
                ? keyCountFields.is16K
                : is16K !== undefined
                  ? is16K
                  : pass.is16K,
            isNoHoldTap:
              isNoHoldTap !== undefined ? isNoHoldTap : pass.isNoHoldTap,
            accuracy: calculatedAccuracy,
            scoreV2: calculatedScore,
            isDeleted: isDeleted !== undefined ? isDeleted : pass.isDeleted,
            playerId: playerId || pass.playerId,
            isAnnounced: isAnnounced !== undefined ? isAnnounced : pass.isAnnounced,
            isDuplicate: isDuplicate !== undefined ? isDuplicate : pass.isDuplicate,
            isDuplicateOverridden:
              isDuplicate !== undefined && Boolean(isDuplicate) !== Boolean(pass.isDuplicate)
                ? true
                : pass.isDuplicateOverridden,
            isAdofaiV2: prepared.isAdofaiV2,
            adofaiVersion: resolvedAdofaiVersion,
            isXPerfectMode: prepared.isXPerfectMode,
            isXPerfectCombined: prepared.isXPerfectCombined,
            passMetaFlags: prepared.passMetaFlagsDb,
            isWrongJudgement: isWrongJudgementFromChart(
              prepared.judgements,
              newLevel || pass.level,
            ),
          },
          {transaction},
        );
      } else {
        await pass.update(
          {
            levelId: levelId || pass.levelId,
            vidUploadTime: vidUploadTime || pass.vidUploadTime,
            speed: speed || pass.speed,
            feelingRating:
              feelingRating !== undefined ? sanitizeTextInput(feelingRating) : pass.feelingRating,
            expectedRating:
              expectedRating !== undefined
                ? expectedRating
                  ? sanitizeTextInput(expectedRating)
                  : null
                : pass.expectedRating,
            details: sanitizedDetails !== undefined ? sanitizedDetails : pass.details,
            ...(keyCountFields ?? {}),
            vidTitle: vidTitle !== undefined ? sanitizeTextInput(vidTitle) : pass.vidTitle,
            videoLink: videoLink !== undefined ? sanitizeTextInput(videoLink) : pass.videoLink,
            is12K:
              keyCountFields !== null
                ? keyCountFields.is12K
                : is12K !== undefined
                  ? is12K
                  : pass.is12K,
            is16K:
              keyCountFields !== null
                ? keyCountFields.is16K
                : is16K !== undefined
                  ? is16K
                  : pass.is16K,
            isNoHoldTap:
              isNoHoldTap !== undefined ? isNoHoldTap : pass.isNoHoldTap,
            accuracy: accuracy !== undefined ? accuracy : pass.accuracy,
            scoreV2: scoreV2 !== undefined ? scoreV2 : pass.scoreV2,
            isDeleted: isDeleted !== undefined ? isDeleted : pass.isDeleted,
            playerId: playerId || pass.playerId,
            isAnnounced: isAnnounced !== undefined ? isAnnounced : pass.isAnnounced,
            isDuplicate: isDuplicate !== undefined ? isDuplicate : pass.isDuplicate,
            isDuplicateOverridden:
              isDuplicate !== undefined && Boolean(isDuplicate) !== Boolean(pass.isDuplicate)
                ? true
                : pass.isDuplicateOverridden,
            isAdofaiV2: isAdofaiV2 !== undefined ? isAdofaiV2 : pass.isAdofaiV2,
            isWrongJudgement: isWrongJudgementFromChart(
              pass.judgements,
              newLevel || pass.level,
            ),
          },
          {transaction},
        );
      }

      const wfFieldsChanged = vidUploadTime || levelId !== oldPass.levelId;
      const ppAccuracyChanged = shouldRecalcJudgements || accuracy !== undefined;

      if (wfFieldsChanged) {
        const ownerId = Number(playerId || pass.playerId) || undefined;
        if (levelId !== oldPass.levelId) {
          await updateWorldsFirstFlags(oldPass.levelId, transaction, Number(oldPass.playerId) || ownerId);
        }
        await updateWorldsFirstFlags(levelId, transaction, ownerId);
      } else if (ppAccuracyChanged) {
        await updateWorldsFirstPPStatus(levelId, transaction, Number(playerId || pass.playerId) || undefined);
      }

      // Fetch the updated pass
      const updatedPass = await Pass.findOne({
        where: {id: parseInt(id)},
        include: [
          {
            model: Level,
            as: 'level',
            include: [
              {
                model: Difficulty,
                as: 'difficulty',
              },
              {
                model: LevelCredit,
                as: 'levelCredits',
                include: [{
                  model: Creator,
                  as: 'creator',
                }],
              },
              {
                model: Team,
                as: 'teamObject',
              },
            ],
          },
          {
            model: Judgement,
            as: 'judgements',
          },
          {
            model: Player,
            as: 'player',
            attributes: ['id', 'name', 'country', 'isBanned'],
          },
        ],
        transaction,
      });

      await notifyPassLifecycle({
        type: NOTIFICATION_TYPES.PassModified,
        pass: {
          id: Number(updatedPass?.id ?? id),
          playerId: updatedPass?.playerId ?? updatedPass?.player?.id ?? pass.playerId,
          levelId: Number(updatedPass?.levelId ?? pass.levelId),
          level: updatedPass?.level ?? pass.level,
        },
        actorId: req.user?.id ?? null,
        transaction,
      });

      await transaction.commit();

      elasticsearchService.indexPass(parseInt(id)).catch((error) => {
        logger.error(`[Passes PUT] Error reindexing pass in ES for pass ID: ${id}:`, error);
      });

      // Reindex player in Elasticsearch
      if (updatedPass?.player?.id) {
        elasticsearchService.reindexPlayers([updatedPass.player.id]).catch(error => {
          logger.error(`[Passes PUT] Error reindexing player in ES for player ID: ${updatedPass?.player?.id}:`, error);
        });
      }

      if (oldPass.levelId !== updatedPass?.levelId) {
        // eslint-disable-next-line @typescript-eslint/no-floating-promises
        elasticsearchService.indexLevel(oldPass.levelId);
      }


      return res.json(updatedPass);
    } catch (error) {
      logger.error(`[Passes PUT] Error updating pass ID: ${req.params.id}:`, error);
      try {
        await safeTransactionRollback(transaction);

      } catch (rollbackError) {
        logger.error('[Passes PUT] Error rolling back transaction:', rollbackError);
      }
      return res.status(500).json({
        error: 'Failed to update pass',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);

router.delete(
  '/:id([0-9]{1,20})',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'deletePass',
    summary: 'Soft-delete pass',
    description: 'Soft-delete a pass by ID (super admin). Sets isDeleted = true; world\'s first and player stats are updated. Optional body: { reason } included in the player notification.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: {
      description: 'Optional reason shown to the pass owner.',
      schema: {
        type: 'object',
        properties: { reason: { type: 'string', maxLength: LARGE_TEXT_MAX } },
      },
    },
    responses: { 200: { description: 'Deleted pass and message' }, 404: { description: 'Pass not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
      let transaction: any;

      try {
        transaction = await sequelize.transaction();
        const id = parseInt(req.params.id);

        const pass = await Pass.findOne({
          where: {id},
          include: [
            {
              model: Level,
              as: 'level',
              include: [
                {
                  model: Difficulty,
                  as: 'difficulty',
                },
                {
                  model: Team,
                  as: 'teamObject',
                },
              ],
            },
            {
              model: Player,
              as: 'player',
              attributes: ['id', 'name', 'country', 'isBanned'],
            },
            {
              model: Judgement,
              as: 'judgements',
            },
          ],
          transaction,
        });

        if (!pass) {
          await safeTransactionRollback(transaction);
          return res.status(404).json({error: 'Pass not found'});
        }

        // Store levelId and playerId before deleting
        const levelId = pass.levelId;
        const playerId = pass.player?.id;

        // Soft delete the pass
        await Pass.update(
          {isDeleted: true},
          {
            where: {id},
            transaction,
          },
        );

        // Update world's first / world's first PP status for this level
        await updateWorldsFirstFlags(levelId, transaction, Number(pass.playerId ?? playerId) || undefined);

        // Reload the pass to get updated data
        await pass.reload({
          include: [
            {
              model: Level,
              as: 'level',
              include: [
                {
                  model: Difficulty,
                  as: 'difficulty',
                },
                {
                  model: LevelCredit,
                  as: 'levelCredits',
                  include: [{
                    model: Creator,
                    as: 'creator',
                  }],
                },
                {
                  model: Team,
                  as: 'teamObject',
                },
              ],
            },
            {
              model: Player,
              as: 'player',
              attributes: ['id', 'name', 'country', 'isBanned'],
            },
            {
              model: Judgement,
              as: 'judgements',
            },
          ],
          transaction,
        });

        await notifyPassLifecycle({
          type: NOTIFICATION_TYPES.PassDeleted,
          pass: {
            id: pass.id,
            playerId: pass.playerId ?? pass.player?.id,
            levelId: pass.levelId,
            level: pass.level,
          },
          actorId: req.user?.id ?? null,
          reason: optionalReasonFromBody(req.body),
          transaction,
        });

        await transaction.commit();
        // Reindex player in Elasticsearch
        if (playerId) {
          await elasticsearchService.reindexPlayers([playerId]);
        }
        return res.json({
          message: 'Pass soft deleted successfully',
          pass: pass,
        });
      } catch (error) {
        await safeTransactionRollback(transaction);
        logger.error('Error soft deleting pass:', error);
        return res.status(500).json({error: 'Failed to soft delete pass'});
      }
    },
);

router.patch(
  '/:id([0-9]{1,20})/restore',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'restorePass',
    summary: 'Restore pass',
    description: 'Restore a soft-deleted pass by ID (super admin). Sets isDeleted = false; world\'s first and player stats updated.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Restored pass and message' }, 404: { description: 'Pass not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
      let transaction: any;

      try {
        transaction = await sequelize.transaction();
        const id = parseInt(req.params.id);

        const pass = await Pass.findOne({
          where: {id},
          include: [
            {
              model: Level,
              as: 'level',
              include: [
                {
                  model: Difficulty,
                  as: 'difficulty',
                },
                {
                  model: LevelCredit,
                  as: 'levelCredits',
                  include: [{
                    model: Creator,
                    as: 'creator',
                  }],
                },
                {
                  model: Team,
                  as: 'teamObject',
                },
              ],
            },
            {
              model: Player,
              as: 'player',
              attributes: ['id', 'name', 'country', 'isBanned'],
            },
          ],
          transaction,
        });

        if (!pass) {
          await safeTransactionRollback(transaction);
          return res.status(404).json({error: 'Pass not found'});
        }

        // Store levelId and playerId
        const levelId = pass.levelId;
        const playerId = pass.player?.id;

        // Restore the pass
        await Pass.update(
          {isDeleted: false},
          {
            where: {id},
            transaction,
          },
        );

        // Update world's first / world's first PP status for this level
        await updateWorldsFirstFlags(levelId, transaction, Number(pass.playerId ?? playerId) || undefined);

        await notifyPassLifecycle({
          type: NOTIFICATION_TYPES.PassRestored,
          pass: {
            id: pass.id,
            playerId: pass.playerId ?? playerId,
            levelId: pass.levelId,
            level: pass.level,
          },
          actorId: req.user?.id ?? null,
          transaction,
        });

        await transaction.commit();

        await elasticsearchService.indexLevel(pass.level!);
        // Reindex player in Elasticsearch
        if (playerId) {
          await elasticsearchService.reindexPlayers([playerId]);
        }

        return res.json({
          message: 'Pass restored successfully',
          pass: pass,
        });
      } catch (error) {
        await safeTransactionRollback(transaction);
        logger.error('Error restoring pass:', error);
        return res.status(500).json({error: 'Failed to restore pass'});
      }
    },
);

router.patch(
  '/:id([0-9]{1,20})/toggle-hidden',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'togglePassHidden',
    summary: 'Toggle pass visibility',
    description: 'Toggle isHidden for a pass. Caller must own the pass (same playerId as authenticated user).',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Updated pass with isHidden toggled' }, 401: { description: 'Authentication required' }, 403: { description: 'Not pass owner' }, 404: { description: 'Pass not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const id = parseInt(req.params.id);
      const user = req.user;

      if (!user || !user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Find the pass
      const pass = await Pass.findOne({
        where: { id },
        include: [
          {
            model: Player,
            as: 'player',
            attributes: ['id'],
          },
        ],
        transaction,
      });

      if (!pass) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Pass not found' });
      }

      // Check if user owns this pass
      if (pass.playerId !== user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(403).json({ error: 'You can only hide your own passes' });
      }

      // Toggle isHidden
      const newIsHidden = !pass.isHidden;
      await pass.update(
        { isHidden: newIsHidden },
        { transaction }
      );

      await transaction.commit();
      const { signalBadgeDirt } = await import('@/server/services/badges/index.js');
      signalBadgeDirt({
        players: pass.playerId ? [Number(pass.playerId)] : [],
        levels: pass.levelId ? [Number(pass.levelId)] : [],
      });

      // Reindex the pass in Elasticsearch; also reindex player because visibility affects stats
      await elasticsearchService.indexPass(pass.id);
      if (pass.playerId) {
        await elasticsearchService.reindexPlayers([pass.playerId]);
      }

      return res.json({
        message: `Pass ${newIsHidden ? 'hidden' : 'unhidden'} successfully`,
        pass: {
          ...pass.toJSON(),
          isHidden: newIsHidden,
        },
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error toggling pass hidden status:', error);
      return res.status(500).json({ error: 'Failed to toggle pass hidden status' });
    }
  },
);

const FEELING_RATING_MAX_LENGTH = 500;

router.patch(
  '/:id([0-9]{1,20})/feeling-rating',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'updatePassFeelingRating',
    summary: 'Update pass feeling rating',
    description: 'Update feelingRating for a pass. Caller must own the pass (same playerId as authenticated user). feelingRating is required and may be any non-empty text up to 500 characters.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: {
      description: 'New feeling rating',
      schema: {
        type: 'object',
        required: ['feelingRating'],
        properties: { feelingRating: { type: 'string', maxLength: FEELING_RATING_MAX_LENGTH } },
      },
    },
    responses: {
      200: { description: 'Updated pass with feelingRating' },
      400: { description: 'Missing, empty, or too long feeling rating' },
      401: { description: 'Authentication required' },
      403: { description: 'Not pass owner' },
      404: { description: 'Pass not found' },
      ...standardErrorResponses500,
    },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const id = parseInt(req.params.id);
      const user = req.user;

      if (!user || !user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(401).json({ error: 'Authentication required' });
      }

      const rawFeelingRating = req.body?.feelingRating;
      if (rawFeelingRating === undefined || rawFeelingRating === null) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'feelingRating is required' });
      }

      const sanitized = sanitizeTextInput(
        typeof rawFeelingRating === 'string' ? rawFeelingRating : String(rawFeelingRating),
      );

      if (!sanitized) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'feelingRating cannot be empty' });
      }
      if (sanitized.length > FEELING_RATING_MAX_LENGTH) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'feelingRating is too long' });
      }

      const pass = await Pass.findOne({
        where: { id },
        include: [
          {
            model: Player,
            as: 'player',
            attributes: ['id'],
          },
        ],
        transaction,
      });

      if (!pass) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Pass not found' });
      }

      if (pass.playerId !== user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(403).json({ error: 'You can only update feeling rating on your own passes' });
      }

      await pass.update({ feelingRating: sanitized }, { transaction });

      await transaction.commit();

      await elasticsearchService.indexPass(pass.id);

      return res.json({
        message: 'Feeling rating updated successfully',
        pass: {
          ...pass.toJSON(),
          feelingRating: sanitized,
        },
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating pass feeling rating:', error);
      return res.status(500).json({ error: 'Failed to update pass feeling rating' });
    }
  },
);

router.patch(
  '/:id([0-9]{1,20})/self',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'updateOwnPass',
    summary: 'Update own pass details',
    description: 'Update player-managed fields on a pass the caller owns: feelingRating, expectedRating, details, and keyCount. Does not change score, video, or judgements. feelingRating is required and may be any non-empty text up to 500 characters. expectedRating and details are optional. keyCount is optional and, when set, must be an integer from 1 to 64; is12K and is16K are derived from it.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: {
      description: 'Player-managed pass fields',
      schema: {
        type: 'object',
        required: ['feelingRating'],
        properties: {
          feelingRating: { type: 'string', maxLength: FEELING_RATING_MAX_LENGTH },
          expectedRating: { type: 'string', nullable: true },
          details: { type: 'string', nullable: true },
          keyCount: { type: 'integer', nullable: true, minimum: 1, maximum: MAX_PASS_KEY_COUNT },
        },
      },
    },
    responses: {
      200: { description: 'Updated pass' },
      400: { description: 'Invalid feeling rating, details, or key count' },
      401: { description: 'Authentication required' },
      403: { description: 'Not pass owner' },
      404: { description: 'Pass not found' },
      ...standardErrorResponses500,
    },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      const rawFeeling = req.body?.feelingRating;
      if (rawFeeling === undefined || rawFeeling === null) {
        return res.status(400).json({ error: 'feelingRating is required' });
      }
      const feelingRating = sanitizeTextInput(
        typeof rawFeeling === 'string' ? rawFeeling : String(rawFeeling),
      );
      if (!feelingRating) {
        return res.status(400).json({ error: 'feelingRating cannot be empty' });
      }
      if (feelingRating.length > FEELING_RATING_MAX_LENGTH) {
        return res.status(400).json({ error: 'feelingRating is too long' });
      }

      const rawExpected = req.body?.expectedRating;
      let expectedRating: string | null = null;
      if (rawExpected !== undefined && rawExpected !== null && rawExpected !== '') {
        if (typeof rawExpected !== 'string') {
          return res.status(400).json({ error: 'expectedRating must be a string' });
        }
        expectedRating = sanitizeTextInput(rawExpected) || null;
      }

      let details: string | null;
      try {
        details = sanitizePassDetails(req.body?.details ?? null);
      } catch (err: any) {
        if (err?.code === 400) {
          return res.status(400).json({ error: err.error });
        }
        throw err;
      }

      const rawKeyCount = req.body?.keyCount;
      let keyCount: number | null = null;
      if (rawKeyCount !== undefined && rawKeyCount !== null && rawKeyCount !== '') {
        keyCount = normalizeKeyCount(rawKeyCount);
        if (keyCount === null) {
          return res.status(400).json({
            error: `keyCount must be an integer between 1 and ${MAX_PASS_KEY_COUNT}`,
          });
        }
      }
      const keyFlags = deriveKeyFlags(keyCount);

      transaction = await sequelize.transaction();
      const id = parseInt(req.params.id);
      const user = req.user;

      if (!user || !user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(401).json({ error: 'Authentication required' });
      }

      const pass = await Pass.findOne({
        where: { id },
        include: [
          {
            model: Player,
            as: 'player',
            attributes: ['id'],
          },
        ],
        transaction,
      });

      if (!pass) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Pass not found' });
      }

      if (pass.playerId !== user.playerId) {
        await safeTransactionRollback(transaction);
        return res.status(403).json({ error: 'You can only update your own passes' });
      }

      const update = {
        feelingRating,
        expectedRating,
        details,
        keyCount,
        is12K: keyFlags.is12K,
        is16K: keyFlags.is16K,
      };
      await pass.update(update, { transaction });
      await transaction.commit();

      await elasticsearchService.indexPass(pass.id);

      return res.json({
        message: 'Pass updated successfully',
        pass: {
          ...pass.toJSON(),
          ...update,
        },
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating own pass:', error);
      return res.status(500).json({ error: 'Failed to update pass' });
    }
  },
);

router.put(
  '/:id([0-9]{1,20})/like',
  Auth.verified(),
  ApiDoc({
    operationId: 'putPassLike',
    summary: 'Like/unlike pass',
    description: 'Like or unlike a pass (action: "like" | "unlike").',
    tags: ['Database', 'Passes'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'action: "like" | "unlike"', schema: { type: 'object', properties: { action: { type: 'string', enum: ['like', 'unlike'] } }, required: ['action'] }, required: true },
    responses: { 200: { description: 'Like updated' }, 400: { schema: errorResponseSchema }, 401: { schema: errorResponseSchema }, ...standardErrorResponses403404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    if (!req.user) {
      return res.status(401).json({error: 'Unauthorized'});
    }
    try {
      const passesSequelize = getSequelizeForModelGroup('passes');
      transaction = await passesSequelize.transaction();
      const passId = parseInt(req.params.id);
      const {action} = req.body;

      if (!action || !['like', 'unlike'].includes(action)) {
        await safeTransactionRollback(transaction);
        return res
          .status(400)
          .json({error: 'Invalid action. Must be "like" or "unlike"'});
      }

      const pass = await Pass.findByPk(passId, {transaction});
      if (!pass) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Pass not found'});
      }

      if (pass.isDeleted) {
        await safeTransactionRollback(transaction);
        return res.status(403).json({error: 'Cannot like deleted pass'});
      }

      if (action === 'like') {
        const [, wasCreated] = await PassLikes.findOrCreate({
          where: {passId, userId: req.user.id},
          transaction,
        });

        if (!wasCreated) {
          await safeTransactionRollback(transaction);
          return res
            .status(400)
            .json({error: 'You have already liked this pass'});
        }
      } else {
        const existingLike = await PassLikes.findOne({
          where: {passId, userId: req.user.id},
          transaction,
        });

        if (!existingLike) {
          await safeTransactionRollback(transaction);
          return res.status(400).json({error: 'You have not liked this pass'});
        }

        await PassLikes.destroy({
          where: {passId, userId: req.user.id},
          transaction,
        });
      }

      await transaction.commit();

      await CacheInvalidation.invalidateTag(`pass:${passId}:isLiked`).catch(err =>
        logger.error('Error invalidating like cache:', err)
      );

      const likeCount = await PassLikes.count({
        where: {passId},
      });

      return res.json({
        success: true,
        action,
        likes: likeCount,
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error toggling pass like:', error);
      return res.status(500).json({error: 'Failed to toggle pass like'});
    }
  },
);

export default router;
