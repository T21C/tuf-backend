import { Router, Request, Response } from 'express';
import { Op } from 'sequelize';
import { Auth } from '@/server/middleware/auth.js';
import { ApiDoc } from '@/server/middleware/apiDoc.js';
import {
  docRequestBody,
  passIdsBodySchema,
  standardErrorResponses400500,
  standardErrorResponses500,
} from '@/server/schemas/v2/database/passes/index.js';
import Pass from '@/models/passes/Pass.js';
import Player from '@/models/players/Player.js';
import Level from '@/models/levels/Level.js';
import Judgement from '@/models/passes/Judgement.js';
import Difficulty from '@/models/levels/Difficulty.js';
import { logger } from '@/server/services/core/LoggerService.js';
import User from '@/models/auth/User.js';
import { AnnouncementJobService } from '@/server/services/announcements/AnnouncementJobService.js';
import {
  AnnouncementDelayError,
  parseAnnounceAt,
} from '@/misc/utils/pass/announcementDelay.js';

const router = Router();

const unannouncedIncludes = [
  {
    model: Player,
    as: 'player',
    attributes: ['name', 'country', 'isBanned'],
    required: true,
    where: {
      isBanned: false,
    },
    include: [
      {
        model: User,
        as: 'user',
        required: false,
        attributes: ['id', 'username', 'nickname', 'avatarUrl'],
      },
    ],
  },
  {
    model: Level,
    as: 'level',
    required: true,
    where: {
      isDeleted: false,
      isHidden: false,
    },
    include: [
      {
        model: Difficulty,
        as: 'difficulty',
        required: true,
        where: {
          [Op.not]: {
            name: 'Unranked',
          },
        },
      },
    ],
  },
  {
    model: Judgement,
    as: 'judgements',
    required: false,
  },
];

router.get(
  '/unannounced/new',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'getUnannouncedPasses',
    summary: 'List unannounced passes',
    description: 'List passes that are not yet announced (isAnnounced: false, non-deleted, non-deleted level, ranked difficulty). Super admin only.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Array of unannounced passes' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const passes = await Pass.findAll({
        where: {
          isAnnounced: false,
          isDeleted: false,
          announcementHold: false,
        },
        include: unannouncedIncludes,
        order: [['updatedAt', 'DESC']],
      });

      return res.json(passes);
    } catch (error) {
      logger.error('Error fetching unannounced passes:', error);
      return res.status(500).json({error: 'Failed to fetch unannounced passes'});
    }
  },
);

router.get(
  '/unannounced/delayed',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'getDelayedUnannouncedPasses',
    summary: 'List delayed unannounced passes',
    description: 'List held passes waiting for their announcement time. Super admin only.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Array of delayed unannounced passes' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const passes = await Pass.findAll({
        where: {
          isAnnounced: false,
          isDeleted: false,
          announcementHold: true,
        },
        include: unannouncedIncludes,
        order: [['announceAt', 'ASC']],
      });

      return res.json(passes);
    } catch (error) {
      logger.error('Error fetching delayed unannounced passes:', error);
      return res.status(500).json({error: 'Failed to fetch delayed unannounced passes'});
    }
  },
);

router.post(
  '/announcement-delay/release',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'postPassAnnouncementDelayRelease',
    summary: 'Return delayed passes to the announcement queue',
    description: 'Clear announcement hold and requested time. Super admin only. Refused if a pass is already on the Discord conveyor.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    requestBody: docRequestBody('passIds', passIdsBodySchema),
    responses: { 200: { description: 'Passes released' }, ...standardErrorResponses400500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const { passIds } = req.body;
      if (!Array.isArray(passIds) || passIds.length === 0) {
        return res.status(400).json({ error: 'passIds must be a non-empty array' });
      }

      const ids = [...new Set(passIds.map(Number).filter((id) => Number.isFinite(id) && id > 0))];
      const passes = await Pass.findAll({
        where: { id: { [Op.in]: ids }, announcementHold: true, isAnnounced: false },
      });

      const releasedIds: number[] = [];
      for (const pass of passes) {
        if (await AnnouncementJobService.isItemOnConveyor('pass', pass.id)) {
          return res.status(409).json({
            error: 'Pass is already being announced and cannot be returned to the queue',
            passId: pass.id,
          });
        }
        releasedIds.push(pass.id);
      }

      if (releasedIds.length > 0) {
        await Pass.update(
          {
            announceAt: null,
            announcementHold: false,
            announcementScheduledBy: null,
          },
          { where: { id: { [Op.in]: releasedIds } } },
        );
      }

      return res.json({ success: true, releasedIds });
    } catch (error) {
      logger.error('Error releasing delayed passes:', error);
      return res.status(500).json({ error: 'Failed to release delayed passes' });
    }
  },
);

router.put(
  '/:id/announcement-delay',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putPassAnnouncementDelay',
    summary: 'Set pass announcement delay',
    description: 'Set a future announcement time for an unannounced pass. Super admin only.',
    tags: ['Passes'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Delay updated' }, ...standardErrorResponses400500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const passId = Number(req.params.id);
      if (!Number.isFinite(passId) || passId <= 0) {
        return res.status(400).json({ error: 'Invalid pass id' });
      }

      const pass = await Pass.findByPk(passId);
      if (!pass || pass.isDeleted) {
        return res.status(404).json({ error: 'Pass not found' });
      }
      if (pass.isAnnounced) {
        return res.status(400).json({ error: 'Pass is already announced' });
      }
      if (await AnnouncementJobService.isItemOnConveyor('pass', pass.id)) {
        return res.status(409).json({
          error: 'Pass is already being announced and cannot change its delay',
        });
      }

      let announceAt: Date | null;
      try {
        announceAt = parseAnnounceAt(req.body?.announceAt);
      } catch (err) {
        const message = err instanceof AnnouncementDelayError ? err.message : 'Invalid announcement time';
        return res.status(400).json({ error: message });
      }

      if (!announceAt) {
        return res.status(400).json({ error: 'Announcement time must be in the future' });
      }

      await pass.update({ announceAt });
      return res.json({ success: true, pass });
    } catch (error) {
      logger.error('Error updating pass announcement delay:', error);
      return res.status(500).json({ error: 'Failed to update announcement delay' });
    }
  },
);

export default router;
