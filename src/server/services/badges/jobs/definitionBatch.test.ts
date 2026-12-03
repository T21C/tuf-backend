import assert from 'node:assert/strict';
import test from 'node:test';
import { applyGrant, type StoredBadge } from '../engine/grant.js';
import type { EvalResult } from '../engine/evaluate.js';
import { parseDefinitionBatch, reconcileFrozenPool } from './definitionBatch.js';

const previous: StoredBadge = {
  tier: 1, credit: 8, barFrom: 0, barTo: 8, barValue: 8, snapshotIds: [1, 2, 3, 4, 5, 6, 7, 8],
  earnedAt: '2026-11-01T00:00:00Z', tierLabel: null, provingPassIds: [],
};
const impossible: EvalResult = {
  ...previous, tier: 0, credit: 7, barTo: 7, barValue: 7, earnedAt: null,
  reviewPassIds: [], skipPlaceholder: 0, skipUnknownTime: 0, skipMissingDifficulty: 0,
};

void test('definition batch targets only the supplied IDs and repairs frozen pools only on upgrade', () => {
  const data = { definitions: [{ id: 2, expression: 'result(1, 1, 0, 1)', reopenBelow: 12 }, { id: 5, reopenBelow: 3 }] };
  assert.throws(() => parseDefinitionBatch({}));
  assert.throws(() => parseDefinitionBatch({ definitions: [] }));
  assert.throws(() => parseDefinitionBatch({ definitions: [{ id: -1 }] }));
  assert.deepEqual([...parseDefinitionBatch(data).expressions.keys()], [2, 5]);
  assert.equal(parseDefinitionBatch(data).reopenBelow.size, 0);
  const batch = { ...data, migration: 'short-p-collection-badges', direction: 'up' };
  assert.deepEqual([...parseDefinitionBatch(JSON.stringify(batch)).reopenBelow], [[2, 12], [5, 3]]);
  assert.equal(parseDefinitionBatch({ ...batch, direction: 'down' }).reopenBelow.size, 0);
});

void test('a viable historic pool remains frozen even when progress temporarily drops', () => {
  const viable = { ...impossible, barTo: 8 };
  const result = reconcileFrozenPool(previous, viable, 8, () => assert.fail('unexpected live evaluation'));
  assert.equal(result.previous, previous);
  assert.equal(result.next, viable);
});

void test('an impossible old pool can earn against the eligible pool while preserving earnedAt', () => {
  const current = { ...impossible, tier: 1, barTo: 8, snapshotIds: [1, 2, 3, 4, 5, 6, 7, 9] };
  const outcome = reconcileFrozenPool(previous, impossible, 8, () => current);
  const stored = applyGrant({ ...outcome, grant: 'persistSnapshot', labels: [], replace: false, now: '2026-12-03T00:00:00Z' });
  assert.deepEqual(stored.snapshotIds, current.snapshotIds);
  assert.equal(stored.earnedAt, previous.earnedAt);

  const unearned = reconcileFrozenPool(previous, impossible, 8, () => ({ ...current, tier: 0 }));
  const retry = applyGrant({ ...unearned, grant: 'persistSnapshot', labels: [], replace: false, now: '2026-12-03T00:00:00Z' });
  assert.equal(retry.tier, 0);
  assert.equal(retry.snapshotIds, null);
});
