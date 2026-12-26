import {Op, literal, type WhereOptions} from 'sequelize';
import CurationRating from '@/models/curations/CurationRating.js';
import CurationRatingDetail from '@/models/curations/CurationRatingDetail.js';
import Level from '@/models/levels/Level.js';
import LevelRequest from '@/models/levels/LevelRequest.js';
import User from '@/models/auth/User.js';
import Difficulty from '@/models/levels/Difficulty.js';
import Team from '@/models/credits/Team.js';
import {TeamAlias} from '@/models/credits/TeamAlias.js';
import Creator from '@/models/credits/Creator.js';
import {CreatorAlias} from '@/models/credits/CreatorAlias.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import LevelAlias from '@/models/levels/LevelAlias.js';
import Curation from '@/models/curations/Curation.js';
import CurationType from '@/models/curations/CurationType.js';
import Song from '@/models/songs/Song.js';
import SongAlias from '@/models/songs/SongAlias.js';
import SongCredit from '@/models/songs/SongCredit.js';
import Artist from '@/models/artists/Artist.js';
import ArtistAlias from '@/models/artists/ArtistAlias.js';
import {
  orderLevelIds,
  searchCurationQueueLevelIds,
} from '@/server/services/elasticsearch/search/levels/levelSearch.js';
import {isLevelQueueSort, orderRowsByLevelIds} from '@/misc/utils/data/ratingQueueSort.js';
import {
  ratingQueueLevelFiltersActive,
  type RatingQueueLevelFilters,
} from '@/misc/utils/data/ratingQueueLevelFilters.js';
import {parseFacetQueryString} from '@/misc/utils/search/facetQuery.js';
import {fetchLevelsByIdsFromElasticsearch} from '@/server/services/elasticsearch/search/levels/fetchLevelsByIdsFromElasticsearch.js';
import {pruneLevelForRatingList} from '@/server/services/elasticsearch/search/levels/ratingReferencedLevelSerialize.js';
import {normalizeMiscTypeIds} from '@/misc/utils/data/curationRatingPicks.js';
import {
  averageCurationRatingPicks,
  type CurationAverageTypeRef,
} from '@/misc/utils/data/curationRatingAverage.js';
import {
  TERMINAL_LEVEL_REQUEST_STATUSES,
  curationRequestTypeChanges,
} from '@/misc/utils/data/levelRequestValidation.js';
import {
  curationDiscordVoteWhereSql,
  isCurationDiscordVoteCard,
  resolveCurationListFlows,
  type CurationFlowId,
} from '@/misc/utils/data/curationFlow.js';
import {
  type CurationRatingListQuery,
} from '@/misc/utils/data/curationRatingListQuery.js';

export {
  CURATION_RATING_LIST_PAGE_SIZE,
  parseCurationRatingListQuery,
} from '@/misc/utils/data/curationRatingListQuery.js';
export type {
  CurationRatingListOrder,
  CurationRatingListQuery,
  CurationRatingListSort,
  CurationVoteFilter,
  ShowHideOnly,
} from '@/misc/utils/data/curationRatingListQuery.js';

const DETAIL_COUNT_SQL = `(
  SELECT COUNT(*) FROM curation_rating_details AS crd
  WHERE crd.curationRatingId = CurationRating.id
)`;

const completeLevelIncludes = [
  {
    model: LevelAlias,
    as: 'aliases',
    attributes: ['field', 'alias'],
    required: false,
  },
  {
    model: Song,
    as: 'songObject',
    attributes: ['id', 'name'],
    required: false,
    include: [
      {
        model: SongAlias,
        as: 'aliases',
        attributes: ['alias'],
        required: false,
      },
      {
        model: SongCredit,
        as: 'credits',
        attributes: ['role'],
        required: false,
        include: [
          {
            model: Artist,
            as: 'artist',
            attributes: ['id', 'name'],
            required: false,
            include: [
              {
                model: ArtistAlias,
                as: 'aliases',
                attributes: ['alias'],
                required: false,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    model: Team,
    as: 'teamObject',
    attributes: ['name'],
    required: false,
    include: [
      {
        model: TeamAlias,
        as: 'teamAliases',
        attributes: ['name'],
        required: false,
      },
    ],
  },
  {
    model: LevelCredit,
    as: 'levelCredits',
    required: false,
    attributes: ['id', 'role', 'sortOrder'],
    include: [
      {
        model: Creator,
        as: 'creator',
        attributes: ['name', 'id'],
        include: [
          {
            model: CreatorAlias,
            as: 'creatorAliases',
            attributes: ['name'],
            required: false,
          },
        ],
      },
    ],
  },
  {model: Difficulty, as: 'difficulty', required: false},
  {
    model: Curation,
    as: 'curations',
    required: false,
    include: [
      {
        model: CurationType,
        as: 'types',
        attributes: ['id', 'name', 'icon'],
        through: {attributes: []},
        required: false,
      },
    ],
  },
];

function currentCurationTypeIdsFromLevel(level: Record<string, unknown> | null | undefined): number[] {
  const curationRows = level?.curations;
  const curations = Array.isArray(curationRows) ? curationRows : [];
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const row of curations) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const fromTypes = Array.isArray(rec.types) ? rec.types : [];
    const fromTypeIds = Array.isArray(rec.typeIds) ? rec.typeIds : [];
    const candidates = fromTypes.length
      ? fromTypes.map((entry) =>
          entry && typeof entry === 'object' ? (entry as {id?: unknown}).id : entry,
        )
      : fromTypeIds;
    for (const raw of candidates) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

async function loadOpenCurationRequestsByLevelId(
  levelIds: number[],
): Promise<Map<number, LevelRequest[]>> {
  const byLevel = new Map<number, LevelRequest[]>();
  if (levelIds.length === 0) return byLevel;
  const rows = await LevelRequest.findAll({
    where: {
      levelId: {[Op.in]: levelIds},
      type: {[Op.in]: ['curation', 'curation_rerate']},
      status: {[Op.notIn]: TERMINAL_LEVEL_REQUEST_STATUSES},
    },
    attributes: ['id', 'type', 'levelId', 'payload'],
    order: [['id', 'ASC']],
  });
  for (const row of rows) {
    if (row.levelId == null) continue;
    const list = byLevel.get(row.levelId) || [];
    list.push(row);
    byLevel.set(row.levelId, list);
  }
  return byLevel;
}

function slimCurationRequests(
  requests: LevelRequest[],
  currentTypeIds: number[],
): Record<string, unknown>[] {
  return requests.map((request) => {
    const changes = curationRequestTypeChanges(request.type, request.payload, currentTypeIds);
    return {
      id: request.id,
      type: request.type,
      ...changes,
    };
  });
}

async function attachCurationRequestsToRows(
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const levelIds = [
    ...new Set(
      rows
        .map((row) => Number(row.levelId))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  const requestsByLevel = await loadOpenCurationRequestsByLevelId(levelIds);
  return rows.map((row) => {
    const levelId = Number(row.levelId);
    const level =
      row.level && typeof row.level === 'object'
        ? (row.level as Record<string, unknown>)
        : {};
    return {
      ...row,
      curationRequests: slimCurationRequests(
        requestsByLevel.get(levelId) || [],
        currentCurationTypeIdsFromLevel(level),
      ),
    };
  });
}

function serializeDetail(detail: CurationRatingDetail, complete: boolean) {
  const miscTypeIds = normalizeMiscTypeIds(detail.miscTypeIds);
  const base: Record<string, unknown> = {
    id: detail.id,
    userId: detail.userId,
    chartTypeId: detail.chartTypeId,
    chartTypeHighId: detail.chartTypeHighId ?? null,
    vfxTypeId: detail.vfxTypeId,
    vfxTypeHighId: detail.vfxTypeHighId ?? null,
    miscTypeIds,
  };
  if (complete) {
    base.comment = detail.comment ?? '';
    base.createdAt = detail.createdAt;
    base.updatedAt = detail.updatedAt;
    if (detail.user) {
      base.user = {
        id: detail.user.id,
        username: detail.user.username,
        nickname: detail.user.nickname,
        avatarUrl: detail.user.avatarUrl,
      };
    }
  } else {
    base.username = detail.user?.username ?? null;
  }
  return base;
}

function toCurationRatingRow(
  rating: CurationRating,
  level: Record<string, unknown>,
  details: CurationRatingDetail[],
  complete: boolean,
  types: readonly CurationAverageTypeRef[],
): Record<string, unknown> {
  const isDiscordVote = isCurationDiscordVoteCard({
    curationRerateNum: typeof level.curationRerateNum === 'string' ? level.curationRerateNum : null,
    discordMessageUrl: rating.discordMessageUrl,
    discordThreadClosed: rating.discordThreadClosed,
  });
  const averages = averageCurationRatingPicks(details, types);
  return {
    id: rating.id,
    levelId: rating.levelId,
    confirmedAt: rating.confirmedAt,
    settledByUserId: rating.settledByUserId,
    discordMessageUrl: rating.discordMessageUrl,
    discordPostError: rating.discordPostError,
    discordThreadClosed: rating.discordThreadClosed,
    isDiscordVote,
    averageChartTypeId: averages.chartTypeId,
    averageVfxTypeId: averages.vfxTypeId,
    createdAt: rating.createdAt,
    updatedAt: rating.updatedAt,
    level,
    details: details.map((detail) => serializeDetail(detail, complete)),
  };
}

function serializeRow(
  rating: CurationRating,
  complete: boolean,
  types: readonly CurationAverageTypeRef[],
): Record<string, unknown> | null {
  const levelRaw = rating.level
    ? (rating.level.toJSON() as unknown as Record<string, unknown>)
    : null;
  const level = pruneLevelForRatingList(levelRaw);
  if (!level) return null;
  return toCurationRatingRow(rating, level, rating.details || [], complete, types);
}

async function loadCurationTypeRefs(): Promise<CurationAverageTypeRef[]> {
  const rows = await CurationType.findAll({attributes: ['id', 'name']});
  return rows.map((row) => ({id: row.id, name: row.name}));
}

function queueEsFilters(filters: RatingQueueLevelFilters, flow: CurationFlowId | null) {
  return {
    flow,
    clearedFilter: filters.clearedFilter,
    availableDlFilter: filters.availableDlFilter,
    specialDifficulties: filters.specialDifficulties,
    pguRange: filters.pguFrom && filters.pguTo
      ? {from: filters.pguFrom, to: filters.pguTo}
      : undefined,
    facetQueryV1: parseFacetQueryString(filters.facetQuery),
  };
}

async function resolveSearchLevelIds(
  params: CurationRatingListQuery,
): Promise<number[] | 'empty' | null> {
  if (!params.query && !ratingQueueLevelFiltersActive(params)) return null;
  const matched = await searchCurationQueueLevelIds(
    params.query,
    queueEsFilters(params, params.flow),
  );
  if (matched.length === 0) return 'empty';
  return matched;
}

function detailInclude(complete: boolean) {
  return {
    model: CurationRatingDetail,
    as: 'details',
    required: false,
    include: [
      {
        model: User,
        as: 'user',
        attributes: complete
          ? ['id', 'username', 'nickname', 'avatarUrl']
          : ['id', 'username'],
        required: false,
      },
    ],
  };
}

async function hydrateCurationRatingListRows(
  ratings: CurationRating[],
): Promise<Record<string, unknown>[]> {
  if (ratings.length === 0) return [];

  const levelIds = [...new Set(ratings.map((row) => row.levelId).filter((id) => id > 0))];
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
        toCuration: true,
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
        'toCuration',
        'curationFlow',
        'curationRerateNum',
        'curationRerateReason',
      ],
      include: [
        {
          association: 'levelCredits',
          required: false,
          attributes: ['role', 'sortOrder', 'id'],
          include: [{association: 'creator', attributes: ['id', 'name'], required: false}],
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
        {
          association: 'curations',
          required: false,
          include: [
            {
              association: 'types',
              attributes: ['id'],
              through: {attributes: []},
              required: false,
            },
          ],
        },
      ],
    });
    for (const level of mysqlLevels) {
      const pruned = pruneLevelForRatingList(
        level.toJSON() as unknown as Record<string, unknown>,
      );
      if (pruned && typeof pruned.id === 'number') {
        levelsById.set(pruned.id, pruned);
      }
    }
  }

  const ratingIds = ratings.map((row) => row.id);
  const [details, types] = await Promise.all([
    CurationRatingDetail.findAll({
      where: {curationRatingId: ratingIds},
      attributes: [
        'id',
        'curationRatingId',
        'userId',
        'chartTypeId',
        'chartTypeHighId',
        'vfxTypeId',
        'vfxTypeHighId',
        'miscTypeIds',
      ],
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'username'],
          required: false,
        },
      ],
    }),
    loadCurationTypeRefs(),
  ]);
  const detailsByRatingId = new Map<number, CurationRatingDetail[]>();
  for (const detail of details) {
    const list = detailsByRatingId.get(detail.curationRatingId) || [];
    list.push(detail);
    detailsByRatingId.set(detail.curationRatingId, list);
  }

  const rows: Record<string, unknown>[] = [];
  for (const rating of ratings) {
    const level = levelsById.get(rating.levelId);
    if (!level) continue;
    rows.push(
      toCurationRatingRow(
        rating,
        level,
        detailsByRatingId.get(rating.id) || [],
        false,
        types,
      ),
    );
  }
  return attachCurationRequestsToRows(rows);
}

export async function getCurationRatingListPage(params: CurationRatingListQuery) {
  const flowFilter = resolveCurationListFlows(params.flow, params.flows);
  if (flowFilter.kind === 'none') {
    return {results: [], total: 0, offset: params.offset, limit: params.limit, hasMore: false};
  }

  const searchIds = await resolveSearchLevelIds(params);
  if (searchIds === 'empty') {
    return {results: [], total: 0, offset: params.offset, limit: params.limit, hasMore: false};
  }

  const ratingWhere: Record<string, unknown> = {confirmedAt: null};
  if (searchIds) {
    ratingWhere.levelId = {[Op.in]: searchIds};
  }

  if (params.userId && params.myRated !== 'show') {
    const ratedIdsSql = `(SELECT curationRatingId FROM curation_rating_details WHERE userId = ${CurationRating.sequelize!.escape(params.userId)})`;
    ratingWhere.id = {
      [params.myRated === 'only' ? Op.in : Op.notIn]: literal(ratedIdsSql),
    };
  }

  const levelWhere: Record<string, unknown> = {
    toCuration: true,
    isDeleted: false,
    isHidden: false,
    ...(flowFilter.kind === 'one' ? {curationFlow: flowFilter.flow} : {}),
    ...(flowFilter.kind === 'some' ? {curationFlow: {[Op.in]: flowFilter.flows}} : {}),
  };

  const whereAnd: object[] = [];
  if (params.vote !== 'include') {
    whereAnd.push(literal(curationDiscordVoteWhereSql(params.vote)));
  }

  const where: WhereOptions = whereAnd.length
    ? {...ratingWhere, [Op.and]: whereAnd}
    : ratingWhere;

  const levelInclude = {
    model: Level,
    as: 'level',
    required: true,
    attributes: ['id', 'toCuration', 'curationFlow', 'curationRerateNum'],
    where: levelWhere,
  };

  const order =
    params.sort === 'ratings'
      ? [[literal(DETAIL_COUNT_SQL), params.order]]
      : params.sort === 'id'
        ? [['levelId', params.order]]
        : params.sort === 'createdAt'
          ? [['createdAt', params.order]]
          : [['updatedAt', params.order]];

  if (isLevelQueueSort(params.sort)) {
    const allRows = await CurationRating.findAll({
      where,
      include: [levelInclude],
      order: [['id', 'ASC']],
      subQuery: false,
    });
    const ordered = await orderLevelIds(
      allRows.map((row) => row.levelId),
      params.sort,
      params.order,
      params.seed,
    );
    const sorted = orderRowsByLevelIds(allRows, ordered.ids, (row) => row.levelId);
    const pageRows = sorted.slice(params.offset, params.offset + params.limit);
    const results = (await hydrateCurationRatingListRows(pageRows)).filter((row) => {
      if (params.vote === 'include') return true;
      const isVote = row.isDiscordVote === true;
      return params.vote === 'only' ? isVote : !isVote;
    });
    return {
      results,
      total: sorted.length,
      offset: params.offset,
      limit: params.limit,
      hasMore: params.offset + params.limit < sorted.length,
      ...(ordered.seed != null ? {seed: ordered.seed} : {}),
    };
  }

  const total = await CurationRating.count({
    where,
    include: [
      {
        ...levelInclude,
        attributes: [],
      },
    ],
    distinct: true,
    col: 'id',
  });

  if (total === 0) {
    return {results: [], total: 0, offset: params.offset, limit: params.limit, hasMore: false};
  }

  const rows = await CurationRating.findAll({
    where,
    include: [levelInclude],
    offset: params.offset,
    limit: params.limit,
    order: order as any,
    subQuery: false,
  });

  const results = (await hydrateCurationRatingListRows(rows)).filter((row) => {
    if (params.vote === 'include') return true;
    const isVote = row.isDiscordVote === true;
    return params.vote === 'only' ? isVote : !isVote;
  });

  return {
    results,
    total,
    offset: params.offset,
    limit: params.limit,
    hasMore: params.offset + rows.length < total,
  };
}

async function loadCompleteCurationRating(where: Record<string, unknown>) {
  const rating = await CurationRating.findOne({
    where,
    include: [
      {
        model: Level,
        as: 'level',
        required: true,
        where: {isDeleted: false, isHidden: false},
        include: completeLevelIncludes,
      },
      detailInclude(true),
    ],
  });
  if (!rating) return null;
  if (rating.confirmedAt != null || rating.level?.toCuration === false) return null;
  const types = await loadCurationTypeRefs();
  const serialized = serializeRow(rating, true, types);
  if (!serialized) return null;
  const [withRequests] = await attachCurationRequestsToRows([serialized]);
  return withRequests || null;
}

export async function buildCompleteCurationRatingById(id: number) {
  return loadCompleteCurationRating({id, confirmedAt: null});
}

export async function buildCompleteCurationRatingByLevelId(levelId: number) {
  return loadCompleteCurationRating({levelId, confirmedAt: null});
}

/** Latest confirmed curation rating for the level page, with voter picks. */
export async function buildSettledCurationRatingByLevelId(levelId: number) {
  const rating = await CurationRating.findOne({
    where: {
      levelId,
      confirmedAt: {[Op.ne]: null},
    },
    include: [detailInclude(true)],
    order: [['confirmedAt', 'DESC']],
  });
  if (!rating) return null;
  const types = await loadCurationTypeRefs();
  const details = rating.details || [];
  const averages = averageCurationRatingPicks(details, types);
  return {
    id: rating.id,
    levelId: rating.levelId,
    confirmedAt: rating.confirmedAt,
    averageChartTypeId: averages.chartTypeId,
    averageVfxTypeId: averages.vfxTypeId,
    details: details.map((detail) => serializeDetail(detail, true)),
  };
}
