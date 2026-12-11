import {
  fetchHistoricalLeaderboardRanksAtCutoff,
  type HistoricalPlayerRankRow,
} from '@/server/services/players/PlayerScoreService.js';
import {historicalPlayerStatsAtCutoffSql} from '@/server/services/players/playerScoreSql.js';

export {historicalPlayerStatsAtCutoffSql};
export {fetchHistoricalLeaderboardRanksAtCutoff, type HistoricalPlayerRankRow};

export type RankPair = { rankedScoreRank: number; generalScoreRank: number };

/** Off-board sentinel (not indexed in ES for leaderboard ranks). */
export const OFF_LEADERBOARD_RANK = -1;

export function rankPairKey(p: RankPair): string {
  return `${p.rankedScoreRank},${p.generalScoreRank}`;
}

/**
 * Compare consecutive daily snapshots; emit rows only when the vector changes or
 * eligibility flips (including falling off the board ➔ (-1,-1)).
 */
export function diffRankSnapshots(
  prev: Map<number, RankPair>,
  curr: Map<number, RankPair>,
): Array<{ playerId: number } & RankPair> {
  const out: Array<{ playerId: number } & RankPair> = [];
  const ids = new Set<number>([...prev.keys(), ...curr.keys()]);

  for (const playerId of ids) {
    const prevP = prev.get(playerId);
    const currP = curr.get(playerId);

    if (!currP) {
      if (
        prevP &&
        (prevP.rankedScoreRank !== OFF_LEADERBOARD_RANK || prevP.generalScoreRank !== OFF_LEADERBOARD_RANK)
      ) {
        out.push({
          playerId,
          rankedScoreRank: OFF_LEADERBOARD_RANK,
          generalScoreRank: OFF_LEADERBOARD_RANK,
        });
      }
      continue;
    }

    if (!prevP) {
      out.push({ playerId, ...currP });
      continue;
    }

    if (rankPairKey(prevP) !== rankPairKey(currP)) {
      out.push({ playerId, ...currP });
    }
  }

  return out;
}

export function rowsToRankMap(rows: HistoricalPlayerRankRow[]): Map<number, RankPair> {
  const m = new Map<number, RankPair>();
  for (const r of rows) {
    m.set(r.playerId, {
      rankedScoreRank: r.rankedScoreRank,
      generalScoreRank: r.generalScoreRank,
    });
  }
  return m;
}
