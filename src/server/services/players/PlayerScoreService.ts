import sequelize from '@/config/db.js';
import {QueryTypes} from 'sequelize';
import {cdnSqlPrefixReplacements} from '@/misc/utils/Utility.js';
import {
  historicalPlayerStatsAtCutoffSql,
  playerStatsQuery,
} from '@/server/services/players/playerScoreSql.js';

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

export interface ComputePlayerScoresOptions {
  playerIds: number[];
  cutoff?: Date | null;
  excludedLevelIds?: number[] | null;
  excludedPassIds?: number[] | null;
}

export interface HistoricalPlayerRankRow {
  playerId: number;
  rankedScore: number;
  generalScore: number;
  rankedScoreRank: number;
  generalScoreRank: number;
}

function uniqueFiniteIds(ids: Iterable<number>): number[] {
  return [...new Set([...ids])].filter((id) => Number.isFinite(id) && id > 0);
}

function bindScoreParams(options: {
  playerIds?: number[] | null;
  cutoff?: Date | null;
  excludedLevelIds?: number[] | null;
  excludedPassIds?: number[] | null;
}): Record<string, unknown> {
  return {
    cutoff: options.cutoff ?? null,
    excludedLevelIds:
      options.excludedLevelIds && options.excludedLevelIds.length > 0
        ? options.excludedLevelIds
        : null,
    excludedPassIds:
      options.excludedPassIds && options.excludedPassIds.length > 0
        ? options.excludedPassIds
        : null,
    ...cdnSqlPrefixReplacements(),
    ...(options.playerIds ? {playerIds: options.playerIds} : {}),
  };
}

/**
 * Only producer of `rankedScore` / `generalScore` / `totalScoreV2`. Ranked
 * drops reclears (`isDuplicate`); general includes every live pass; total is
 * best per level with no isDuplicate filter.
 */
export async function computePlayerScores(
  options: ComputePlayerScoresOptions,
): Promise<PlayerStatsRow[]> {
  const playerIds = uniqueFiniteIds(options.playerIds);
  if (playerIds.length === 0) return [];

  return (await sequelize.query(playerStatsQuery, {
    replacements: bindScoreParams({
      playerIds,
      cutoff: options.cutoff,
      excludedLevelIds: options.excludedLevelIds,
      excludedPassIds: options.excludedPassIds,
    }),
    type: QueryTypes.SELECT,
  })) as PlayerStatsRow[];
}

/** Alias for Elasticsearch callers. */
export const runPlayerStatsQuery = computePlayerScores;

export async function fetchHistoricalLeaderboardRanksAtCutoff(
  cutoff: Date,
): Promise<HistoricalPlayerRankRow[]> {
  const rows = (await sequelize.query(historicalPlayerStatsAtCutoffSql, {
    replacements: bindScoreParams({cutoff}),
    type: QueryTypes.SELECT,
  })) as HistoricalPlayerRankRow[];

  return rows.map((r) => ({
    playerId: Number(r.playerId),
    rankedScore: Number(r.rankedScore),
    generalScore: Number(r.generalScore),
    rankedScoreRank: Number(r.rankedScoreRank),
    generalScoreRank: Number(r.generalScoreRank),
  }));
}

export const PlayerScoreService = {
  compute: computePlayerScores,
  fetchHistoricalLeaderboardRanksAtCutoff,
};
