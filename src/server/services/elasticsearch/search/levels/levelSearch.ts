import client, { levelIndexName } from '@/config/elasticsearch.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { convertFromPUA, decodePuaTextOrNull } from '@/misc/utils/data/searchHelpers.js';
import { sortLevelCredits } from '@/misc/utils/Utility.js';
import type { FacetQueryV1 } from '@/misc/utils/search/facetQuery.js';
import {
  getDifficultyBaseScoreByDiffId,
  getDifficultySortOrderByDiffId,
} from '@/server/services/elasticsearch/search/tools/esQueryBuilder/filterResolvers.js';
import { buildPrimaryDifficultySortScript } from '@/server/services/elasticsearch/search/tools/primaryDifficultySort.js';
import {
  normalizeLevelSearchQuery,
  parseSearchQueryWithPUA,
} from '@/server/services/elasticsearch/search/tools/parseSearch.js';
import {
  boolMust,
  termField,
  idsQuery,
} from '@/server/services/elasticsearch/search/tools/esQueryBuilder/esQueryPrimitives.js';
import type { LevelQueueSort, RatingQueueOrder } from '@/misc/utils/data/ratingQueueSort.js';
import { buildFieldSearchQuery } from '@/server/services/elasticsearch/search/levels/levelFieldQuery.js';
import { buildLevelSearchFilters } from '@/server/services/elasticsearch/search/levels/levelSearchFilters.js';
import { searchElasticPage } from '@/server/services/elasticsearch/search/tools/deepSearchPage.js';
import {
  getSeededRandomSortOptions,
  isRandomSortParam,
  resolveSearchSeed,
  wrapQueryWithSeededRandom,
} from '@/server/services/elasticsearch/search/tools/seededRandomSort.js';
import Difficulty from '@/models/levels/Difficulty.js';
import { Op } from 'sequelize';

export async function searchLevels(query: string, filters: any = {}, isSuperAdmin = false): Promise<{ hits: any[], total: number }> {
  try {
    const should: any[] = [];

    if (query) {
      const normalized = normalizeLevelSearchQuery(query);
      if (!normalized.ok) {
        return { hits: [], total: 0 };
      }
      query = normalized.query;
    }

    // Handle text search with new parsing
    if (query) {
      if (query.length > 255) {
        query = query.substring(0, 255);
      }
      const searchGroups = parseSearchQueryWithPUA(query.trim(), false);
      if (searchGroups.length > 0) {
        const orConditions = searchGroups.map(group => {
          const andConditions = group.terms.map(term => buildFieldSearchQuery(term, filters.excludeAliases === 'true'));

          return andConditions.length === 1 ? andConditions[0] : boolMust(andConditions);
        });

        should.push(...orConditions);
      }
    }

    const levelFilters = await buildLevelSearchFilters(filters, isSuperAdmin);
    const must = levelFilters.must;
    if (levelFilters.should.length > 0) {
      should.push(...levelFilters.should);
    }

    let searchQuery: any = {
      bool: {
        must,
        ...(should.length > 0 && { should, minimum_should_match: 1 })
      }
    };

    if (isRandomSortParam(filters.sort)) {
      searchQuery = wrapQueryWithSeededRandom(searchQuery, resolveSearchSeed(filters.seed));
    }

    // Validate and limit offset to prevent integer overflow
    const maxOffset = 2147483647; // Maximum 32-bit integer
    const offset = Math.min(Math.max(0, Number(filters.offset) || 0), maxOffset);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 30));
    const sort = await getLevelSortOptions(filters.sort);
    const { hits: windowHits, total } = await searchElasticPage({
      label: 'levels',
      index: levelIndexName,
      query: searchQuery,
      sort,
      from: offset,
      size: limit,
      trackScores: true,
    });

    const sources = windowHits.map((hit) => hit._source as Record<string, any>);
    let diffs: Difficulty[] = [];
    if (sources.length > 0) {
      diffs = await Difficulty.findAll({
        where: {
          id: { [Op.in]: sources.map((source) => source.diffId) },
        },
      });
    }

    // Convert PUA characters back to original special characters in the results
    const hits = sources.map((source) => convertLevelSearchHit(source, diffs));

    return { hits, total };
  } catch (error) {
    logger.error('Error searching levels:', error);
    throw error;
  }
}

/** Max matches when resolving level IDs for SQL `levelId IN (...)` filters (ES max_result_window). */
const LEVEL_ID_FILTER_CAP = 10_000;

/**
 * Resolve level IDs for admin filters (e.g. curation management search).
 * Uses the same query parsing and alias-aware field search as public level search.
 */
export async function searchLevelIds(
  query: string,
  filters: Record<string, unknown> = {},
  isSuperAdmin = false,
): Promise<number[]> {
  const normalized = normalizeLevelSearchQuery(query);
  if (!normalized.ok || !normalized.query) {
    return [];
  }

  const { hits } = await searchLevels(normalized.query, {
    ...filters,
    offset: 0,
    limit: LEVEL_ID_FILTER_CAP,
  }, isSuperAdmin);

  return hits
    .map((hit) => Number(hit.id))
    .filter((id) => Number.isFinite(id) && id > 0);
}

function levelTextShouldClauses(query: string, excludeAliases: boolean): any[] {
  const searchGroups = parseSearchQueryWithPUA(query.trim(), false);
  const should: any[] = [];
  if (searchGroups.length === 0) {
    return should;
  }
  for (const group of searchGroups) {
    const andConditions = group.terms.map((term) => buildFieldSearchQuery(term, excludeAliases));
    should.push(andConditions.length === 1 ? andConditions[0] : boolMust(andConditions));
  }
  return should;
}

/**
 * Resolve level IDs matching text search within a known id set (e.g. pending rating queue).
 * Bypasses {@link searchLevels}' public page `limit` cap of 100 — uses size up to the set length
 * (max {@link LEVEL_ID_FILTER_CAP}). Restricts via `ids` query. Rating queues pass
 * `requireToRate` (default true); pass-submission search sets it false so rated charts still match.
 */
export async function searchLevelIdsInSet(
  query: string,
  levelIds: number[],
  filters: { excludeAliases?: boolean | string; requireToRate?: boolean } = {},
): Promise<number[]> {
  const unique = [...new Set(levelIds)].filter((id) => id != null && id > 0);
  if (unique.length === 0) {
    return [];
  }

  const normalized = normalizeLevelSearchQuery(query);
  if (!normalized.ok || !normalized.query) {
    return [];
  }

  let q = normalized.query;
  if (q.length > 255) {
    q = q.substring(0, 255);
  }

  const requireToRate = filters.requireToRate !== false;
  const must: any[] = [
    idsQuery(unique),
    termField('isDeleted', false),
  ];
  if (requireToRate) {
    must.push(termField('toRate', true));
    must.push(termField('isHidden', false));
  }
  const excludeAliases = filters.excludeAliases === true || filters.excludeAliases === 'true';
  const should = levelTextShouldClauses(q, excludeAliases);

  if (should.length === 0) {
    return [];
  }

  const size = Math.min(unique.length, LEVEL_ID_FILTER_CAP);
  try {
    const response = await client.search({
      index: levelIndexName,
      query: {
        bool: {
          must,
          should,
          minimum_should_match: 1,
        },
      },
      from: 0,
      size,
      _source: false,
      track_total_hits: false,
    });

    return response.hits.hits
      .map((hit) => parseInt(String(hit._id), 10))
      .filter((id) => Number.isFinite(id) && id > 0);
  } catch (error) {
    logger.error('Error in searchLevelIdsInSet:', error);
    throw error;
  }
}

export type QueueLevelListFilters = {
  excludeAliases?: boolean | string;
  flow?: string | null;
  clearedFilter?: string;
  availableDlFilter?: string;
  pguRange?: { from?: string; to?: string };
  specialDifficulties?: string[];
  facetQueryV1?: FacetQueryV1 | null;
};

function queueListFiltersActive(filters: QueueLevelListFilters): boolean {
  return Boolean(
    filters.pguRange
    || (filters.specialDifficulties && filters.specialDifficulties.length > 0)
    || (filters.clearedFilter && filters.clearedFilter !== 'show')
    || (filters.availableDlFilter && filters.availableDlFilter !== 'show')
    || filters.facetQueryV1,
  );
}

/**
 * Level-list field search plus level filter clauses, restricted to a queue.
 * An empty query with no list filters matches nothing.
 */
async function searchIndexedQueueLevelIds(
  query: string,
  baseFilters: any,
  listFilters: QueueLevelListFilters,
  logLabel: string,
): Promise<number[]> {
  const trimmed = (query || '').trim();
  let q = '';
  if (trimmed) {
    const normalized = normalizeLevelSearchQuery(trimmed);
    if (!normalized.ok) return [];
    q = normalized.query.length > 255 ? normalized.query.substring(0, 255) : normalized.query;
  }
  if (!q && !queueListFiltersActive(listFilters)) {
    return [];
  }

  const { must } = await buildLevelSearchFilters({ ...baseFilters, ...listFilters }, false);
  const excludeAliases = listFilters.excludeAliases === true || listFilters.excludeAliases === 'true';
  const should = q ? levelTextShouldClauses(q, excludeAliases) : [];
  if (q && should.length === 0) {
    return [];
  }

  try {
    const response = await client.search({
      index: levelIndexName,
      query: {
        bool: {
          must,
          ...(should.length > 0 && { should, minimum_should_match: 1 }),
        },
      },
      from: 0,
      size: LEVEL_ID_FILTER_CAP,
      _source: false,
      track_total_hits: false,
    });

    return response.hits.hits
      .map((hit) => parseInt(String(hit._id), 10))
      .filter((id) => Number.isFinite(id) && id > 0);
  } catch (error) {
    logger.error(`Error in ${logLabel}:`, error);
    throw error;
  }
}

/** Text search and level-list filters inside the curation rating queue. */
export async function searchCurationQueueLevelIds(
  query: string,
  filters: QueueLevelListFilters = {},
): Promise<number[]> {
  return searchIndexedQueueLevelIds(
    query,
    { deletedFilter: 'hide', toCuration: true, curationFlow: filters.flow },
    filters,
    'searchCurationQueueLevelIds',
  );
}

/** Text search and level-list filters inside the difficulty rating queue. */
export async function searchRatingQueueLevelIds(
  query: string,
  filters: QueueLevelListFilters = {},
): Promise<number[]> {
  return searchIndexedQueueLevelIds(
    query,
    { deletedFilter: 'hide', toRate: true, ratingAverageDifficulty: true },
    filters,
    'searchRatingQueueLevelIds',
  );
}

export function convertLevelSearchHit(source: Record<string, any>, diffs: Difficulty[]): any {
  return {
    ...source,

    difficulty: diffs.find(diff => diff.id === source.diffId),

    song: convertFromPUA(source.song as string),
    artist: convertFromPUA(source.artist as string),
    creator: convertFromPUA(source.creator as string),
    suffix: decodePuaTextOrNull(source.suffix),
    team: convertFromPUA(source.team as string),
    videoLink: convertFromPUA(source.videoLink as string),
    dlLink: convertFromPUA(source.dlLink as string),
    publicComments: source.publicComments != null ? convertFromPUA(source.publicComments as string) : null,
    description: source.description != null ? convertFromPUA(source.description as string) : null,
    workshopLink: source.workshopLink != null ? convertFromPUA(source.workshopLink as string) : null,
    notes: source.notes != null ? convertFromPUA(source.notes as string) : null,
    legacyDllink: convertFromPUA(source.legacyDllink as string),
    aliases: source.aliases?.map((alias: Record<string, any>) => ({
      ...alias,
      originalValue: convertFromPUA(alias.originalValue as string),
      alias: convertFromPUA(alias.alias as string)
    })),
    songObject: source.songObject ? {
      ...source.songObject,
      name: convertFromPUA(source.songObject.name as string),
      aliases: source.songObject.aliases?.map((alias: Record<string, any>) => ({
        ...alias,
        alias: convertFromPUA(alias.alias as string)
      }))
    } : null,
    artists: source.artists?.map((artist: Record<string, any>) => ({
      ...artist,
      name: convertFromPUA(artist.name as string),
      aliases: artist.aliases?.map((alias: Record<string, any>) => ({
        ...alias,
        alias: convertFromPUA(alias.alias as string)
      })) || []
    })),
    levelCredits: source.levelCredits
      ? sortLevelCredits(source.levelCredits).map((credit: Record<string, any>) => ({
          ...credit,
          creator: credit.creator ? {
            ...credit.creator,
            name: convertFromPUA(credit.creator.name as string),
            creatorAliases: credit.creator.creatorAliases?.map((alias: Record<string, any>) => ({
              ...alias,
              name: convertFromPUA(alias.name as string)
            }))
          } : null
        }))
      : source.levelCredits,
    teamObject: source.teamObject ? {
      ...source.teamObject,
      name: convertFromPUA(source.teamObject.name as string),
      aliases: source.teamObject.aliases?.map((alias: Record<string, any>) => ({
        ...alias,
        name: convertFromPUA(alias.name as string)
      }))
    } : null,
  };
}

/**
 * Secondary bucket within the same primary difficulty (sort asc: lower first).
 * 0 = community average harder than the level's difficulty (comparison only when avg exists in map).
 * 1 = community average at or below the level's difficulty.
 * 2 = missing averageDifficultyId, unknown average id, or unknown level difficulty — lowest priority.
 */
const DIFF_AVG_TIER_SCRIPT = `
  if (doc['diffId'].size() == 0) {
    return 2;
  }

  int levelDifficultyId = (int) doc['diffId'].value;
  String levelDifficultyIdKey = Integer.toString(levelDifficultyId);
  if (!params.difficultySortOrderById.containsKey(levelDifficultyIdKey)) {
    return 2;
  }

  int levelDifficultySortOrder = params.difficultySortOrderById.get(levelDifficultyIdKey);
  if (doc['rating.averageDifficultyId'].size() == 0) {
    return 2;
  }

  int communityAverageDifficultyId = (int) doc['rating.averageDifficultyId'].value;
  String communityAverageDifficultyIdKey = Integer.toString(communityAverageDifficultyId);
  if (!params.difficultySortOrderById.containsKey(communityAverageDifficultyIdKey)) {
    return 2;
  }

  int communityAverageDifficultySortOrder = params.difficultySortOrderById.get(communityAverageDifficultyIdKey);
  if (communityAverageDifficultySortOrder > levelDifficultySortOrder) {
    return 0;
  }

  if (communityAverageDifficultyId == levelDifficultyId) {
    return 2;
  }


  return 1;
`.trim();

/**
 * Within tier 0/1: sort by community average difficulty sort order (desc = harder first).
 * Tier 2 (missing/unknown avg): constant so ties break on id only.
 */
const DIFF_AVG_SECONDARY_SCRIPT = `
  if (doc['rating.averageDifficultyId'].size() == 0) {
    return params.missingAverageDifficultySortKey;
  }
  int communityAverageDifficultyId = (int) doc['rating.averageDifficultyId'].value;
  String communityAverageDifficultyIdKey = Integer.toString(communityAverageDifficultyId);
  if (!params.difficultySortOrderById.containsKey(communityAverageDifficultyIdKey)) {
    return params.unknownAverageDifficultySortKey;
  }
  return params.difficultySortOrderById.get(communityAverageDifficultyIdKey);
`.trim();

/**
 * Effective base score: level.baseScore || difficulty.baseScore || 0 (JS truthiness on level.baseScore).
 * difficulty.baseScore comes from params.difficultyBaseScoreByDiffId (DB truth, non-zero entries only).
 */
const BASESCORE_SORT_SCRIPT = `
  if (doc['baseScore'].size() != 0) {
    double levelBase = doc['baseScore'].value;
    if (levelBase != 0) {
      return levelBase;
    }
  }
  if (doc['diffId'].size() == 0) {
    return 0;
  }
  String diffIdKey = Integer.toString((int) doc['diffId'].value);
  if (params.difficultyBaseScoreById.containsKey(diffIdKey)) {
    return params.difficultyBaseScoreById.get(diffIdKey);
  }
  return 0;
`.trim();

/**
 * Rating-queue difficulty order. Manager average, then community average.
 * Missing or unknown averages sort last in either direction.
 */
const RATING_AVERAGE_DIFFICULTY_SORT_SCRIPT = `
  if (doc['rating.averageDifficultyId'].size() != 0) {
    String managerKey = Integer.toString((int) doc['rating.averageDifficultyId'].value);
    if (params.difficultySortOrderById.containsKey(managerKey)) {
      return params.difficultySortOrderById.get(managerKey);
    }
  }
  if (doc['rating.communityDifficultyId'].size() != 0) {
    String communityKey = Integer.toString((int) doc['rating.communityDifficultyId'].value);
    if (params.difficultySortOrderById.containsKey(communityKey)) {
      return params.difficultySortOrderById.get(communityKey);
    }
  }
  return params.missingPrimaryDifficultySortKey;
`.trim();

async function getLevelSortOptions(
  sort?: string,
  options?: { ratingAverageDifficulty?: boolean },
): Promise<any[]> {
  const direction = sort?.split('_').pop() === 'ASC' ? 'asc' : 'desc';
  const sortKey = sort?.split('_').slice(0, -1).join('_');

  switch (sortKey) {
    case 'RECENT':
      return [{ id: direction }];
    case 'DIFF': {
      const difficultySortOrderById = await getDifficultySortOrderByDiffId();
      if (options?.ratingAverageDifficulty) {
        const missingPrimaryDifficultySortKey = direction === 'asc' ? 2147483647 : -2147483648;
        return [
          {
            _script: {
              type: 'number',
              order: direction,
              script: {
                source: RATING_AVERAGE_DIFFICULTY_SORT_SCRIPT,
                params: {
                  difficultySortOrderById,
                  missingPrimaryDifficultySortKey,
                },
              },
            },
          },
          { id: 'desc' },
        ];
      }
      const missingAverageDifficultySortKey = 0;
      const unknownAverageDifficultySortKey = -2147483648;
      return [
        buildPrimaryDifficultySortScript('diffId', direction, difficultySortOrderById),
        {
          _script: {
            type: 'number',
            order: 'asc',
            script: {
              source: DIFF_AVG_TIER_SCRIPT,
              params: { difficultySortOrderById },
            },
          },
        },
        {
          _script: {
            type: 'number',
            order: 'desc',
            script: {
              source: DIFF_AVG_SECONDARY_SCRIPT,
              params: {
                difficultySortOrderById,
                missingAverageDifficultySortKey,
                unknownAverageDifficultySortKey,
              },
            },
          },
        },
        { id: 'desc' },
      ];
    }
    case 'CLEARS':
      return [{ uniqueClears: direction }, { id: 'desc' }];
    case 'TOTAL_CLEARS':
      return [{ clears: direction }, { id: 'desc' }];
    case 'BASESCORE': {
      const [difficultyBaseScoreById, difficultySortOrderById] = await Promise.all([
        getDifficultyBaseScoreByDiffId(),
        getDifficultySortOrderByDiffId(),
      ]);
      return [
        {
          _script: {
            type: 'number',
            order: direction,
            script: {
              source: BASESCORE_SORT_SCRIPT,
              params: { difficultyBaseScoreById },
            },
          },
        },
        buildPrimaryDifficultySortScript('diffId', direction, difficultySortOrderById),
        { id: 'desc' },
      ];
    }
    case 'LIKES':
      return [{ likes: direction }, { id: 'desc' }];
    case 'BPM':
      return [{ bpm: { order: direction, missing: '_last' } }, { id: 'desc' }];
    case 'TILES':
      return [{ tilecount: { order: direction, missing: '_last' } }, { id: 'desc' }];
    case 'TIME':
      return [{ levelLengthInMs: { order: direction, missing: '_last' } }, { id: 'desc' }];
    case 'RANDOM':
      return getSeededRandomSortOptions(direction);
    default:
      return [{ id: 'desc' }];
  }
}

/**
 * Order level ids with the same sort scripts as the public level list.
 * Ids missing from the index are appended after the Elasticsearch order.
 * `seed` is set for RANDOM (generated when the caller did not send one).
 */
export async function orderLevelIds(
  levelIds: number[],
  sortKey: LevelQueueSort,
  order: RatingQueueOrder,
  seed?: number | null,
  options?: { ratingAverageDifficulty?: boolean },
): Promise<{ ids: number[]; seed?: number }> {
  const unique = [...new Set(levelIds)].filter((id) => id != null && id > 0);
  if (sortKey === 'RANDOM' && unique.length === 0) {
    return { ids: [], seed: resolveSearchSeed(seed) };
  }
  if (unique.length === 0) {
    return { ids: [] };
  }

  const capped = unique.slice(0, LEVEL_ID_FILTER_CAP);
  const overflow = unique.slice(LEVEL_ID_FILTER_CAP);
  const sort = await getLevelSortOptions(`${sortKey}_${order}`, options);
  let resolvedSeed: number | undefined;
  let query: any = {
    bool: {
      filter: [idsQuery(capped)],
    },
  };
  if (sortKey === 'RANDOM') {
    resolvedSeed = resolveSearchSeed(seed);
    query = wrapQueryWithSeededRandom(query, resolvedSeed);
  }

  try {
    const response = await client.search({
      index: levelIndexName,
      query,
      sort,
      size: capped.length,
      _source: false,
      track_total_hits: false,
    });

    const ordered: number[] = [];
    const seen = new Set<number>();
    for (const hit of response.hits.hits) {
      const id = parseInt(String(hit._id), 10);
      if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
    for (const id of capped) {
      if (!seen.has(id)) ordered.push(id);
    }
    ordered.push(...overflow);
    return { ids: ordered, seed: resolvedSeed };
  } catch (error) {
    logger.error('Error in orderLevelIds:', error);
    throw error;
  }
}


