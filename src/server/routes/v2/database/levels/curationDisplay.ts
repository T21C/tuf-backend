import {Router, Request, Response} from 'express';
import {Transaction} from 'sequelize';
import sequelize from '@/config/db.js';
import {Auth} from '@/server/middleware/auth.js';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import {
  errorResponseSchema,
  idParamSpec,
  standardErrorResponses403404500,
  standardErrorResponses500,
} from '@/server/schemas/v2/database/levels/index.js';
import Level from '@/models/levels/Level.js';
import Curation from '@/models/curations/Curation.js';
import CurationType from '@/models/curations/CurationType.js';
import CurationCurationType from '@/models/curations/CurationCurationType.js';
import {isLevelOwner} from '@/server/domain/levels/levelOwnership.js';
import {confirmOpenCurationRating} from '@/server/services/curations/openCurationRatingService.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {CacheInvalidation} from '@/server/middleware/cache.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import {safeTransactionRollback} from '@/misc/utils/Utility.js';
import {
  pickThemeCuration,
  serializeCurationJson,
  sortCurationTypesByOrder,
  sortCurationsByTypeOrder,
} from '@/misc/utils/data/curationOrdering.js';
import {
  isCurationBlockedByCreator,
  isCurationTypeHiddenOnLevel,
  publicCurationsForDisplay,
} from '@/misc/utils/data/curationVisibility.js';

const router: Router = Router();
const elasticsearchService = ElasticsearchService.getInstance();

const curationInclude = {
  model: CurationType,
  as: 'types' as const,
  through: {attributes: ['hiddenOnLevel']},
};

function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  return undefined;
}

function readTypeUpdate(row: unknown): {id: number; visible: boolean} | null {
  if (!row || typeof row !== 'object') return null;
  const record = row as Record<string, unknown>;
  const id = Number(record.id ?? record.typeId);
  const visible = readBoolean(record.visible);
  if (!Number.isInteger(id) || id <= 0 || visible === undefined) return null;
  return {id, visible};
}

async function loadCurations(levelId: number): Promise<Curation[]> {
  return Curation.findAll({
    where: {levelId},
    include: [curationInclude],
  });
}

function assignedTypeRows(curations: Curation[]) {
  const types: CurationType[] = [];
  for (const curation of sortCurationsByTypeOrder(curations)) {
    types.push(...sortCurationTypesByOrder((curation.types || []) as CurationType[]));
  }
  return types.map((type) => ({
    id: type.id,
    name: type.name,
    icon: type.icon,
    color: type.color,
    visible: !isCurationTypeHiddenOnLevel(type),
  }));
}

function publicCurationFields(curations: Curation[]) {
  const visible = sortCurationsByTypeOrder(publicCurationsForDisplay(curations));
  const theme = pickThemeCuration(visible);
  return {
    curations: visible.map((curation) => serializeCurationJson(curation)),
    curation: theme ? serializeCurationJson(theme) : null,
  };
}

async function curationDisplayResponse(level: Level) {
  const curations = await loadCurations(level.id);
  const types = assignedTypeRows(curations);
  return {
    curationBlocked: isCurationBlockedByCreator(level),
    types,
    level: {
      id: level.id,
      curationBlockedByCreator: Boolean(level.curationBlockedByCreator),
      toCuration: level.toCuration === true,
      curationFlow: level.curationFlow ?? null,
      ...publicCurationFields(curations),
    },
  };
}

router.get(
  '/:id([0-9]{1,20})/curation-display',
  Auth.verified(),
  ApiDoc({
    operationId: 'getLevelCurationDisplay',
    summary: 'List curation display settings for a level owner',
    description:
      'Returns assigned curation types with visibility, and whether the creator blocked the curation queue. Level owners only.',
    tags: ['Database', 'Levels'],
    security: ['bearerAuth'],
    params: {id: idParamSpec},
    responses: {
      200: {description: 'Curation display settings'},
      400: {schema: errorResponseSchema},
      ...standardErrorResponses403404500,
    },
  }),
  async (req: Request, res: Response) => {
    try {
      const levelId = parseInt(req.params.id, 10);
      if (!Number.isFinite(levelId)) {
        return res.status(400).json({error: 'Invalid level ID'});
      }
      const level = await Level.findByPk(levelId, {
        attributes: ['id', 'curationBlockedByCreator', 'toCuration', 'curationFlow'],
      });
      if (!level) {
        return res.status(404).json({error: 'Level not found'});
      }
      if (!(await isLevelOwner(levelId, req.user))) {
        return res.status(403).json({error: 'You are not authorized to manage curations for this level'});
      }
      return res.json(await curationDisplayResponse(level));
    } catch (error) {
      logger.error('Error fetching curation display:', error);
      return res.status(500).json({error: 'Failed to fetch curation display'});
    }
  },
);

router.put(
  '/:id([0-9]{1,20})/curation-display',
  Auth.verified(),
  ApiDoc({
    operationId: 'putLevelCurationDisplay',
    summary: 'Update curation display settings for a level owner',
    description:
      'Sets per-type visibility and/or the creator block on the curation queue. Blocking removes an open queue entry. Level owners only.',
    tags: ['Database', 'Levels'],
    security: ['bearerAuth'],
    params: {id: idParamSpec},
    requestBody: {
      description: 'curationBlocked and/or typeId + visible',
      schema: {type: 'object'},
      required: true,
    },
    responses: {
      200: {description: 'Curation display updated'},
      400: {schema: errorResponseSchema},
      ...standardErrorResponses403404500,
      ...standardErrorResponses500,
    },
  }),
  async (req: Request, res: Response) => {
    let transaction: Transaction | undefined;
    try {
      const levelId = parseInt(req.params.id, 10);
      if (!Number.isFinite(levelId)) {
        return res.status(400).json({error: 'Invalid level ID'});
      }
      const level = await Level.findByPk(levelId);
      if (!level) {
        return res.status(404).json({error: 'Level not found'});
      }
      if (!(await isLevelOwner(levelId, req.user))) {
        return res.status(403).json({error: 'You are not authorized to manage curations for this level'});
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const hasBlock = Object.prototype.hasOwnProperty.call(body, 'curationBlocked');
      const hasTypeList = Array.isArray(body.types);
      const hasSingleType =
        !hasTypeList &&
        (Object.prototype.hasOwnProperty.call(body, 'typeId') ||
          Object.prototype.hasOwnProperty.call(body, 'visible'));
      if (!hasBlock && !hasTypeList && !hasSingleType) {
        return res.status(400).json({error: 'No curation display changes'});
      }

      let curationBlocked: boolean | undefined;
      if (hasBlock) {
        curationBlocked = readBoolean(body.curationBlocked);
        if (curationBlocked === undefined) {
          return res.status(400).json({error: 'curationBlocked must be a boolean'});
        }
      }

      const typeUpdates = hasTypeList
        ? (body.types as unknown[]).map(readTypeUpdate)
        : hasSingleType
          ? [readTypeUpdate(body)]
          : [];
      if (typeUpdates.some((update) => update == null)) {
        return res.status(400).json({error: 'typeId and visible are required'});
      }
      const updates = typeUpdates.filter((update): update is {id: number; visible: boolean} => update != null);

      if (updates.length > 0) {
        const curation = await Curation.findOne({
          where: {levelId},
          attributes: ['id'],
        });
        if (!curation) {
          return res.status(404).json({error: 'No curation is assigned to this level'});
        }
        const links: {link: CurationCurationType; visible: boolean}[] = [];
        for (const update of updates) {
          const link = await CurationCurationType.findOne({
            where: {curationId: curation.id, typeId: update.id},
          });
          if (!link) {
            return res.status(404).json({error: 'Curation type is not assigned to this level'});
          }
          links.push({link, visible: update.visible});
        }
        for (const item of links) {
          await item.link.update({hiddenOnLevel: !item.visible});
        }
      }

      if (curationBlocked !== undefined) {
        transaction = await sequelize.transaction();
        const locked = await Level.findByPk(levelId, {transaction, lock: true});
        if (!locked) {
          await safeTransactionRollback(transaction);
          transaction = undefined;
          return res.status(404).json({error: 'Level not found'});
        }
        const patch: {
          curationBlockedByCreator: boolean;
          toCuration?: boolean;
          curationFlow?: string | null;
        } = {curationBlockedByCreator: curationBlocked};
        if (curationBlocked && locked.toCuration) {
          await confirmOpenCurationRating(locked.id, transaction, req.user?.id ?? null);
          patch.toCuration = false;
          patch.curationFlow = null;
        }
        await locked.update(patch, {transaction});
        await transaction.commit();
        transaction = undefined;
      }

      const fresh = await Level.findByPk(levelId);
      if (!fresh) {
        return res.status(404).json({error: 'Level not found'});
      }
      const payload = await curationDisplayResponse(fresh);
      try {
        await elasticsearchService.indexLevel(levelId);
      } catch (indexError) {
        logger.error(`Failed to reindex level ${levelId} after curation display update:`, indexError);
      }
      try {
        await CacheInvalidation.invalidateTags([`level:${levelId}`, 'levels:all']);
      } catch (cacheError) {
        logger.error(`Failed to invalidate level ${levelId} cache after curation display update:`, cacheError);
      }
      return res.json(payload);
    } catch (error) {
      if (transaction) await safeTransactionRollback(transaction);
      logger.error('Error updating curation display:', error);
      return res.status(500).json({error: 'Failed to update curation display'});
    }
  },
);

export default router;
