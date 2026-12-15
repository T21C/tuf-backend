import {Request, Response, Router} from 'express';
import {Op, Transaction} from 'sequelize';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import {errorResponseSchema, standardErrorResponses404500, standardErrorResponses500} from '@/server/schemas/v2/database/index.js';
import {Auth} from '@/server/middleware/auth.js';
import {Cache, CacheInvalidation} from '@/server/middleware/cache.js';
import {getSequelizeForModelGroup} from '@/config/db.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {respondMysqlClientError} from '@/misc/utils/db/mysqlClientError.js';
import {sortLevelCredits} from '@/misc/utils/Utility.js';
import {
  compareCurationReferenceTypes,
  isCurationReferenceTypeName,
} from '@/misc/utils/data/curationReferenceTypes.js';
import {
  BulkReferencePayloadError,
  findUnavailableLevelIds,
  normalizeBulkReferenceUpdates,
} from '@/server/services/references/bulkReferenceUpdates.js';
import CurationReference from '@/models/curations/CurationReference.js';
import CurationType from '@/models/curations/CurationType.js';
import Level from '@/models/levels/Level.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import Creator from '@/models/credits/Creator.js';
import Team from '@/models/credits/Team.js';

const router: Router = Router();
const curationSequelize = getSequelizeForModelGroup('curations');

type ReferenceUpdate = {
  levelId: number;
  type: string;
};

function serializeCurationType(type: CurationType) {
  const json = type.toJSON();
  return {
    id: json.id,
    name: json.name,
    icon: json.icon,
    color: json.color,
    group: json.group,
    sortOrder: json.sortOrder,
    groupSortOrder: json.groupSortOrder,
  };
}

function serializeReferencedLevel(level: Level, type: string) {
  const json = level.toJSON();
  return {
    ...json,
    levelCredits: sortLevelCredits(json.levelCredits),
    type,
  };
}

router.get(
  '/',
  ApiDoc({
    operationId: 'getCurationReferences',
    summary: 'List curation references',
    description: 'Returns reference levels grouped by C/O/V curation type (cached).',
    tags: ['Database', 'References'],
    responses: {200: {description: 'References by curation type'}, ...standardErrorResponses500},
  }),
  Cache({
    ttl: 60 * 60 * 24 * 7,
    tags: ['curation-references:all'],
  }),
  async (_req: Request, res: Response) => {
    try {
      const types = (await CurationType.findAll()).filter((type) =>
        isCurationReferenceTypeName(type.name),
      );
      types.sort(compareCurationReferenceTypes);

      const refs = types.length
        ? await CurationReference.findAll({
            where: {curationTypeId: {[Op.in]: types.map((type) => type.id)}},
          })
        : [];
      const levelIds = [...new Set(refs.map((ref) => Number(ref.levelId)).filter((id) => id > 0))];
      const levels = levelIds.length
        ? await Level.findAll({
            where: {id: {[Op.in]: levelIds}, isDeleted: false},
            include: [
              {
                model: LevelCredit,
                as: 'levelCredits',
                include: [{model: Creator, as: 'creator'}],
              },
              {
                model: Team,
                as: 'teamObject',
              },
            ],
          })
        : [];
      const levelById = new Map(levels.map((level) => [Number(level.id), level]));
      const refsByTypeId = new Map<number, CurationReference[]>();
      for (const ref of refs) {
        const typeId = Number(ref.curationTypeId);
        const list = refsByTypeId.get(typeId) || [];
        list.push(ref);
        refsByTypeId.set(typeId, list);
      }

      const formatted = types.map((type) => {
        const typeRefs = (refsByTypeId.get(Number(type.id)) || [])
          .map((ref) => {
            const level = levelById.get(Number(ref.levelId));
            if (!level) return null;
            return serializeReferencedLevel(level, ref.type || '');
          })
          .filter((level): level is NonNullable<typeof level> => level != null)
          .sort((a, b) => Number(a.id) - Number(b.id));
        return {
          curationType: serializeCurationType(type),
          levels: typeRefs,
        };
      });

      return res.json(formatted);
    } catch (error) {
      logger.error('Error fetching curation references:', error);
      return res.status(500).json({error: 'Failed to fetch curation references'});
    }
  },
);

router.put(
  '/bulk/:curationTypeId([0-9]{1,20})',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putCurationReferencesBulk',
    summary: 'Bulk update curation references',
    description: 'Replace references for a curation type with the given list (super admin).',
    tags: ['Database', 'References'],
    security: ['bearerAuth'],
    params: {curationTypeId: {schema: {type: 'string'}}},
    requestBody: {
      description: 'references: array of { levelId, type }',
      schema: {
        type: 'object',
        properties: {
          references: {
            type: 'array',
            items: {
              type: 'object',
              properties: {levelId: {type: 'integer'}, type: {type: 'string'}},
            },
          },
        },
        required: ['references'],
      },
      required: true,
    },
    responses: {
      200: {description: 'added, removed, updated counts'},
      400: {schema: errorResponseSchema},
      ...standardErrorResponses404500,
    },
  }),
  async (req: Request, res: Response) => {
    try {
      const typeId = parseInt(req.params.curationTypeId, 10);
      let references: ReferenceUpdate[];
      try {
        references = normalizeBulkReferenceUpdates(req.body?.references);
      } catch (error) {
        if (error instanceof BulkReferencePayloadError) {
          return res.status(400).json({
            error: error.message,
            invalidLevelIds: error.invalidLevelIds,
            code: 'INVALID_LEVEL_IDS',
          });
        }
        throw error;
      }

      const curationType = await CurationType.findByPk(typeId, {attributes: ['id', 'name']});
      if (!curationType || !isCurationReferenceTypeName(curationType.name)) {
        return res.status(404).json({error: 'Curation type not found'});
      }

      const requestedLevelIds = references.map((ref) => ref.levelId);
      if (requestedLevelIds.length > 0) {
        const existingLevels = await Level.findAll({
          where: {id: requestedLevelIds},
          attributes: ['id', 'isDeleted'],
        });
        const missingLevelIds = findUnavailableLevelIds(requestedLevelIds, existingLevels);
        if (missingLevelIds.length > 0) {
          return res.status(400).json({
            error: `Level ID(s) not found: ${missingLevelIds.join(', ')}`,
            missingLevelIds,
            code: 'MISSING_LEVELS',
          });
        }
      }

      const result = await curationSequelize.transaction(async (t: Transaction) => {
        const currentRefs = await CurationReference.findAll({
          where: {curationTypeId: typeId},
          transaction: t,
        });
        const currentRefMap = new Map(currentRefs.map((ref) => [Number(ref.levelId), ref]));
        const newRefMap = new Map(references.map((ref) => [ref.levelId, ref]));

        const toAdd = references.filter((ref) => !currentRefMap.has(ref.levelId));
        const toRemove = currentRefs.filter((ref) => !newRefMap.has(Number(ref.levelId)));
        const toUpdate = references.filter(
          (ref) =>
            currentRefMap.has(ref.levelId)
            && (currentRefMap.get(ref.levelId)?.type || '') !== ref.type,
        );

        await Promise.all(toRemove.map((ref) => ref.destroy({transaction: t})));
        await Promise.all(
          toAdd.map((ref) =>
            CurationReference.create(
              {
                curationTypeId: typeId,
                levelId: ref.levelId,
                type: ref.type,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              {transaction: t},
            ),
          ),
        );
        await Promise.all(
          toUpdate.map((ref) =>
            currentRefMap.get(ref.levelId)?.update(
              {
                type: ref.type,
                updatedAt: new Date(),
              },
              {transaction: t},
            ),
          ),
        );

        return {
          added: toAdd.length,
          removed: toRemove.length,
          updated: toUpdate.length,
        };
      });

      return res.json(result);
    } catch (error) {
      return respondMysqlClientError(res, error, 'Failed to bulk update curation references', {
        logLabel: 'Error bulk updating curation references:',
      });
    }
  },
);

const invalidateCurationReferencesCache = async () => {
  await CacheInvalidation.invalidateTags(['curation-references:all']);
};

CurationReference.afterBulkCreate('cacheInvalidationCurationReferenceBulkCreate', async () => {
  await invalidateCurationReferencesCache();
});
CurationReference.afterBulkUpdate('cacheInvalidationCurationReferenceBulkUpdate', async () => {
  await invalidateCurationReferencesCache();
});
CurationReference.afterBulkDestroy('cacheInvalidationCurationReferenceBulkDestroy', async () => {
  await invalidateCurationReferencesCache();
});
CurationReference.afterDestroy('cacheInvalidationCurationReferenceDestroy', async () => {
  await invalidateCurationReferencesCache();
});
CurationReference.afterUpdate('cacheInvalidationCurationReferenceUpdate', async () => {
  await invalidateCurationReferencesCache();
});
CurationReference.afterCreate('cacheInvalidationCurationReferenceCreate', async () => {
  await invalidateCurationReferencesCache();
});

export default router;
