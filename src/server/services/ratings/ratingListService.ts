import { createHash } from 'crypto';
import { Op, literal } from 'sequelize';
import * as Sentry from '@sentry/node';
import Rating from '@/models/levels/Rating.js';
import RatingDetail from '@/models/levels/RatingDetail.js';
import RatingAccuracySample from '@/models/levels/RatingAccuracySample.js';
import Level from '@/models/levels/Level.js';
import LevelRequest from '@/models/levels/LevelRequest.js';
import Difficulty from '@/models/levels/Difficulty.js';
import Pass from '@/models/passes/Pass.js';
import User from '@/models/auth/User.js';
import {
  orderLevelIds,
  searchRatingQueueLevelIds,
} from '@/server/services/elasticsearch/search/levels/levelSearch.js';
import {
  isLevelQueueSort,
  orderRowsByLevelIds,
  parseRatingQueueOrder,
  parseRatingQueueSeed,
  parseRatingQueueSort,
  type RatingQueueOrder,
  type RatingQueueSort,
} from '@/misc/utils/data/ratingQueueSort.js';
import {
  parseRatingQueueLevelFilters,
  ratingQueueLevelFiltersActive,
  type RatingQueueLevelFilters,
} from '@/misc/utils/data/ratingQueueLevelFilters.js';
import { parseFacetQueryString } from '@/misc/utils/search/facetQuery.js';
import { fetchLevelsByIdsFromElasticsearch } from '@/server/services/elasticsearch/search/levels/fetchLevelsByIdsFromElasticsearch.js';
import { pruneLevelForRatingList } from '@/server/services/elasticsearch/search/levels/ratingReferencedLevelSerialize.js';
import { getOrFetchCacheLayer } from '@/server/middleware/stackedCacheLayers.js';
import { logger } from '@/server/services/core/LoggerService.js';
import {
  isDiscordVoteCard,
  isUniversalRatingProposal,
  includeRequestBandsFromFlags,
  type RequestPguBand,
} from '@/misc/utils/data/RatingUtils.js';
import { sseManager, SSE_SOURCES } from '@/misc/utils/server/sse.js';
import { parseZenIncludeBands } from '@/server/services/ratings/zenRatingConstants.js';
import {
  attachSerializedAccuracySamples,
} from '@/server/services/ratings/ratingAccuracyService.js';
import { attachRatingFlow } from '@/server/services/ratings/ratingFlowAttach.js';
import { autoraterHideBand, type RatingFlowId } from '@/misc/utils/data/ratingFlow.js';

const DISCORD_VOTE_LEVEL_IDS_SQL = `(SELECT DISTINCT levelId FROM level_requests WHERE type = 'rerate' AND linkedRatingId IS NOT NULL AND discordThreadClosed = 0 AND (immediateSettle = 1 OR status = 'discord_vote' OR discordMessageUrl IS NOT NULL) UNION SELECT DISTINCT levelId FROM ratings WHERE discordMessageUrl IS NOT NULL AND discordThreadClosed = 0 AND confirmedAt IS NULL)`;

export const RATING_LIST_PAGE_SIZE = 30;
export const RATING_LIST_CACHE_TTL_SEC = 300;
export const RATING_LIST_CACHE_TAG = 'admin:ratings';

export type RatingListSort = RatingQueueSort;
export type RatingListOrder = RatingQueueOrder;
export type ShowHideOnly = 'show' | 'hide' | 'only';
export type VoteFilter = 'only' | 'exclude' | undefined;

export interface RatingListQuery extends RatingQueueLevelFilters {
  offset: number;
  limit: number;
  query: string;
  sort: RatingListSort;
  order: RatingListOrder;
  lowDiff: ShowHideOnly;
  fourVote: ShowHideOnly;
  /** Non-community rating count used by fourVote hide/only. Defaults to 4. */
  fourVoteMin: number;
  /** Computed agreement state. Applied after hydrate. `all` keeps every state. */
  rankState: 'all' | 'rankable' | 'ratingOff';
  myRated: ShowHideOnly;
  zeroClears: boolean;
  /** When set, keep rows whose computed flow is in this list. Applied after hydrate. */
  flows: RatingFlowId[] | null;
  vote: VoteFilter;
  excludeUniversals: boolean;
  /** When set, keep only these request bands from the proposal string. */
  includeRequestBands?: RequestPguBand[] | null;
  userId: string | null;
  levelIdsFilter: number[] | null;
  /** Client seed for RANDOM. Null lets the server generate one. */
  seed: number | null;
}

export interface RatingListPage {
  results: Record<string, unknown>[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  /** Present for RANDOM so the client can keep the same shuffle across pages. */
  seed?: number;
}

const MANAGER_DETAIL_COUNT_SQL = `(
  SELECT COUNT(*) FROM rating_details AS rd
  WHERE rd.ratingId = Rating.id AND rd.isCommunityRating = 0
)`;

function parseRankStateFilter(value: unknown): 'all' | 'rankable' | 'ratingOff' {
  const text = String(value || '').trim();
  if (text === 'rankable' || text === 'ratingOff') return text;
  return 'all';
}

function parseFourVoteMin(value: unknown): number {
  if (value == null || value === '') return 4;
  const n = Number(value);
  if (!Number.isFinite(n)) return 4;
  return Math.min(99, Math.max(1, Math.floor(n)));
}

function normalizeIncludeRequestBands(
  bands: RequestPguBand[] | null | undefined
): Set<RequestPguBand> | null {
  if (!bands) return null;
  return new Set(
    bands.filter(
      (band): band is RequestPguBand =>
        band === 'P' || band === 'G' || band === 'U'
    )
  );
}

async function autoraterBandsByRatingId(ratingIds: number[]): Promise<Map<number, RequestPguBand>> {
  const autoraterId = (process.env.AUTORATER_UUID || '').trim();
  const bands = new Map<number, RequestPguBand>();
  if (!autoraterId || ratingIds.length === 0) return bands;
  const details = await RatingDetail.findAll({
    where: {
      ratingId: { [Op.in]: ratingIds },
      userId: autoraterId,
      isCommunityRating: false,
    },
    attributes: ['ratingId', 'rating'],
  });
  for (const detail of details) {
    const band = autoraterHideBand(detail.rating);
    if (band) bands.set(detail.ratingId, band);
  }
  return bands;
}

/**
 * Parse the search box: `vote` / `-vote` tokens, then the remainder as standard
 * level search (`field:value`, commas for AND, `|` for OR).
 */
export function parseRatingSearchBox(raw: string): {
  textQuery: string;
  vote: VoteFilter;
} {
  let vote: VoteFilter;
  let text = (raw || '').trim();

  if (/^vote$/i.test(text)) {
    return { textQuery: '', vote: 'only' };
  }
  if (text.toLowerCase().includes('-vote')) {
    vote = 'exclude';
    text = text.replace(/-vote/gi, '').trim();
  }
  return { textQuery: text, vote };
}

function normalizeShowHideOnly(value: unknown): ShowHideOnly {
  const v = String(value || 'show');
  if (v === 'hide' || v === 'only') return v;
  return 'show';
}

/** `myRated` show/hide/only; legacy `hideRated=true` maps to hide. User-specific. */
function parseMyRated(
  reqQuery: Record<string, unknown>,
  userId?: string | null
): ShowHideOnly {
  if (!userId) return 'show';
  const raw = reqQuery.myRated ?? reqQuery.hideRated;
  if (raw === 'hide' || raw === 'only' || raw === 'show') return raw;
  if (raw === true || raw === 'true' || raw === '1') return 'hide';
  return 'show';
}

export function parseRatingListQuery(
  reqQuery: Record<string, unknown>,
  userId?: string | null
): RatingListQuery {
  const offset = Math.max(0, Number(reqQuery.offset) || 0);
  const limit = Math.min(
    RATING_LIST_PAGE_SIZE,
    Math.max(1, Number(reqQuery.limit) || RATING_LIST_PAGE_SIZE),
  );

  const sort = parseRatingQueueSort(reqQuery.sort, 'id');
  const order = parseRatingQueueOrder(reqQuery.order);
  const seed = parseRatingQueueSeed(reqQuery.seed);

  const lowDiff = normalizeShowHideOnly(reqQuery.lowDiff);
  let includeRequestBands: RequestPguBand[] | null = null;
  if (
    reqQuery.includeP !== undefined ||
    reqQuery.includeG !== undefined ||
    reqQuery.includeU !== undefined
  ) {
    const { includeP, includeG, includeU } = parseZenIncludeBands(reqQuery);
    includeRequestBands = includeRequestBandsFromFlags(includeP, includeG, includeU);
  }
  const fourVote = normalizeShowHideOnly(reqQuery.fourVote);
  const fourVoteMin = parseFourVoteMin(reqQuery.fourVoteMin);
  const rankState = parseRankStateFilter(reqQuery.rankState);
  const myRated = parseMyRated(reqQuery, userId);
  const zeroClears =
    reqQuery.zeroClears === true ||
    reqQuery.zeroClears === 'true' ||
    reqQuery.zeroClears === '1';
  const flowNumber = Number(reqQuery.flow);
  const flows: RatingFlowId[] | null =
    flowNumber === 1 || flowNumber === 2 || flowNumber === 3 ? [flowNumber] : null;

  let vote: VoteFilter;
  if (reqQuery.vote === 'only' || reqQuery.vote === 'exclude') {
    vote = reqQuery.vote;
  }

  const box = parseRatingSearchBox(String(reqQuery.query || ''));
  if (box.vote) {
    vote = box.vote;
  }

  return {
    offset,
    limit,
    query: box.textQuery,
    sort,
    order,
    lowDiff,
    fourVote,
    fourVoteMin,
    rankState,
    myRated,
    zeroClears,
    flows,
    vote,
    excludeUniversals: false,
    includeRequestBands,
    userId: userId || null,
    levelIdsFilter: null,
    seed,
    ...parseRatingQueueLevelFilters(reqQuery),
  };
}

export function ratingListPageCacheKey(params: RatingListQuery): string {
  const payload = JSON.stringify({
    q: params.query,
    sort: params.sort,
    order: params.order,
    lowDiff: params.lowDiff,
    fourVote: params.fourVote,
    fourVoteMin: params.fourVoteMin,
    rankState: params.rankState,
    zeroClears: params.zeroClears,
    flows: params.flows ?? null,
    vote: params.vote ?? null,
    excludeUniversals: params.excludeUniversals,
    includeRequestBands: params.includeRequestBands ?? null,
    offset: params.offset,
    limit: params.limit,
    levelIds: params.levelIdsFilter ?? null,
    ...(params.sort === 'RANDOM' ? { seed: params.seed } : {}),
    pguFrom: params.pguFrom,
    pguTo: params.pguTo,
    specialDifficulties: params.specialDifficulties,
    clearedFilter: params.clearedFilter,
    availableDlFilter: params.availableDlFilter,
    facetQuery: params.facetQuery,
  });
  const hash = createHash('sha1').update(payload).digest('hex').slice(0, 16);
  return `cache:layer:admin:ratings:page:${hash}`;
}

function slimDetails(
  details: Array<{
    id: number;
    userId: string;
    rating: string;
    isCommunityRating: boolean;
    username?: string | null;
  }>
): Array<{
  id: number;
  userId: string;
  rating: string;
  isCommunityRating: boolean;
  username: string | null;
}> {
  return details.map((d) => ({
    id: d.id,
    userId: d.userId,
    rating: d.rating,
    isCommunityRating: d.isCommunityRating,
    username: d.username ?? null,
  }));
}

export async function hydrateRatingListRows(
  ratings: Rating[]
): Promise<Record<string, unknown>[]> {
  if (ratings.length === 0) return [];

  const levelIds = [...new Set(ratings.map((r) => r.levelId).filter((id) => id > 0))];
  const esLevels = await fetchLevelsByIdsFromElasticsearch(levelIds);
  const levelsById = new Map<number, Record<string, unknown>>();

  for (const [id, level] of esLevels) {
    const pruned = pruneLevelForRatingList(level);
    if (pruned) levelsById.set(id, pruned);
  }

  const missingIds = levelIds.filter((id) => !levelsById.has(id));
  if (missingIds.length > 0) {
    const mysqlLevels = await Level.findAll({
      where: {
        id: missingIds,
        isDeleted: false,
        isHidden: false,
        toRate: true,
      },
      attributes: [
        'id',
        'song',
        'artist',
        'creator',
        'diffId',
        'clears',
        'rerateNum',
        'rerateReason',
        'notes',
        'suffix',
        'songId',
        'team',
        'videoLink',
        'dlLink',
        'workshopLink',
        'toRate',
      ],
      include: [
        {
          association: 'levelCredits',
          required: false,
              attributes: ['role', 'sortOrder', 'id'],
          include: [{ association: 'creator', attributes: ['id', 'name'], required: false }],
        },
        {
          association: 'songObject',
          required: false,
          attributes: ['id', 'name'],
        },
        {
          association: 'teamObject',
          required: false,
          attributes: ['id', 'name'],
        },
      ],
    });
    for (const level of mysqlLevels) {
      const pruned = pruneLevelForRatingList(
        level.toJSON() as unknown as Record<string, unknown>
      );
      if (pruned && typeof pruned.id === 'number') {
        levelsById.set(pruned.id, pruned);
      }
    }
  }

  const ratingIds = ratings.map((r) => r.id);
  const details = await RatingDetail.findAll({
    where: { ratingId: ratingIds },
    attributes: ['id', 'ratingId', 'userId', 'rating', 'isCommunityRating'],
    include: [
      {
        model: User,
        as: 'user',
        attributes: ['username'],
        required: false,
      },
    ],
  });
  const detailsByRatingId = new Map<number, typeof details>();
  for (const d of details) {
    const list = detailsByRatingId.get(d.ratingId) || [];
    list.push(d);
    detailsByRatingId.set(d.ratingId, list);
  }

  const linkedRequests = await LevelRequest.findAll({
    where: {
      linkedRatingId: {[Op.in]: ratingIds},
      type: 'rerate',
    },
    attributes: ['linkedRatingId', 'immediateSettle', 'status', 'discordMessageUrl', 'discordThreadClosed'],
  });
  const linkedByRatingId = new Map<number, (typeof linkedRequests)[number]>();
  for (const request of linkedRequests) {
    if (request.linkedRatingId == null) continue;
    linkedByRatingId.set(request.linkedRatingId, request);
  }

  const rows: Record<string, unknown>[] = [];
  for (const rating of ratings) {
    const level = levelsById.get(rating.levelId);
    if (!level) {
      const lvl = await Level.findByPk(rating.levelId, {
        attributes: ['id', 'toRate', 'isDeleted', 'isHidden'],
      });
      if (!lvl || lvl.toRate === false || lvl.isDeleted || lvl.isHidden) {
        Sentry.captureMessage('rating_queue_toRate_divergence', {
          level: 'warning',
          extra: {
            ratingId: rating.id,
            levelId: rating.levelId,
            toRate: lvl?.toRate,
            isDeleted: lvl?.isDeleted,
            isHidden: lvl?.isHidden,
          },
        });
      }
      continue;
    }

    const plain = rating.toJSON() as unknown as Record<string, unknown>;
    delete plain.level;
    plain.level = level;
    const rerateNum = typeof level.rerateNum === 'string' ? level.rerateNum : null;
    const linked = linkedByRatingId.get(rating.id);
    const requestOwnsThread = Boolean(
      linked && (linked.discordMessageUrl || linked.immediateSettle || linked.status === 'discord_vote'),
    );
    plain.isDiscordVote = isDiscordVoteCard({
      rerateNum,
      requesterFR: typeof rating.requesterFR === 'string' ? rating.requesterFR : null,
      immediateSettle: linked?.immediateSettle,
      requestStatus: linked?.status,
      discordMessageUrl: linked?.discordMessageUrl
        || (typeof plain.discordMessageUrl === 'string' ? plain.discordMessageUrl : null),
      discordThreadClosed: requestOwnsThread
        ? Boolean(linked?.discordThreadClosed)
        : Boolean(plain.discordThreadClosed),
    });
    plain.details = slimDetails(
      (detailsByRatingId.get(rating.id) || []).map((d) => ({
        id: d.id,
        userId: d.userId,
        rating: d.rating,
        isCommunityRating: d.isCommunityRating,
        username: d.user?.username ?? null,
      }))
    );
    rows.push(plain);
  }
  await attachRatingFlow(rows);
  return rows;
}

function queueEsFilters(filters: RatingQueueLevelFilters) {
  return {
    clearedFilter: filters.clearedFilter,
    availableDlFilter: filters.availableDlFilter,
    specialDifficulties: filters.specialDifficulties,
    pguRange: filters.pguFrom && filters.pguTo
      ? { from: filters.pguFrom, to: filters.pguTo }
      : undefined,
    facetQueryV1: parseFacetQueryString(filters.facetQuery),
  };
}

async function resolveSearchLevelIds(
  params: RatingListQuery,
): Promise<number[] | 'empty' | null> {
  if (params.levelIdsFilter && params.levelIdsFilter.length > 0) {
    return params.levelIdsFilter;
  }
  if (!params.query && !ratingQueueLevelFiltersActive(params)) {
    return null;
  }

  const matched = await searchRatingQueueLevelIds(params.query, queueEsFilters(params));
  if (matched.length === 0) {
    return 'empty';
  }
  return matched;
}

async function fetchRatingListPageInternal(params: RatingListQuery): Promise<RatingListPage> {
  const searchIds = await resolveSearchLevelIds(params);
  if (searchIds === 'empty') {
    return {
      results: [],
      total: 0,
      offset: params.offset,
      limit: params.limit,
      hasMore: false,
    };
  }

  const includeBandSet = normalizeIncludeRequestBands(params.includeRequestBands);
  if (includeBandSet && includeBandSet.size === 0) {
    return {
      results: [],
      total: 0,
      offset: params.offset,
      limit: params.limit,
      hasMore: false,
    };
  }

  const ratingWhere: Record<string, unknown> = { confirmedAt: null };
  if (searchIds) {
    ratingWhere.levelId = { [Op.in]: searchIds };
  }
  if (params.lowDiff === 'hide') {
    ratingWhere.lowDiff = false;
  } else if (params.lowDiff === 'only') {
    ratingWhere.lowDiff = true;
  }

  const levelWhere: Record<string, unknown> = {
    toRate: true,
    isDeleted: false,
    isHidden: false,
  };
  if (params.zeroClears) {
    levelWhere.clears = 0;
  }

  if (params.vote === 'only') {
    Object.assign(levelWhere, {
      [Op.or]: [
        {rerateNum: {[Op.regexp]: '^vote'}},
        {id: {[Op.in]: literal(DISCORD_VOTE_LEVEL_IDS_SQL)}},
      ],
    });
  } else if (params.vote === 'exclude') {
    Object.assign(levelWhere, {
      [Op.and]: [
        {
          [Op.or]: [
            {rerateNum: {[Op.is]: null}},
            {rerateNum: ''},
            {rerateNum: {[Op.notRegexp]: '^vote'}},
          ],
        },
        {id: {[Op.notIn]: literal(DISCORD_VOTE_LEVEL_IDS_SQL)}},
      ],
    });
  }

  if (params.myRated !== 'show' && params.userId) {
    const ratedIdsSql = `(SELECT ratingId FROM rating_details WHERE userId = ${Rating.sequelize!.escape(params.userId)})`;
    ratingWhere.id = {
      [params.myRated === 'only' ? Op.in : Op.notIn]: literal(ratedIdsSql),
    };
    // Match legacy client: hide also hid VOTE queue entries
    if (params.myRated === 'hide' && !params.vote) {
      Object.assign(levelWhere, {
        [Op.and]: [
          {
            [Op.or]: [
              {rerateNum: {[Op.is]: null}},
              {rerateNum: ''},
              {rerateNum: {[Op.notRegexp]: '^vote'}},
            ],
          },
          {id: {[Op.notIn]: literal(DISCORD_VOTE_LEVEL_IDS_SQL)}},
        ],
      });
    }
  }

  const havingParts: string[] = [];
  if (params.fourVote === 'hide') {
    havingParts.push(`${MANAGER_DETAIL_COUNT_SQL} < ${params.fourVoteMin}`);
  } else if (params.fourVote === 'only') {
    havingParts.push(`${MANAGER_DETAIL_COUNT_SQL} >= ${params.fourVoteMin}`);
  }

  const orderClause: any[] = [];
  if (params.sort === 'ratings') {
    orderClause.push([literal(MANAGER_DETAIL_COUNT_SQL), params.order]);
  } else if (params.sort === 'updatedAt') {
    orderClause.push(['updatedAt', params.order]);
  } else if (params.sort === 'createdAt') {
    orderClause.push(['createdAt', params.order]);
  } else {
    orderClause.push(['levelId', params.order]);
  }

  const levelInclude = {
    model: Level,
    as: 'level',
    required: true,
    attributes: ['id', 'toRate', 'rerateNum'],
    where: levelWhere,
  };

  const bandFiltered = Boolean(includeBandSet && includeBandSet.size < 3);
  const rankStateFiltered = params.rankState === 'rankable' || params.rankState === 'ratingOff';
  const memoryPage = Boolean(params.flows?.length) || rankStateFiltered;
  const levelSortKey = isLevelQueueSort(params.sort) ? params.sort : null;
  const sqlPage = !bandFiltered && !memoryPage && !levelSortKey;

  const findOptions: any = {
    where: ratingWhere,
    include: [levelInclude],
    order: orderClause,
    subQuery: false,
  };
  if (sqlPage) {
    findOptions.limit = params.limit;
    findOptions.offset = params.offset;
  }

  if (havingParts.length > 0) {
    findOptions.attributes = {
      include: [[literal(MANAGER_DETAIL_COUNT_SQL), 'managerDetailCount']],
    };
    findOptions.group = ['Rating.id'];
    findOptions.having = literal(havingParts.join(' AND '));
  }

  let total = 0;
  if (sqlPage) {
    if (havingParts.length > 0) {
      const countRows = await Rating.findAll({
        where: ratingWhere,
        include: [
          {
            model: Level,
            as: 'level',
            required: true,
            attributes: [],
            where: levelWhere,
          },
        ],
        attributes: ['id'],
        group: ['Rating.id'],
        having: literal(havingParts.join(' AND ')),
        subQuery: false,
      });
      total = countRows.length;
    } else {
      total = await Rating.count({
        where: ratingWhere,
        include: [
          {
            model: Level,
            as: 'level',
            required: true,
            attributes: [],
            where: levelWhere,
          },
        ],
        distinct: true,
        col: 'id',
      });
    }
  }

  const ratings = await Rating.findAll(findOptions);
  let pageRatings = ratings;
  if (bandFiltered && includeBandSet) {
    const autoraterBands = await autoraterBandsByRatingId(ratings.map((row) => row.id));
    pageRatings = ratings.filter((row) => {
      const band = autoraterBands.get(row.id);
      if (!band) return true;
      return includeBandSet.has(band);
    });
    if (!memoryPage && !levelSortKey) {
      total = pageRatings.length;
      pageRatings = pageRatings.slice(params.offset, params.offset + params.limit);
    }
  }

  let levelSortSeed: number | undefined;
  if (levelSortKey && !memoryPage) {
    const ordered = await orderLevelIds(
      pageRatings.map((row) => row.levelId),
      levelSortKey,
      params.order,
      params.seed,
      { ratingAverageDifficulty: true },
    );
    pageRatings = orderRowsByLevelIds(pageRatings, ordered.ids, (row) => row.levelId);
    total = pageRatings.length;
    pageRatings = pageRatings.slice(params.offset, params.offset + params.limit);
    levelSortSeed = ordered.seed;
  }

  let results = await hydrateRatingListRows(pageRatings);

  if (memoryPage) {
    if (params.flows?.length) {
      const allowed = new Set(params.flows);
      results = results.filter((row) => allowed.has(row.flow as RatingFlowId));
    }
    if (rankStateFiltered) {
      results = results.filter((row) => row.rankState === params.rankState);
    }
    if (levelSortKey) {
      const ordered = await orderLevelIds(
        results.map((row) => Number(row.levelId)).filter((id) => Number.isFinite(id) && id > 0),
        levelSortKey,
        params.order,
        params.seed,
        { ratingAverageDifficulty: true },
      );
      results = orderRowsByLevelIds(results, ordered.ids, (row) => Number(row.levelId));
      levelSortSeed = ordered.seed;
    }
    total = results.length;
    results = results.slice(params.offset, params.offset + params.limit);
  }

  if (!bandFiltered && !memoryPage && params.excludeUniversals) {
    results = results.filter((row) => {
      const level = row.level as { rerateNum?: string | null } | undefined;
      return !isUniversalRatingProposal(
        level?.rerateNum,
        row.requesterFR as string | null | undefined
      );
    });
    return pageWithSeed({
      results,
      total: results.length,
      offset: params.offset,
      limit: params.limit,
      hasMore: false,
    }, levelSortSeed);
  }

  return pageWithSeed({
    results,
    total,
    offset: params.offset,
    limit: params.limit,
    hasMore: params.offset + params.limit < total,
  }, levelSortSeed);
}

function pageWithSeed(page: RatingListPage, seed?: number): RatingListPage {
  if (seed == null) return page;
  return { ...page, seed };
}

export async function getRatingListPage(params: RatingListQuery): Promise<RatingListPage> {
  const run = () => fetchRatingListPageInternal(params);

  if (params.myRated !== 'show') {
    return run();
  }

  const storageKey = ratingListPageCacheKey(params);
  try {
    return (
      await getOrFetchCacheLayer({
        storageKey,
        ttlSec: RATING_LIST_CACHE_TTL_SEC,
        tags: [RATING_LIST_CACHE_TAG, 'levels:all'],
        fetch: run,
      })
    ).value;
  } catch (err) {
    logger.error('rating list cache layer failed; computing uncached', err);
    return run();
  }
}

export async function buildSlimListRowByRatingId(
  ratingId: number
): Promise<Record<string, unknown> | null> {
  const rating = await Rating.findByPk(ratingId, {
    include: [
      {
        model: Level,
        as: 'level',
        required: true,
        attributes: ['id', 'toRate'],
        where: { toRate: true, isDeleted: false, isHidden: false },
      },
    ],
  });
  if (!rating || rating.confirmedAt != null) {
    return null;
  }
  const rows = await hydrateRatingListRows([rating]);
  return rows[0] || null;
}

export async function buildCompleteRatingById(
  ratingId: number
): Promise<Record<string, unknown> | null> {
  const rating = await Rating.findByPk(ratingId, {
    include: [
      {
        model: Level,
        as: 'level',
        required: false,
        where: { isDeleted: false, isHidden: false },
      },
      {
        model: RatingDetail,
        as: 'details',
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id', 'username', 'nickname', 'avatarUrl'],
          },
          {
            model: RatingAccuracySample,
            as: 'accuracySample',
            required: false,
          },
        ],
      },
    ],
  });
  if (!rating) return null;

  const plain = rating.toJSON() as unknown as Record<string, unknown>;
  const levelPlain = plain.level as Record<string, unknown> | undefined;
  const mysqlLevel = rating.level;

  if (levelPlain && typeof levelPlain.id === 'number') {
    const esMap = await fetchLevelsByIdsFromElasticsearch([levelPlain.id]);
    const esLevel = esMap.get(levelPlain.id);
    if (esLevel) {
      plain.level = esLevel;
    } else {
      plain.level = pruneLevelForRatingList(levelPlain) || levelPlain;
    }
  }

  if (plain.level && (plain.level as { toRate?: boolean }).toRate === false) {
    Sentry.captureMessage('rating_queue_toRate_divergence', {
      level: 'warning',
      extra: {
        ratingId,
        levelId: (plain.level as { id?: number }).id,
        context: 'completeObject',
      },
    });
  }

  // Q difficulties are range placeholders until cleared; after a clear enters the
  // rating queue, raters should watch the first clear video rather than the chart video.
  const displayVideoLink = await resolveQClearDisplayVideoLink({
    levelId: typeof mysqlLevel?.id === 'number' ? mysqlLevel.id : null,
    diffId: mysqlLevel?.diffId ?? null,
    previousDiffId: mysqlLevel?.previousDiffId ?? null,
    averageDifficultyId:
      typeof plain.averageDifficultyId === 'number' ? plain.averageDifficultyId : null,
  });
  if (displayVideoLink) {
    plain.displayVideoLink = displayVideoLink;
  }

  attachSerializedAccuracySamples(plain);

  const linkedRequest = await LevelRequest.findOne({
    where: {linkedRatingId: ratingId, type: 'rerate'},
    attributes: ['immediateSettle', 'status', 'discordMessageUrl', 'discordThreadClosed'],
  });
  const completeLevel = plain.level as {rerateNum?: string | null} | undefined;
  const requestOwnsThread = Boolean(
    linkedRequest && (
      linkedRequest.discordMessageUrl
      || linkedRequest.immediateSettle
      || linkedRequest.status === 'discord_vote'
    ),
  );
  plain.isDiscordVote = isDiscordVoteCard({
    rerateNum: completeLevel?.rerateNum ?? null,
    requesterFR: typeof plain.requesterFR === 'string' ? plain.requesterFR : null,
    immediateSettle: linkedRequest?.immediateSettle,
    requestStatus: linkedRequest?.status,
    discordMessageUrl: linkedRequest?.discordMessageUrl
      || (typeof plain.discordMessageUrl === 'string' ? plain.discordMessageUrl : null),
    discordThreadClosed: requestOwnsThread
      ? Boolean(linkedRequest?.discordThreadClosed)
      : Boolean(plain.discordThreadClosed),
  });

  await attachRatingFlow([plain]);
  return plain;
}

/** Broadcast a rating list upsert/remove so open RatingPages can patch in place. */
export async function broadcastRatingUpsert(ratingId: number, levelId: number) {
  const listRow = await buildSlimListRowByRatingId(ratingId);
  const complete = await buildCompleteRatingById(ratingId);
  sseManager.broadcastToSources([SSE_SOURCES.admin, SSE_SOURCES.rating], {
    type: 'ratingUpdate',
    data: {
      ratingId,
      levelId,
      action: listRow ? 'upsert' : 'remove',
      listRow,
      complete,
    },
  });
}

/**
 * When the level (or its average) is still on a Q difficulty, return the earliest
 * clear's video link so rating UIs can show the clear instead of the chart video.
 */
export async function resolveQClearDisplayVideoLink(opts: {
  levelId: number | null;
  diffId: number | null;
  previousDiffId?: number | null;
  averageDifficultyId?: number | null;
}): Promise<string | null> {
  if (!opts.levelId || opts.levelId <= 0) return null;

  const diffIds = [
    opts.diffId,
    opts.previousDiffId,
    opts.averageDifficultyId,
  ].filter((id): id is number => typeof id === 'number' && Number.isFinite(id) && id > 0);

  if (diffIds.length === 0) return null;

  const difficulties = await Difficulty.findAll({
    where: { id: [...new Set(diffIds)] },
    attributes: ['id', 'name'],
  });
  const isQ = difficulties.some((d) => String(d.name || '').includes('Q'));
  if (!isQ) return null;

  const firstPass = await Pass.findOne({
    where: {
      levelId: opts.levelId,
      isDeleted: false,
      isHidden: false,
    },
    order: [
      ['vidUploadTime', 'ASC'],
      ['id', 'ASC'],
    ],
    attributes: ['id', 'videoLink'],
  });

  const link = typeof firstPass?.videoLink === 'string' ? firstPass.videoLink.trim() : '';
  return link || null;
}

export async function buildCompleteRatingByLevelId(
  levelId: number
): Promise<Record<string, unknown> | null> {
  const rating = await Rating.findOne({
    where: { levelId, confirmedAt: null },
    attributes: ['id'],
  });
  if (!rating) return null;
  return buildCompleteRatingById(rating.id);
}

export async function pruneLevelForRatingBroadcast(
  levelId: number
): Promise<Record<string, unknown> | null> {
  const esMap = await fetchLevelsByIdsFromElasticsearch([levelId]);
  const level = esMap.get(levelId);
  if (!level) {
    const mysql = await Level.findByPk(levelId);
    if (!mysql || mysql.isDeleted || mysql.isHidden) return null;
    return pruneLevelForRatingList(mysql.toJSON() as unknown as Record<string, unknown>);
  }
  return pruneLevelForRatingList(level);
}

/**
 * SSE payload for rating-page clients: pruned list level, or null when removed from queue.
 */
export async function buildLevelUpdateSseData(levelId: number): Promise<{
  levelId: number;
  level: Record<string, unknown> | null;
}> {
  const level = await pruneLevelForRatingBroadcast(levelId);
  if (!level || level.toRate === false) {
    return { levelId, level: null };
  }
  return { levelId, level };
}
