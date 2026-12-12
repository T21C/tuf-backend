import {Router, Request, Response} from 'express';
import {Auth} from '@/server/middleware/auth.js';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import { standardErrorResponses401500, standardErrorResponses500 } from '@/server/schemas/v2/admin/index.js';
import LevelSubmission from '@/models/submissions/LevelSubmission.js';
import {PassSubmission} from '@/models/submissions/PassSubmission.js';
import RatingDetail from '@/models/levels/RatingDetail.js';
import CurationRatingDetail from '@/models/curations/CurationRatingDetail.js';
import User from '@/models/auth/User.js';
import RatingAccuracyStats from '@/models/levels/RatingAccuracyStats.js';
import { Op } from 'sequelize';
import { logger } from '@/server/services/core/LoggerService.js';
import { CURATION_ROLE_FLAGS, RATING_MANAGER_ROLE_FLAGS } from '@/misc/utils/auth/permissionUtils.js';
import { Cache } from '@/server/middleware/cache.js';
import { PaginationQuery } from '@/server/interfaces/models/index.js';
import { RATING_ACCURACY_PROVISIONAL_N } from '@/misc/utils/data/ratingAccuracy.js';
import { sliceActivityPage } from '@/server/services/statistics/activityLeaderboard.js';
import {
  listActivityLeaderboard,
  type ActivityLeaderboardResult,
  type ActivityLeaderboardRow,
  type ActivityLeaderboardSource,
} from '@/server/services/statistics/activityLeaderboardService.js';
const router: Router = Router();

/** Automated rating account — excluded from top-rater stats/leaderboard. */
const EXCLUDED_TOP_RATER_USERNAMES = ['autorater'];

type TopRaterSort = 'accuracy' | 'count';

type TopRaterAccuracyFields = {
  pguRawMean: number | null;
  pguN: number;
  pguShrunkMean: number | null;
  specialRawMean: number | null;
  specialN: number;
};

const EMPTY_TOP_RATER_ACCURACY: TopRaterAccuracyFields = {
  pguRawMean: null,
  pguN: 0,
  pguShrunkMean: null,
  specialRawMean: null,
  specialN: 0,
};

function parseTopRaterSort(raw: unknown): TopRaterSort {
  return raw === 'accuracy' ? 'accuracy' : 'count';
}

function compareTopRaters(
  a: {ratingCount?: number} & TopRaterAccuracyFields,
  b: {ratingCount?: number} & TopRaterAccuracyFields,
  sort: TopRaterSort,
): number {
  const aActive = (a.ratingCount ?? 0) > 0;
  const bActive = (b.ratingCount ?? 0) > 0;
  if (aActive !== bActive) return aActive ? -1 : 1;

  if (sort === 'accuracy') {
    const aProv = (a.pguN ?? 0) < RATING_ACCURACY_PROVISIONAL_N;
    const bProv = (b.pguN ?? 0) < RATING_ACCURACY_PROVISIONAL_N;
    if (aProv !== bProv) return aProv ? 1 : -1;
    const shrunkA = Number(a.pguShrunkMean ?? 0.5);
    const shrunkB = Number(b.pguShrunkMean ?? 0.5);
    if (shrunkB !== shrunkA) return shrunkB - shrunkA;
    const nDiff = Number(b.pguN ?? 0) - Number(a.pguN ?? 0);
    if (nDiff !== 0) return nDiff;
  }

  return (b.ratingCount ?? 0) - (a.ratingCount ?? 0);
}

const ACTIVITY_QUERY = {
  startDate: { schema: { type: 'string' } },
  endDate: { schema: { type: 'string' } },
  date: { schema: { type: 'string' } },
  page: { schema: { type: 'string' } },
  offset: { schema: { type: 'string' } },
  limit: { schema: { type: 'string' } },
};

const ACTIVITY_CACHE_QUERY = ['startDate', 'endDate', 'date', 'page', 'offset', 'limit', 'sort'];

function activityBoardResponse(
  board: ActivityLeaderboardResult,
  page: number,
  offset: number,
  limit: number,
  rows: Array<ActivityLeaderboardRow & Partial<TopRaterAccuracyFields>>,
) {
  const pageInfo = sliceActivityPage(rows, page, offset, limit);
  return {
    startDate: board.startDate.toISOString(),
    endDate: board.endDate ? board.endDate.toISOString() : null,
    totalUsers: pageInfo.totalUsers,
    totalRatings: board.totalVotes,
    averageRatingsPerDay: board.averagePerDay,
    page,
    currentPage: page,
    totalPages: pageInfo.totalPages,
    hasNextPage: pageInfo.hasNextPage,
    hasPrevPage: pageInfo.hasPrevPage,
    offset,
    limit,
    ratingsPerUser: pageInfo.rows,
  };
}

async function loadManagerAccuracy(): Promise<Map<string, TopRaterAccuracyFields>> {
  const accuracyRows = await RatingAccuracyStats.findAll({
    where: {isCommunityRating: false},
  });
  const accuracyByUser = new Map<string, TopRaterAccuracyFields>();
  for (const row of accuracyRows) {
    accuracyByUser.set(row.userId, {
      pguRawMean: row.pguRawMean,
      pguN: row.pguN,
      pguShrunkMean: row.pguShrunkMean,
      specialRawMean: row.specialRawMean,
      specialN: row.specialN,
    });
  }
  return accuracyByUser;
}

router.get(
  '/',
  ApiDoc({
    operationId: 'getAdminStatistics',
    summary: 'Admin statistics',
    description: 'Pending level/pass submission counts. Rater or submission reviewer. Cached.',
    tags: ['Admin', 'Statistics'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Pending counts' }, ...standardErrorResponses401500 },
  }),
  //Cache({ ttl: 300, varyByUser: true, prefix: 'admin:statistics' }),
  Auth.raterOrSubmissionReviewer(),
  async (req: Request, res: Response) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({error: 'User not authenticated'});
    }

    // Get pending level submissions count
    const pendingLevelSubmissions = await LevelSubmission.count({
      where: {
        status: 'pending',
      },
    });

    // Get pending pass submissions count
    const pendingPassSubmissions = await PassSubmission.count({
      where: {
        status: 'pending',
      },
    });

    // Calculate total pending submissions
    const totalPendingSubmissions =
      pendingLevelSubmissions + pendingPassSubmissions;
    return res.json({
      pendingLevelSubmissions,
      pendingPassSubmissions,
      totalPendingSubmissions,
    });
  } catch (error) {
    logger.error('Error fetching statistics:', error);
    return res.status(500).json({error: 'Failed to fetch statistics'});
  }
  }
);

const RATING_ACTIVITY_SOURCE: ActivityLeaderboardSource = {
  detailModel: RatingDetail,
  rosterFlags: RATING_MANAGER_ROLE_FLAGS,
  excludedUsernames: EXCLUDED_TOP_RATER_USERNAMES,
};

const CURATION_ACTIVITY_SOURCE: ActivityLeaderboardSource = {
  detailModel: CurationRatingDetail,
  rosterFlags: CURATION_ROLE_FLAGS,
  excludedUsernames: [],
};

router.get(
  '/ratings-per-user',
  // Public read: the rating page pulls this for rater activity ornaments and
  // the Top raters popup, both of which render for anonymous visitors.
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getAdminStatisticsRatingsPerUser',
    summary: 'Ratings per user',
    description: 'Ratings per rater in date range. Query: startDate, endDate, date, page, offset, limit, sort. Cached.',
    tags: ['Admin', 'Statistics'],
    query: { ...ACTIVITY_QUERY, sort: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Ratings per user' }, ...standardErrorResponses500 },
  }),
  Cache({ ttl: 300, varyByQuery: ACTIVITY_CACHE_QUERY, prefix: 'admin:statistics:ratings-per-user' }),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = req.query as unknown as PaginationQuery;
      const sort = parseTopRaterSort(req.query.sort);
      const board = await listActivityLeaderboard(req.query, RATING_ACTIVITY_SOURCE);
      const accuracyByUser = await loadManagerAccuracy();
      const ranked = board.rows
        .map((row) => ({
          ...row,
          ...(accuracyByUser.get(row.userId) || EMPTY_TOP_RATER_ACCURACY),
        }))
        .sort((a, b) => compareTopRaters(a, b, sort));

      return res.json(activityBoardResponse(board, page, offset, limit, ranked));
    } catch (error) {
      logger.error('Error fetching ratings per user:', error);
      return res.status(500).json({error: 'Failed to fetch ratings per user'});
    }
  },
);

router.get(
  '/curation-ratings-per-user',
  // Public read: the curation rating page uses the same count board and ornaments.
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getAdminStatisticsCurationRatingsPerUser',
    summary: 'Curation ratings per user',
    description:
      'Curation votes per curator in a date range. Same envelope as ratings-per-user. Order is always by count; sort is ignored. Cached.',
    tags: ['Admin', 'Statistics'],
    query: ACTIVITY_QUERY,
    responses: { 200: { description: 'Curation ratings per user' }, ...standardErrorResponses500 },
  }),
  Cache({
    ttl: 300,
    varyByQuery: ['startDate', 'endDate', 'date', 'page', 'offset', 'limit'],
    prefix: 'admin:statistics:curation-ratings-per-user',
  }),
  async (req: Request, res: Response) => {
    try {
      const { page, limit, offset } = req.query as unknown as PaginationQuery;
      const board = await listActivityLeaderboard(req.query, CURATION_ACTIVITY_SOURCE);
      return res.json(activityBoardResponse(board, page, offset, limit, board.rows));
    } catch (error) {
      logger.error('Error fetching curation ratings per user:', error);
      return res.status(500).json({error: 'Failed to fetch curation ratings per user'});
    }
  },
);

router.get(
  '/rating-accuracy',
  // Public read: confirmed rating popups (rating page + level page) paint career
  // accuracy for anonymous visitors, matching ratings-per-user.
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getAdminStatisticsRatingAccuracy',
    summary: 'Rater accuracy career stats',
    description:
      'Career PGU/special rating-accuracy stats per user (managers and community separate). Cached.',
    tags: ['Admin', 'Statistics'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Accuracy stats'}, ...standardErrorResponses500},
  }),
  Cache({
    ttl: 300,
    prefix: 'admin:statistics:rating-accuracy',
    tags: ['admin:rating-accuracy'],
  }),
  async (_req: Request, res: Response) => {
    try {
      const excludedUserIds = new Set<string>();
      const botId = process.env.AUTORATER_UUID;
      if (botId) excludedUserIds.add(botId);
      const autoraterUsers = await User.findAll({
        attributes: ['id'],
        where: {username: {[Op.in]: EXCLUDED_TOP_RATER_USERNAMES}},
      });
      for (const row of autoraterUsers) {
        excludedUserIds.add(row.id);
      }

      const where =
        excludedUserIds.size > 0 ? {userId: {[Op.notIn]: [...excludedUserIds]}} : {};
      const rows = await RatingAccuracyStats.findAll({where});
      return res.json({
        stats: rows.map((row) => ({
          userId: row.userId,
          isCommunityRating: row.isCommunityRating,
          pguRawMean: row.pguRawMean,
          pguN: row.pguN,
          pguShrunkMean: row.pguShrunkMean,
          specialRawMean: row.specialRawMean,
          specialN: row.specialN,
        })),
      });
    } catch (error) {
      logger.error('Error fetching rating accuracy stats:', error);
      return res.status(500).json({error: 'Failed to fetch rating accuracy stats'});
    }
  },
);

export default router;
