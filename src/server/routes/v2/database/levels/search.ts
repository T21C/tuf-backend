import { Router, Request, Response } from 'express';
import { Auth } from '@/server/middleware/auth.js';
import Difficulty from '@/models/levels/Difficulty.js';
import Level from '@/models/levels/Level.js';
import Pass from '@/models/passes/Pass.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import Team from '@/models/credits/Team.js';
import Creator from '@/models/credits/Creator.js';
import LevelAlias from '@/models/levels/LevelAlias.js';
import sequelize from '@/config/db.js';
import { Op } from 'sequelize';
import { CreatorAlias } from '@/models/credits/CreatorAlias.js';
import RatingDetail from '@/models/levels/RatingDetail.js';
import RatingAccuracySample from '@/models/levels/RatingAccuracySample.js';
import Rating from '@/models/levels/Rating.js';
import LevelLikes from '@/models/levels/LevelLikes.js';
import { User } from '@/models/index.js';
import { logger } from '@/server/services/core/LoggerService.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import LevelRerateHistory from '@/models/levels/LevelRerateHistory.js';
import LevelCurationHistory from '@/models/levels/LevelCurationHistory.js';
import Curation from '@/models/curations/Curation.js';
import CurationType from '@/models/curations/CurationType.js';
import LevelTag from '@/models/levels/LevelTag.js';
import { TAG_GROUP_INCLUDE, loadSerializedAssignedTags, tagGroupName } from '@/server/services/data/levelTagGroupService.js';
import { attachSerializedAccuracySamples } from '@/server/services/ratings/ratingAccuracyService.js';
import { buildSettledCurationRatingByLevelId } from '@/server/services/curations/curationRatingListService.js';
import { isSuperAdminOrTranslatorRead } from '@/misc/utils/auth/permissionUtils.js';
import cdnService, { CdnError, respondWithCdnError } from '@/server/services/core/CdnService.js';
import CurationSchedule from '@/models/curations/CurationSchedule.js';
import Song from '@/models/songs/Song.js';
import SongAlias from '@/models/songs/SongAlias.js';
import Artist from '@/models/artists/Artist.js';
import { getArtistDisplayName, getSongDisplayName } from '@/misc/utils/data/levelHelpers.js';
import { Cache } from '@/server/middleware/cache.js';
import { ApiDoc } from '@/server/middleware/apiDoc.js';
import { standardErrorResponses404500, standardErrorResponses500, idParamSpec, errorResponseSchema } from '@/server/schemas/v2/database/levels/index.js';
import { PaginationQuery } from '@/server/interfaces/models/index.js';
import {
  pickThemeCuration,
  serializeCurationJson,
  sortCurationsByTypeOrder,
} from '@/misc/utils/data/curationOrdering.js';
import {publicCurationsForDisplay} from '@/misc/utils/data/curationVisibility.js';
import { parseFacetQueryString } from '@/misc/utils/search/facetQuery.js';
import { annotateLevelsWithLikeState } from '@/misc/utils/data/levelLikeState.js';
import { annotateLevelsWithClearState, fetchClearSets, flagsFromClearSets } from '@/misc/utils/data/levelClearState.js';
import { sortLevelCredits } from '@/misc/utils/Utility.js';
import {
  isRandomSortParam,
  resolveSearchSeed,
} from '@/server/services/elasticsearch/search/tools/seededRandomSort.js';
import { fetchLevelsByIdsFromElasticsearch } from '@/server/services/elasticsearch/search/levels/fetchLevelsByIdsFromElasticsearch.js';
import {
  parseLevelReferenceIds,
  toLevelReference,
} from '@/server/services/elasticsearch/search/levels/levelReferenceSerialize.js';

const router: Router = Router()
const elasticsearchService = ElasticsearchService.getInstance();

function emptyLevelSearchPage(page: number, offset: number, limit: number, seed?: number) {
  return {
    results: [] as unknown[],
    page,
    offset,
    limit,
    hasMore: false,
    total: 0,
    ...(seed !== undefined ? { seed } : {}),
  };
}

router.get(
  '/',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelsSearch',
    summary: 'Search levels',
    description:
      'Search levels with filters (query, pguRange, sort, tags, etc.). Optional facetQuery (JSON v1) replaces tagsFilter and curatedTypesFilter name lists when present. Query: page, offset, limit.',
    tags: ['Levels'],
    security: ['bearerAuth'],
    query: {
      query: { description: 'Search text', schema: { type: 'string' } },
      facetQuery: { description: 'Facet filter JSON v1 (tags + curationTypes)', schema: { type: 'string' } },
      pguRange: { description: 'PGU range', schema: { type: 'string' } },
      sort: { schema: { type: 'string' } },
      seed: { description: 'Seed for RANDOM sort (stable pagination). Generated when omitted.', schema: { type: 'integer' } },
      page: { schema: { type: 'integer' } },
      offset: { schema: { type: 'integer' } },
      limit: { schema: { type: 'integer' } },
      byCreatorId: { description: 'Filter to levels this creator charted or VFXed (excludes special thanks)', schema: { type: 'string' } },
      toRateFilter: { description: 'Super admin only. show | hide | only — whether the level is currently in the rating queue (Level.toRate)', schema: { type: 'string' } },
      withLikeState: { description: 'Annotate each result with isLiked for the current user (requires auth)', schema: { type: 'boolean' } },
      withClearState: { description: 'Annotate each result with isCleared / isPurePerfect / isPureXPerfect for the current player (requires auth)', schema: { type: 'boolean' } },
    },
    responses: { 200: { description: 'Paginated level list' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const { page, limit, offset } = req.query as unknown as PaginationQuery;
    const {
      query,
      pguRange,
      specialDifficulties,
      sort,
      seed: seedQuery,
      deletedFilter,
      toRateFilter,
      clearedFilter,
      availableDlFilter,
      curatedTypesFilter,
      tagsFilter,
      facetQuery,
      onlyMyLikes,
      withLikeState,
      withClearState,
      byCreatorId,
    } = req.query;

    const startTime = Date.now();
    const sortStr = sort as string | undefined;
    const seed = isRandomSortParam(sortStr) ? resolveSearchSeed(seedQuery) : undefined;

    // Parse pguRange from comma-separated string
    let parsedPguRange;
    if (pguRange) {
      const [from, to] = (pguRange as string).split(',').map(s => s.trim());
      parsedPguRange = { from, to };
    }

    // Parse specialDifficulties from string
    let parsedSpecialDifficulties;
    if (specialDifficulties) {
        parsedSpecialDifficulties = (specialDifficulties as string).split(',').map(s => s.trim());
    }

    // Get liked level IDs if needed. Empty set must short-circuit — otherwise ES
    // would skip the filter and return the unfiltered list ("does nothing").
    let likedLevelIds: number[] | undefined;
    if (onlyMyLikes === 'true') {
      if (!req.user?.id) {
        return res.json(emptyLevelSearchPage(page, offset, limit, seed));
      }
      likedLevelIds = await LevelLikes.findAll({
        where: { userId: req.user.id },
        attributes: ['levelId']
      }).then(likes => likes.map(l => l.levelId));
      if (likedLevelIds && likedLevelIds.length === 0) {
        return res.json(emptyLevelSearchPage(page, offset, limit, seed));
      }
    }

    const facetQueryV1 = parseFacetQueryString(
      typeof facetQuery === 'string' ? facetQuery : undefined
    );

    // Group tags by their group field if tagsFilter is provided (ignored when facetQuery is set — handled in ES)
    let tagGroups: { [groupKey: string]: number[] } | undefined;
    if (!facetQueryV1 && tagsFilter && tagsFilter !== 'show') {
      const tagNames = (tagsFilter as string).split(',').map(s => s.trim());
      if (tagNames.length > 0) {
        const tags = await LevelTag.findAll({
          where: {
            name: { [Op.in]: tagNames }
          },
          attributes: ['id', 'name', 'groupId'],
          include: [TAG_GROUP_INCLUDE],
        });

        // Group tags by their group field (use empty string for null/undefined groups)
        tagGroups = tags.reduce((groups, tag) => {
          const groupKey = tagGroupName(tag);
          if (!groups[groupKey]) {
            groups[groupKey] = [];
          }
          groups[groupKey].push(tag.id);
          return groups;
        }, {} as { [groupKey: string]: number[] });
      }
    }

    const isSuperAdmin = isSuperAdminOrTranslatorRead(req.user, req.method);
    const toRateFilterValue = toRateFilter === 'hide' || toRateFilter === 'only' || toRateFilter === 'show'
      ? toRateFilter
      : undefined;

    // Search using Elasticsearch
    const { hits, total } = await elasticsearchService.searchLevels(
      query as string,
      {
        pguRange: parsedPguRange,
        specialDifficulties: parsedSpecialDifficulties,
        sort: sortStr,
        seed,
        deletedFilter: deletedFilter as string,
        ...(isSuperAdmin && toRateFilterValue ? { toRateFilter: toRateFilterValue } : {}),
        clearedFilter: clearedFilter as string,
        availableDlFilter: availableDlFilter as string,
        curatedTypesFilter: curatedTypesFilter as string,
        tagsFilter: facetQueryV1 ? undefined : (tagsFilter as string),
        tagGroups,
        facetQueryV1,
        userId: req.user?.id,
        creatorId: req.user?.creatorId,
        byCreatorId: byCreatorId as string | undefined,
        offset,
        page,
        limit,
        likedLevelIds
      },
      isSuperAdmin
    );

    const duration = Date.now() - startTime;
    if (duration > 1000) {
      logger.debug(`[Levels] Search for ${query} completed in ${duration}ms with ${total} results`);
    }

    // Annotate each hit with the current user's like state when requested.
    let results = hits || [];
    if (req.user?.id && results.length > 0) {
      if (onlyMyLikes === 'true') {
        // The list is already filtered to this user's likes, so every hit is liked.
        results = results.map((hit: any) => ({ ...hit, isLiked: true }));
      } else if (withLikeState === 'true') {
        results = await annotateLevelsWithLikeState(results, req.user.id);
      }
    }

    if (withClearState === 'true' && req.user?.playerId && results.length > 0) {
      results = await annotateLevelsWithClearState(results, req.user.playerId);
    }

    return res.json({
      results,
      page,
      offset,
      limit,
      hasMore: offset + limit < total,
      total,
      ...(seed !== undefined ? { seed } : {}),
    });
  } catch (error) {
    logger.error('Error in level search:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get(
  '/references',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelReferences',
    summary: 'Get level reference cards',
    description:
      'Slim cards (id, difficulty, song, artist, suffix, toRate) for comment #id mentions. Query: ids, comma-separated, max 40. Deleted and hidden levels are omitted.',
    tags: ['Levels'],
    security: ['bearerAuth'],
    query: {
      ids: { description: 'Comma-separated level IDs', schema: { type: 'string' } },
    },
    responses: { 200: { description: 'Level reference cards' }, ...standardErrorResponses500 },
  }),
  Cache({
    ttl: 300,
    tags: (req) => [
      'levels:all',
      ...parseLevelReferenceIds(req.query.ids).map((id) => `level:${id}`),
    ],
  }),
  async (req: Request, res: Response) => {
    try {
      const ids = parseLevelReferenceIds(req.query.ids);
      if (ids.length === 0) {
        return res.json({ results: [] });
      }
      const levels = await fetchLevelsByIdsFromElasticsearch(ids);
      const results = ids.flatMap((id) => {
        const card = toLevelReference(levels.get(id));
        return card ? [card] : [];
      });
      return res.json({ results });
    } catch (error) {
      logger.error('Error fetching level references:', error);
      return res.status(500).json({ error: 'Failed to fetch level references' });
    }
  }
);

router.get(
  '/byId/:id([0-9]{1,20})',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelById',
    summary: 'Get level by ID',
    description: 'Fetch a single level by numeric ID (cached)',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: { description: 'Level ID', schema: { type: 'string' } } },
    responses: { 200: { description: 'Level details' }, ...standardErrorResponses404500 },
  }),
  Cache({
  ttl: 300, // 5 minutes
  varyByRole: true, // Different cache for admin vs regular users (due to isDeleted check)
  tags: (req) => [`level:${req.params.id}`, 'levels:all']
}), async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);

  // Check if levelId is not a valid number
  if (isNaN(levelId) || !Number.isInteger(levelId) || levelId <= 0) {
    return res.status(400).json({error: 'Invalid level ID'});
  }

  // Fetch via Elasticsearch (same backing as list search)
  const levelDoc = await elasticsearchService.getLevelDocumentById(levelId);

  if (!levelDoc) {
    return res.status(404).json({ error: 'Level not found' });
  }

  // If level is deleted and user is not super admin, return 404
  if (levelDoc.isDeleted && !isSuperAdminOrTranslatorRead(req.user, req.method)) {
    return res.status(404).json({ error: 'Level not found' });
  }

    return res.json(levelDoc);
  } catch (error) {
    logger.error(`Error fetching level by ID ${req.params.id}:`, (error instanceof Error ? error.toString() : String(error)).slice(0, 1000));
    return res.status(500).json({ error: 'Failed to fetch level by ID' });
  }
});

// Add HEAD endpoint for byId permission check
router.head(
  '/byId/:id([0-9]{1,20})',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'headLevelById',
    summary: 'Check level by ID',
    description: 'HEAD request to check if level exists (no body)',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Exists' }, 404: { description: 'Not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);

    if (isNaN(levelId)) {
      return res.status(400).end();
    }

    const levelDoc = await elasticsearchService.getLevelDocumentById(levelId);
    if (!levelDoc) {
      return res.status(404).end();
    }

    // If level is deleted and user is not super admin, return 403
    if (levelDoc.isDeleted && !isSuperAdminOrTranslatorRead(req.user, req.method)) {
      return res.status(404).end();
    }

    return res.status(200).end();
  } catch (error) {
    logger.error('Error checking level permissions:', error);
    return res.status(500).end();
  }
});

const CDN_ZIP_FILE_ID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Public-shape LEVELZIP metadata (same as GET /levels/:id/cdnData `metadata`) by CDN file UUID — authenticated proxy for upload tooling. */
router.get(
  '/cdn-zip-metadata/:fileId',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelZipCdnMetadataByFileId',
    summary: 'Get LEVELZIP CDN metadata by file ID',
    description:
      'Returns normalized LEVELZIP metadata for a CDN `fileId` (same shape as GET /levels/:id/cdnData metadata). Requires a logged-in user.',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { fileId: { description: 'CDN LEVELZIP file UUID', schema: { type: 'string', format: 'uuid' } } },
    responses: { 200: { description: 'Metadata' }, 400: { schema: errorResponseSchema }, 401: { description: 'Unauthorized' }, 404: { description: 'Not found' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      if (!req.user?.id) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      const { fileId } = req.params;
      if (!fileId || !CDN_ZIP_FILE_ID_PARAM.test(fileId)) {
        return res.status(400).json({ error: 'Invalid file ID' });
      }
      const rows = await cdnService.getBulkLevelMetadataByFileIds([fileId], { timeoutMs: 30_000 });
      const row = Array.isArray(rows) ? rows.find((r) => r?.fileId === fileId) ?? rows[0] : null;
      if (!row?.metadata) {
        return res.status(404).json({ error: 'CDN metadata not found' });
      }
      return res.json({ fileId: row.fileId, metadata: row.metadata });
    } catch (error) {
      if (error instanceof CdnError) {
        return respondWithCdnError(res, error);
      }
      logger.error('Error fetching CDN zip metadata by fileId:', error);
      return res.status(500).json({
        error: error instanceof Error ? error.message : 'Failed to fetch CDN metadata',
      });
    }
  }
);

router.get(
  '/:id([0-9]{1,20})',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelDetails',
    summary: 'Get level by ID (slug)',
    description: 'Fetch level by ID with full details (cached)',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: { description: 'Level ID', schema: { type: 'string' } } },
    responses: { 200: { description: 'Level' }, ...standardErrorResponses404500 },
  }),
  Cache({
  ttl: 60*60*24,
  varyByRole: true, // isliked checked in other endpoint
  tags: (req) => [`level:${req.params.id}`, 'levels:all']
}), async (req: Request, res: Response) => {
  try {
    if (!req.params.id || isNaN(parseInt(req.params.id)) || parseInt(req.params.id) <= 0) {
      return res.status(400).json({ error: 'Invalid level ID' });
    }
    const levelId = parseInt(req.params.id);
    // Base level query (minimal data) with normalized song/artist
    const levelPromise = Level.findOne({
      where: { id: levelId },
      include: [
        {
          model: Song,
          as: 'songObject',
          include: [
            {
              model: SongAlias,
              as: 'aliases',
              attributes: ['id', 'alias']
            },
            {
              model: Artist,
              as: 'artists',
              attributes: ['id', 'name', 'avatarUrl', 'genAiStance', 'genAiConditions']
            }
          ],
          required: false
        },
      ],
    });
    // Difficulty query (needs level's diffId)
    const difficultyPromise = levelPromise.then(async (level) => {
      if (!level) return null;
      return Difficulty.findOne({
        where: { id: level.diffId }
      });
    });

    // LevelAlias query
    const aliasesPromise = LevelAlias.findAll({
      where: { levelId: levelId },
    });
    // LevelCredit query with nested Creator and CreatorAlias
    const levelCreditsPromise = LevelCredit.findAll({
      where: { levelId: levelId },
      order: [['sortOrder', 'ASC'], ['id', 'ASC']],
    }).then(async (credits) => {
      if (credits.length === 0) return [];
      const creatorIds = credits.map(c => c.creatorId).filter(Boolean);
      const creatorsPromise = Creator.findAll({
        where: {
          id: { [Op.in]: creatorIds }
        },
        attributes: ['id', 'name', 'userId', 'verificationStatus'],
        include: [
          {
            model: CreatorAlias,
            as: 'creatorAliases',
            attributes: ['name'],
          },
        ],
      });
      const creators = await creatorsPromise;
      const creatorsById = creators.reduce((acc, c) => {
        acc[c.id] = c;
        return acc;
      }, {} as Record<number, typeof creators[0]>);
      return credits.map(credit => ({
        ...credit.toJSON(),
        creator: creatorsById[credit.creatorId] || null
      }));
    });
    // Team query
    const teamPromise = levelPromise.then(async (level) => {
      if (!level?.teamId) return null;
      return Team.findOne({
        where: { id: level.teamId },
      });
    });
    const curationsPromise = Curation.findAll({
      where: { levelId: levelId },
      include: [
        {
          model: CurationType,
          as: 'types',
          through: { attributes: ['hiddenOnLevel'] },
        },
        {
          model: CurationSchedule,
          as: 'curationSchedules',
          where: { weekStart: { [Op.lte]: new Date() }},
          required: false,
        },
        {
          model: User,
          as: 'assignedByUser',
          attributes: ['nickname','username', 'avatarUrl'],
        },
      ],
    });
    // Open rating holds the submitter request (requesterFR) while the level is in the queue.
    const openRatingPromise = Rating.findOne({
      where: { levelId, confirmedAt: null },
      attributes: ['requesterFR'],
    });

    // LevelRerateHistory query
    const rerateHistoryPromise = LevelRerateHistory.findAll({
      where: { levelId: levelId },
      order: [['createdAt', 'DESC']],
    });
    const curationHistoryPromise = LevelCurationHistory.findAll({
      where: { levelId },
      order: [['createdAt', 'DESC']],
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['username'],
        },
      ],
    });
    const tagsPromise = loadSerializedAssignedTags(levelId);
    const esLevelDocPromise = elasticsearchService
      .getLevelDocumentById(levelId)
      .catch((err) => {
        logger.warn(`[getLevelDetails] Failed to fetch ES level ${levelId}:`, err);
        return null;
      });

    // Execute all queries concurrently
    const [
      level,
      difficulty,
      aliases,
      levelCredits,
      teamObject,
      curationsRows,
      openRating,
      rerateHistory,
      curationHistory,
      tags,
      esLevelDoc
    ] = await Promise.all([
      levelPromise,
      difficultyPromise,
      aliasesPromise,
      levelCreditsPromise,
      teamPromise,
      curationsPromise,
      openRatingPromise,
      rerateHistoryPromise,
      curationHistoryPromise,
      tagsPromise,
      esLevelDocPromise
    ]);
    if (!level) {
      return res.status(404).json({ error: 'Level not found' });
    }
    // If level is deleted and user is not super admin, return 404
    if (level.isDeleted && !isSuperAdminOrTranslatorRead(req.user, req.method)) {
      return res.status(404).json({ error: 'Level not found' });
    }
    const sortedCurations = sortCurationsByTypeOrder(curationsRows as Curation[]);
    const mergedSchedules = sortedCurations.flatMap((c) => c.curationSchedules || []);
    const visibleCurations = sortCurationsByTypeOrder(
      publicCurationsForDisplay(sortedCurations as Curation[]),
    );
    const themeCuration = pickThemeCuration(visibleCurations);

    // Prefer ES clears (computed with the correct `isDeleted/isHidden/isBanned`
    // filters) over the DB column so the detail view matches the list view.
    const esClears = typeof esLevelDoc?.clears === 'number' ? esLevelDoc.clears : null;
    const esUniqueClears =
      typeof esLevelDoc?.uniqueClears === 'number' ? esLevelDoc.uniqueClears : null;

    // Assemble the level object with all related data
    const teamName = typeof teamObject?.name === 'string' ? teamObject.name.trim() : '';
    const assembledLevel = {
      ...level.toJSON(),
      difficulty,
      aliases,
      levelCredits: sortLevelCredits(levelCredits),
      team: teamName || null,
      teamObject,
      curations: visibleCurations.map((c) => serializeCurationJson(c)),
      curation: themeCuration ? serializeCurationJson(themeCuration) : null,
      curationSchedules: mergedSchedules.map((s) => s.toJSON()),
      tags: (tags as Record<string, unknown>[]) || [],
      song: getSongDisplayName(level),
      artist: getArtistDisplayName(level) || null,
      clears: esClears ?? level.clears,
      uniqueClears: esUniqueClears,
      requesterFR: openRating?.requesterFR ?? '',
    };
    return res.json({
      level: assembledLevel,
      rerateHistory,
      curationHistory,
    });

  } catch (error) {
    logger.error('Error fetching level:', error);
    return res.status(500).json({ error: 'Failed to fetch level' });
  }
});

router.get(
  '/:id([0-9]{1,20})/cdnData',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelCdnData',
    summary: 'Get level CDN data',
    description: 'Returns CDN-related data for a level',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'CDN data' }, 400: { schema: errorResponseSchema }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    if (!req.params.id || isNaN(parseInt(req.params.id)) || parseInt(req.params.id) <= 0) {
      return res.status(400).json({ error: 'Invalid level ID' });
    }
    const levelId = parseInt(req.params.id);

    const level = await Level.findOne({
      where: { id: levelId },
      attributes: ['id', 'dlLink', 'isDeleted', 'fileId']
    });

    if (!level) {
      return res.status(404).json({ error: 'Level not found' });
    }

    if (level.isDeleted && !isSuperAdminOrTranslatorRead(req.user, req.method)) {
      return res.status(404).json({ error: 'Level not found' });
    }

    if (!level.dlLink) {
      return res.json({ metadata: null, transformOptions: null });
    }

    try {
      // Transform options are fetched alongside the rest of the CDN data so the
      // level download popup can consume them as a prop instead of making a
      // second round-trip to the CDN when it opens. `getLevelTransformOptions`
      // swallows 404 to null and the outer catch handles other CDN failures.
      // bpm / tilecount / levelLengthInMs / downloadCount live on the Level row
      // itself and are delivered via the regular `/levels/:id` response, so
      // they intentionally aren't duplicated here.
      const [metadata, transformOptions] = await Promise.all([
        cdnService.getLevelMetadata(level).then((m) => m?.metadata ?? null),
        cdnService.getLevelTransformOptions(level).catch((err) => {
          logger.debug('Failed to fetch transform options for cdnData', {
            levelId: req.params.id,
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        }),
      ]);
      return res.json({
        metadata,
        transformOptions,
      });
    } catch (error) {
      logger.debug('Level metadata retrieval error for level:', {levelId: req.params.id, error: error instanceof Error ? error.toString() : String(error)});
      return res.json({ metadata: null, transformOptions: null });
    }
  } catch (error) {
    logger.error('Error fetching level CDN data:', error);
    return res.status(500).json({ error: 'Failed to fetch level CDN data' });
  }
});

router.get(
  '/:id([0-9]{1,20})/isLiked',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelIsLiked',
    summary: 'Check if level is liked',
    description: 'Returns whether the current user has liked the level',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Liked status' }, ...standardErrorResponses500 },
  }),
  Cache({
  ttl: 300,
  varyByUser: true, // User-specific, so must vary by user
  tags: (req) => [`level:${req.params.id}:isLiked`, 'levels:all']
}), async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);

    const likes = await LevelLikes.count({
      where: { levelId: levelId },
    });

    if (!req.user?.id) {
      return res.json({ isLiked: false, likes });
    }

    const isLiked = await LevelLikes.findOne({
      where: { levelId: levelId, userId: req.user.id },
    });
    return res.json({ isLiked: !!isLiked, likes });
  } catch (error) {
    logger.error('Error checking if level is liked:', error);
    return res.status(500).json({ error: 'Failed to check if level is liked' });
  }
});

router.get(
  '/:id([0-9]{1,20})/clearState',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelClearState',
    summary: 'Get viewer clear state for a level',
    description:
      'Returns whether the current player has cleared the level, and whether any clear is a pure perfect or pure x-perfect. Uncached; by-id search is role-cached and must not embed this.',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Clear status' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);
    if (isNaN(levelId) || !Number.isInteger(levelId) || levelId <= 0) {
      return res.status(400).json({ error: 'Invalid level ID' });
    }
    if (!req.user?.playerId) {
      return res.json({ isCleared: false, isPurePerfect: false, isPureXPerfect: false });
    }
    const sets = await fetchClearSets(req.user.playerId, [levelId]);
    return res.json(flagsFromClearSets(levelId, sets));
  } catch (error) {
    logger.error('Error checking level clear state:', error);
    return res.status(500).json({ error: 'Failed to check level clear state' });
  }
});

router.get(
  '/:id([0-9]{1,20})/ratings',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelRatings',
    summary: 'Get level ratings',
    description: 'Returns ratings for a level',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Ratings list' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);
    const ratings = await Rating.findOne({
      where: {
        levelId: levelId,
        [Op.not]: {confirmedAt: null}
      },
      include: [
        {
          model: RatingDetail,
          as: 'details',
          include: [
            {
              model: User,
              as: 'user',
              attributes: ['username', 'avatarUrl'],
            },
            {
              model: RatingAccuracySample,
              as: 'accuracySample',
              required: false,
            },
          ],
        },
      ],
      order: [['confirmedAt', 'DESC']],
    });
    if (!ratings) {
      return res.json(ratings);
    }
    const plain = ratings.toJSON();
    attachSerializedAccuracySamples(plain);
    return res.json(plain);
  }
  catch (error) {
    logger.error('Error fetching level ratings:', error);
    return res.status(500).json({ error: 'Failed to fetch level ratings' });
  }
});

router.get(
  '/:id([0-9]{1,20})/curation-ratings',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelCurationRatings',
    summary: 'Get settled curation ratings',
    description: 'Returns the latest confirmed curation rating for a level, including voter picks. Null when none is settled.',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Settled curation rating or null' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const levelId = parseInt(req.params.id, 10);
      if (!Number.isFinite(levelId) || levelId <= 0) {
        return res.status(400).json({ error: 'Invalid level ID' });
      }
      const rating = await buildSettledCurationRatingByLevelId(levelId);
      return res.json(rating);
    } catch (error) {
      logger.error('Error fetching level curation ratings:', error);
      return res.status(500).json({ error: 'Failed to fetch level curation ratings' });
    }
  }
);


router.get(
  '/:id([0-9]{1,20})/level.adofai',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getLevelAdofai',
    summary: 'Get level .adofai file',
    description: 'Returns the level chart file content',
    tags: ['Levels'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'File content or redirect' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const levelId = parseInt(req.params.id);
    const level = await Level.findOne({
      where: { id: levelId },
    });
    if (!level) {
      return res.status(404).json({ error: 'Level not found' });
    }
    const adofai = await cdnService.getLevelAdofai(level);
    if (adofai == null) {
      return res.status(404).json({ error: 'Level .adofai file not found' });
    }
    return res.json(adofai);
  }
  catch (error) {
    logger.error('Error fetching level.adofai:', error);
    return res.status(500).json({ error: 'Failed to fetch level.adofai' });
  }
});

export default router;
