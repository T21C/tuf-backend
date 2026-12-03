import type { ChartFact, PassFact } from '../engine/evaluate.js';
import { emptyJudgements } from '../engine/judgement.js';
import { throwIfBadgeCancelled } from '../jobs/cancelSignal.js';
import type { BadgeCatalog } from './load.js';

export type ReadRows = <T extends Record<string, unknown>>(sql: string, replacements: Record<string, unknown>) => Promise<T[]>;
export type PlayerRange = { from?: number | null; to?: number | null };

export function emptyCatalog(): BadgeCatalog {
  return {
    charts: [], passes: [], links: {}, sets: {}, packLevels: {}, world: [], reviews: [],
    ratingsByUser: {}, playerUsers: {}, creatorUsers: {},
  };
}

/** Narrow catalogs are used only after the planner proves the formulas need these fields alone. */
export function scopedChart(id: number, diffName: string, durationMs: number | null): ChartFact {
  return {
    id, diffName, durationMs, songId: null, artistIds: [], curationNames: [], charterIds: [], vfxerIds: [],
    clears: 0, isReference: false, curationCounts: false,
  };
}

export async function loadScopedPasses(
  read: ReadRows, charts: Map<number, ChartFact>, rows: 'latestPerLevel' | 'all',
  playerIds?: number[], range?: PlayerRange,
): Promise<PassFact[]> {
  const owners = playerIds?.filter((id) => Number.isInteger(id) && id > 0);
  if (owners?.length === 0 || !charts.size) return [];
  const ownerPredicates: string[] = [];
  const replacements: Record<string, unknown> = {};
  if (owners) {
    ownerPredicates.push('p.playerId IN (:playerIds)');
    replacements.playerIds = owners;
  }
  if (range?.from != null) {
    ownerPredicates.push('p.playerId >= :from');
    replacements.from = range.from;
  }
  if (range?.to != null) {
    ownerPredicates.push('p.playerId <= :to');
    replacements.to = range.to;
  }

  const latest = rows === 'latestPerLevel';
  const columns = latest ? 'MAX(p.createdAt) AS createdAt, MAX(p.id) AS id' : 'p.createdAt, p.id';
  const selectClears = `SELECT p.playerId, p.levelId, ${columns}
    FROM passes p WHERE p.levelId IN (:levelIds)
      AND IFNULL(p.isDeleted, 0) = 0 AND IFNULL(p.isHidden, 0) = 0
      ${ownerPredicates.map((predicate) => `AND ${predicate}`).join(' ')}
    ${latest ? 'GROUP BY p.levelId, p.playerId' : ''}`;
  const judgements = emptyJudgements();
  const passes: PassFact[] = [];
  const ids = [...charts.keys()];
  const batchSize = 512;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    throwIfBadgeCancelled();
    const levelIds = ids.slice(offset, offset + batchSize);
    const clears = await read<{ id: number; playerId: number; levelId: number; createdAt: Date | string }>(
      selectClears, { ...replacements, levelIds },
    );
    for (const clear of clears) {
      const levelId = Number(clear.levelId);
      const chart = charts.get(levelId)!;
      const pass: PassFact = {
        id: Number(clear.id), playerId: Number(clear.playerId), levelId,
        createdAt: new Date(clear.createdAt).toISOString(),
        difficultyNowName: chart.diffName, difficultyAtName: chart.diffName, difficultySource: 'current',
        durationMs: chart.durationMs, speed: null, keyCount: null, vidUploadTime: null, uploadTimeKnown: false,
        accuracy: null, scoreV2: null, isWorldsFirst: false, isWorldsFirstPP: false, isXPerfectMode: false,
        ancient: false, judgements,
      };
      passes.push(pass);
    }
  }
  return passes;
}
