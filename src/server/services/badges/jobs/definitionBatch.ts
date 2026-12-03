import type { EvalResult } from '../engine/evaluate.js';
import type { StoredBadge } from '../engine/grant.js';

export type DefinitionBatch = {
  expressions: Map<number, string | undefined>;
  reopenBelow: Map<number, number>;
};

/** A batch always identifies its definitions. A malformed batch may never become an all-badge job. */
export function parseDefinitionBatch(dirt: unknown): DefinitionBatch {
  const data = typeof dirt === 'string' ? JSON.parse(dirt) : dirt;
  if (!data || !Array.isArray(data.definitions) || !data.definitions.length) {
    throw new Error('Missing badge definitions for batch job');
  }
  const expressions = new Map<number, string | undefined>();
  const reopenBelow = new Map<number, number>();
  const repairSnapshots = data.migration === 'short-p-collection-badges' && data.direction === 'up';
  for (const item of data.definitions) {
    if (!item || !Number.isSafeInteger(item.id) || item.id < 1 ||
        (item.expression !== undefined && typeof item.expression !== 'string')) {
      throw new Error('Invalid badge definition for batch job');
    }
    expressions.set(item.id, item.expression);
    if (repairSnapshots && Number.isSafeInteger(item.reopenBelow) && item.reopenBelow > 0) {
      reopenBelow.set(item.id, item.reopenBelow);
    }
  }
  return { expressions, reopenBelow };
}

/** Reopen only a historic frozen pool that cannot meet the restored minimum, even at 100% coverage. */
export function reconcileFrozenPool(
  previous: StoredBadge | null,
  next: EvalResult,
  reopenBelow: number,
  evaluateLive: () => EvalResult,
): { previous: StoredBadge | null; next: EvalResult } {
  if (!reopenBelow || !previous?.snapshotIds || next.tier > 0 || next.barTo >= reopenBelow) {
    return { previous, next };
  }
  return { previous: { ...previous, snapshotIds: null }, next: evaluateLive() };
}
