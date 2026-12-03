import assert from 'node:assert/strict';
import test from 'node:test';
import { nextAwardState, stableCollectionProofs, undoAwardState } from './grant.js';

test('unordered collection proofs retain the displayed first 100 across database access plans', () => {
  const previous = Array.from({ length: 130 }, (_, i) => 130 - i);
  const otherQueryOrder = [...previous].reverse();
  assert.equal(stableCollectionProofs(previous, otherQueryOrder), previous);
  const changed = otherQueryOrder.filter(id => id !== 115);
  const expected = previous.filter(id => id !== 115).concat([131, 141]);
  const stored = stableCollectionProofs(previous, [141, ...changed, 131]);
  assert.deepEqual(stored, expected);
  assert.deepEqual(stableCollectionProofs(stored, [131, 141, ...changed]).slice(0, 100), expected.slice(0, 100));
  assert.deepEqual(stableCollectionProofs(undefined, [7, 3, 5]), [3, 5, 7]);
});

test('nextAwardState writes the first award as tier 1', () => {
  const awarded = nextAwardState(null, [{ minTier: 1, label: 'Bronze' }], 9, '2026-01-01T00:00:00.000Z');
  assert.equal(awarded.tier, 1);
  assert.equal(awarded.credit, 1);
  assert.equal(awarded.barTo, 1);
  assert.equal(awarded.earnedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(awarded.tierLabel, 'Bronze');
  assert.deepEqual(awarded.provingPassIds, [9]);
});

test('nextAwardState adds one tier and keeps the first earnedAt', () => {
  const previous = nextAwardState(null, [{ minTier: 1, label: 'Bronze' }, { minTier: 2, label: 'Silver' }], 4, '2026-01-01T00:00:00.000Z');
  const awarded = nextAwardState(previous, [{ minTier: 1, label: 'Bronze' }, { minTier: 2, label: 'Silver' }], 8, '2026-02-01T00:00:00.000Z');
  assert.equal(awarded.tier, 2);
  assert.equal(awarded.earnedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(awarded.tierLabel, 'Silver');
  assert.deepEqual(awarded.provingPassIds, [8]);
});

test('nextAwardState without a pass keeps previous proving ids', () => {
  const first = nextAwardState(null, [], null, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(first.provingPassIds, []);
  const previous = nextAwardState(null, [], 4, '2026-01-01T00:00:00.000Z');
  const awarded = nextAwardState(previous, [], null, '2026-02-01T00:00:00.000Z');
  assert.deepEqual(awarded.provingPassIds, [4]);
});

test('undoAwardState removes one stored award and clears earnedAt at zero', () => {
  const awarded = nextAwardState(null, [{ minTier: 1, label: 'Bronze' }], 9, '2026-01-01T00:00:00.000Z');
  const undone = undoAwardState(awarded, [{ minTier: 1, label: 'Bronze' }]);
  assert.equal(undone.tier, 0);
  assert.equal(undone.earnedAt, null);
  assert.deepEqual(undone.provingPassIds, [9]);
});

test('undoAwardState keeps earnedAt when a stored award remains', () => {
  const labels = [{ minTier: 1, label: 'Bronze' }, { minTier: 2, label: 'Silver' }];
  const first = nextAwardState(null, labels, 4, '2026-01-01T00:00:00.000Z');
  const second = nextAwardState(first, labels, 8, '2026-02-01T00:00:00.000Z');
  const undone = undoAwardState(second, labels);
  assert.equal(undone.tier, 1);
  assert.equal(undone.earnedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(undone.tierLabel, 'Bronze');
});
