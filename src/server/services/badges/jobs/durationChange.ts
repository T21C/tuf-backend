import { isWithinDurationLimit } from '../engine/difficultyCoverage.js';
import type { IdentityMode } from '../engine/identity.js';
import { durationCalls, parseValueExpr } from '../engine/valueExpr.js';
import type { SparseLevelColumns } from '@/externalServices/cdcService/levelCoverageColumns.js';

type CdcRow = Record<string, unknown> | null;
type Level = { difficultyId: number | null; durationMs: number | null };
export type DurationChange = {
  before: Level | null; after: Level | null;
  /** Old values are unavailable after a MINIMAL binlog update/delete. */
  uncertain?: boolean;
  deleted?: boolean;
};
export type DurationDefinition = { id: number; expression: string; identityMode: IdentityMode };
export type CoverageSibling = {
  name: string; durationMs: number; sameChart: number; sameVfx: number;
};

function visibleLevel(row: CdcRow): Level | null {
  if (!row || Number(row.isHidden) || Number(row.isDeleted)) return null;
  const durationMs = Number(row.levelLengthInMs);
  if (!(durationMs > 0 && Number.isFinite(durationMs))) return null;
  return { difficultyId: row.diffId == null ? null : Number(row.diffId), durationMs };
}

export function durationChange(before: CdcRow, after: CdcRow): DurationChange | null {
  const oldLevel = visibleLevel(before);
  const newLevel = visibleLevel(after);
  if (oldLevel?.durationMs === newLevel?.durationMs && oldLevel?.difficultyId === newLevel?.difficultyId) return null;
  return { before: oldLevel, after: newLevel, deleted: after === null };
}

/** Missing old values cannot be inferred from the current database row after a change. */
export function sparseDurationChange(
  columns: SparseLevelColumns, before: CdcRow, after: CdcRow, currentDifficulty?: number,
): DurationChange | null {
  if (after && !columns.after.length) return null;
  const oldId = columns.before.includes('diffId') ? before?.diffId
    : columns.after.includes('diffId') ? null : currentDifficulty;
  const newId = columns.after.includes('diffId') ? after?.diffId : currentDifficulty;
  const level = (id: unknown) => id == null ? null : { difficultyId: Number(id), durationMs: null };
  return { before: level(oldId), after: level(newId), uncertain: true, deleted: !after };
}

export function changedBounds(def: DurationDefinition, { before, after, uncertain, deleted }: DurationChange) {
  const parsed = parseValueExpr(def.expression);
  const calls = parsed.ok ? durationCalls(parsed.ast) : [];
  return calls.flatMap(({ label, maxDurationMs: limit }) => {
    const wasInside = isWithinDurationLimit(before?.durationMs, limit);
    const isInside = isWithinDurationLimit(after?.durationMs, limit);
    if (!uncertain && (!wasInside && !isInside || wasInside === isInside && before?.difficultyId === after?.difficultyId)) return [];
    return [{
      name: label, limit, mode: def.identityMode,
      beforeId: wasInside || uncertain ? before?.difficultyId : null,
      afterId: isInside || uncertain ? after?.difficultyId : null,
      membershipChanged: uncertain || wasInside !== isInside,
      unknownLabel: (uncertain && !before) || (wasInside && before?.difficultyId == null) || (isInside && after?.difficultyId == null),
      lostLinks: deleted,
    }];
  });
}

export function affectsDifficulty(
  bounds: ReturnType<typeof changedBounds>,
  names: Map<number, string>,
  siblings: CoverageSibling[],
): boolean {
  return bounds.some(({ name, limit, mode, beforeId, afterId, membershipChanged, unknownLabel, lostLinks }) => {
    if (name === null || unknownLabel || (beforeId != null && names.get(beforeId) === name) ||
        (afterId != null && names.get(afterId) === name)) return true;
    if (!membershipChanged || mode === 'level') return false;
    if (lostLinks) return true;
    return siblings.some(sibling => sibling.name === name && isWithinDurationLimit(sibling.durationMs, limit) && (
      mode === 'group' || (mode === 'chartSubgroup' ? sibling.sameChart : sibling.sameVfx)
    ));
  });
}
