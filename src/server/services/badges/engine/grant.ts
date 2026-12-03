import { labelForTier, type TierLabel } from './curve.js';
import type { EvalResult } from './evaluate.js';
import type { GrantMode } from './params.js';

export type StoredBadge = {
  tier: number;
  credit: number;
  barFrom: number;
  barTo: number;
  barValue: number;
  provingPassIds: number[];
  earnedAt: string | null;
  tierLabel: string | null;
  snapshotIds: number[] | null;
};

/** Collection counts use proofs as a set. Preserve the displayed order across different SQL plans. */
export function stableCollectionProofs(previous: number[] | undefined, next: number[]): number[] {
  if (next.length < 2) return next;
  if (previous?.length === next.length && previous.every((id, index) => id === next[index])) return previous;
  const added = new Set(next);
  const kept = previous?.filter(id => added.delete(id)) ?? [];
  if (!added.size && kept.length === previous?.length) return previous;
  return kept.concat([...added].sort((left, right) => left - right));
}

export function applyGrant(input: {
  grant: GrantMode;
  labels: readonly TierLabel[];
  previous: StoredBadge | null;
  next: EvalResult;
  replace: boolean;
  now: string;
}): StoredBadge {
  const previous = input.replace ? null : input.previous;
  let tier = input.next.tier;
  let earnedAt = input.next.tier > 0 ? (input.next.earnedAt ?? input.now) : null;
  let provingPassIds = input.next.provingPassIds;
  let snapshotIds = input.next.snapshotIds;

  if (input.grant === 'persistTier' && previous && previous.tier > tier) {
    tier = previous.tier;
    earnedAt = previous.earnedAt;
    provingPassIds = previous.provingPassIds;
  } else if (input.grant === 'persistTier' && previous && previous.tier === tier && previous.tier > 0) {
    earnedAt = previous.earnedAt ?? earnedAt;
  }

  if (input.grant === 'persistSnapshot') {
    snapshotIds = previous?.snapshotIds ?? (input.next.tier > 0 ? input.next.snapshotIds : null);
    if (previous && previous.tier > 0 && tier > 0 && previous.tier === tier) {
      earnedAt = previous.earnedAt ?? earnedAt;
    }
  }

  if (input.grant === 'live' || input.grant === 'resetOnGrowth' || input.grant === 'chase') {
    if (tier <= 0) earnedAt = null;
    else if (previous && previous.tier === tier) earnedAt = previous.earnedAt ?? earnedAt;
  }

  return {
    tier,
    credit: input.next.credit,
    barFrom: input.next.barFrom,
    barTo: input.next.barTo,
    barValue: input.next.barValue,
    provingPassIds,
    earnedAt,
    tierLabel: labelForTier(input.labels, tier),
    snapshotIds,
  };
}

/** One manager approval adds one stored award. The expression is not used for the number. */
export function nextAwardState(
  previous: StoredBadge | null,
  labels: readonly TierLabel[],
  passId: number | null,
  now: string,
): StoredBadge {
  const tier = Math.max(0, Math.floor(Number(previous?.tier) || 0)) + 1;
  return {
    tier,
    credit: tier,
    barFrom: 0,
    barTo: tier,
    barValue: tier,
    provingPassIds: passId != null ? [passId] : (previous?.provingPassIds ?? []),
    earnedAt: previous?.earnedAt ?? now,
    tierLabel: labelForTier(labels, tier),
    snapshotIds: previous?.snapshotIds ?? null,
  };
}

/** Reverse one manager award. A stored tier of 0 stays empty. */
export function undoAwardState(
  previous: StoredBadge | null,
  labels: readonly TierLabel[],
): StoredBadge {
  const current = Math.max(0, Math.floor(Number(previous?.tier) || 0));
  const tier = Math.max(0, current - 1);
  return {
    tier,
    credit: tier,
    barFrom: 0,
    barTo: tier,
    barValue: tier,
    provingPassIds: previous?.provingPassIds ?? [],
    earnedAt: tier > 0 ? previous?.earnedAt ?? null : null,
    tierLabel: labelForTier(labels, tier),
    snapshotIds: previous?.snapshotIds ?? null,
  };
}
