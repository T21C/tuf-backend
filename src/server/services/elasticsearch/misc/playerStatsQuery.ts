import sequelize from '@/config/db.js';
import { QueryTypes } from 'sequelize';
import { playerStatsQuery } from './playerStatsSql.js';

export {
  GENERAL_SCORE_PASS_JOINS,
  GENERAL_SCORE_PASS_WHERE,
  playerStatsQuery,
} from './playerStatsSql.js';

export interface PlayerStatsRow {
  id: number;
  rankedScore: number;
  generalScore: number;
  totalScoreV2: number;
  ppScore: number;
  wfScore: number;
  wfPPScore: number;
  score12K: number;
  averageXacc: number;
  universalPassCount: number;
  worldsFirstCount: number;
  worldsFirstPPCount: number;
  topDiffId: number;
  top12kDiffId: number;
  totalPasses: number;
  lastUpdated: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface RunPlayerStatsQueryOptions {
  playerIds: number[];
  excludedLevelIds?: number[] | null;
  excludedPassIds?: number[] | null;
}

/**
 * Execute {@link playerStatsQuery} for the given player IDs.
 *
 * Returns one row per player that currently has at least one matching live
 * pass (including reclears for general score). Players with zero passes get
 * no row — treat as zero stats.
 */
export async function runPlayerStatsQuery(
  options: RunPlayerStatsQueryOptions,
): Promise<PlayerStatsRow[]> {
  const playerIds = [...new Set(options.playerIds)].filter((id) => Number.isFinite(id));
  if (playerIds.length === 0) return [];

  const excludedLevelIds =
    options.excludedLevelIds && options.excludedLevelIds.length > 0
      ? options.excludedLevelIds
      : null;
  const excludedPassIds =
    options.excludedPassIds && options.excludedPassIds.length > 0
      ? options.excludedPassIds
      : null;

  const rows = (await sequelize.query(playerStatsQuery, {
    replacements: {
      playerIds,
      excludedLevelIds,
      excludedPassIds,
    },
    type: QueryTypes.SELECT,
  })) as PlayerStatsRow[];

  return rows;
}
