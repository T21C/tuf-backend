import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDefinition } from '../engine/params.js';
import { toPublicBadge } from './publicShape.js';
import type { StoredBadge } from '../engine/grant.js';

function badge(extra: Record<string, unknown> = {}) {
  const normalized = normalizeDefinition({
    audience: 'player',
    slug: 'manual-badge',
    name: 'Manual badge',
    reducer: 'value',
    grant: 'manualLock',
    identity: 'level',
    backfill: 'forward',
    curve: { start: 1, step: 1, round: 'none', direction: 'up' },
    params: { expression: 'count(clears)' },
    enabled: true,
    ...extra,
  });
  assert.equal(normalized.ok, true, normalized.ok ? '' : normalized.errors.join('; '));
  if (!normalized.ok) throw new Error('normalize failed');
  return { ...normalized.value, id: 3 };
}

const earned: StoredBadge = {
  tier: 2,
  credit: 2,
  barFrom: 0,
  barTo: 2,
  barValue: 2,
  provingPassIds: [9],
  earnedAt: '2026-01-01T00:00:00.000Z',
  tierLabel: 'Silver',
  snapshotIds: null,
};

const matchedUnearned: StoredBadge = {
  tier: 0,
  credit: 1,
  barFrom: 0,
  barTo: 1,
  barValue: 1,
  provingPassIds: [],
  earnedAt: null,
  tierLabel: null,
  snapshotIds: null,
};

test('unmatched unearned manuals stay hidden', () => {
  assert.equal(toPublicBadge(badge(), null, []), null);
});

test('a matching unearned manual is shown and requestable', () => {
  const view = toPublicBadge(badge(), matchedUnearned, [], undefined, {
    matched: true,
    requestable: true,
  });
  assert.equal(view?.earned, false);
  assert.equal(view?.requestable, true);
  assert.equal(view?.manual, true);
  assert.equal(view?.tier, 0);
  assert.equal(view?.credit, 1);
});

test('a stored award stays visible after the expression stops matching', () => {
  const view = toPublicBadge(badge(), earned, [], undefined, {
    matched: false,
    requestable: false,
  });
  assert.equal(view?.earned, true);
  assert.equal(view?.slug, 'manual-badge');
  assert.equal(view?.tier, 2);
  assert.equal(view?.requestable, false);
  assert.equal(view?.maxTier, null);
});

test('curve end is the public maxTier and clears the next requirement at the cap', () => {
  const view = toPublicBadge(
    badge({ params: { expression: 'curve(90, 10, 20, 2)' } }),
    { ...earned, credit: 90, barFrom: 30, barTo: 30, barValue: 90 },
    [],
  );
  assert.equal(view?.maxTier, 2);
  assert.equal(view?.tier, 2);
  assert.equal(view?.nextRequirement, null);
});

test('an uncapped curve has no maxTier', () => {
  const view = toPublicBadge(
    badge({ params: { expression: 'curve(90, 10, 20)' } }),
    earned,
    [],
  );
  assert.equal(view?.maxTier, null);
});
