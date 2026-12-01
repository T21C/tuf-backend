import {Model, ModelStatic, Op} from 'sequelize';
import User from '@/models/auth/User.js';
import {wherehasAnyFlag} from '@/misc/utils/auth/permissionUtils.js';
import {validateAndClampDate} from '@/misc/utils/server/dateUtils.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {compareActivityByCount, inclusiveActivityDays} from './activityLeaderboard.js';

export type ActivityLeaderboardQuery = {
  startDate?: unknown;
  endDate?: unknown;
  date?: unknown;
};

export type ActivityLeaderboardSource = {
  detailModel: ModelStatic<Model>;
  rosterFlags: readonly bigint[];
  excludedUsernames: readonly string[];
};

export type ActivityLeaderboardRow = {
  userId: string;
  username: string;
  avatarUrl: string;
  nickname: string;
  ratingCount: number;
  averagePerDay: number;
};

export type ActivityLeaderboardResult = {
  startDate: Date;
  endDate: Date | null;
  totalVotes: number;
  averagePerDay: number;
  rows: ActivityLeaderboardRow[];
};

type ActiveDetailRow = Model & {
  userId: string;
  user?: {
    username?: string | null;
    avatarUrl?: string | null;
    nickname?: string | null;
  };
  dataValues: {ratingCount?: string | number};
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Count vote rows per user in a date window, then append the role roster at zero.
 * `ratingCount` is the vote count for whichever detail model the caller passed.
 */
export async function listActivityLeaderboard(
  query: ActivityLeaderboardQuery,
  source: ActivityLeaderboardSource,
  now = new Date(),
): Promise<ActivityLeaderboardResult> {
  const {start, end} = resolveActivityWindow(query, now);
  const days = inclusiveActivityDays(start, end, now);
  const dateFilter = buildDateFilter(start, end);
  const userWhere = usernameFilter(source.excludedUsernames);
  const sql = source.detailModel.sequelize;
  if (!sql) {
    throw new Error(`Activity leaderboard model ${source.detailModel.name} has no sequelize instance`);
  }

  const modelName = source.detailModel.name;
  const countExpr = sql.fn('COUNT', sql.col(`${modelName}.id`));
  const userInclude = {
    model: User,
    as: 'user',
    attributes: ['username', 'avatarUrl', 'nickname'] as string[],
    required: true,
    ...(userWhere ? {where: userWhere} : {}),
  };

  const activeRows = (await source.detailModel.findAll({
    attributes: ['userId', [countExpr, 'ratingCount']],
    where: dateFilter,
    include: [userInclude],
    group: [`${modelName}.userId`, 'user.id', 'user.username'],
    order: [[countExpr, 'DESC']],
    raw: false,
  })) as ActiveDetailRow[];

  const activeIds = activeRows.map((row) => row.userId);
  const inactiveRows = source.rosterFlags.length === 0
    ? []
    : await User.findAll({
        where: {
          [Op.and]: [
            {
              ...(activeIds.length > 0 ? {id: {[Op.notIn]: activeIds}} : {}),
              ...(userWhere ?? {}),
            },
            wherehasAnyFlag([...source.rosterFlags]),
          ],
        },
        attributes: ['id', 'username', 'avatarUrl', 'nickname'],
        order: [['username', 'ASC']],
      });

  const totalVotes = await source.detailModel.count({
    where: dateFilter,
    include: [
      {
        model: User,
        as: 'user',
        attributes: [],
        required: true,
        ...(userWhere ? {where: userWhere} : {}),
      },
    ],
  });

  const averagePerDay = days > 0 ? totalVotes / days : 0;
  const perDay = (count: number) => (days > 0 ? count / days : 0);

  const active = activeRows.map((row) => {
    const ratingCount = parseInt(String(row.dataValues.ratingCount), 10);
    return {
      userId: row.userId,
      username: row.user?.username || 'Unknown',
      avatarUrl: row.user?.avatarUrl || '',
      nickname: row.user?.nickname || '',
      ratingCount,
      averagePerDay: perDay(ratingCount),
    };
  });

  const inactive = inactiveRows.map((user) => ({
    userId: user.id,
    username: user.username,
    avatarUrl: user.avatarUrl || '',
    nickname: user.nickname || '',
    ratingCount: 0,
    averagePerDay: 0,
  }));

  return {
    startDate: start,
    endDate: end,
    totalVotes,
    averagePerDay,
    rows: [...active, ...inactive].sort(compareActivityByCount),
  };
}

function resolveActivityWindow(
  query: ActivityLeaderboardQuery,
  now: Date,
): {start: Date; end: Date | null} {
  const startDateParam = (query.startDate || query.date) as string | undefined;
  const defaultStart = new Date(now.getTime() - WEEK_MS);
  let start = startDateParam
    ? validateAndClampDate(startDateParam, defaultStart)
    : new Date(defaultStart);
  start.setHours(0, 0, 0, 0);

  let end: Date | null = null;
  if (query.endDate) {
    end = validateAndClampDate(query.endDate as string, new Date(now));
    end.setHours(23, 59, 59, 999);
  }

  if (end && start > end) {
    logger.debug(
      `Start date ${start.toISOString()} is after end date ${end.toISOString()}, swapping dates`,
    );
    const swappedStart = end;
    end = start;
    start = swappedStart;
    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
  }

  return {start, end};
}

function buildDateFilter(start: Date, end: Date | null) {
  const createdAt: Record<symbol, Date> = {[Op.gte]: start};
  if (end) createdAt[Op.lte] = end;
  return {createdAt};
}

function usernameFilter(excludedUsernames: readonly string[]) {
  if (excludedUsernames.length === 0) return undefined;
  return {username: {[Op.notIn]: [...excludedUsernames]}};
}
