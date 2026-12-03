import assert from 'node:assert/strict';
import test from 'node:test';
import { affectsDifficulty, changedBounds, durationChange, sparseDurationChange, type DurationDefinition } from './durationChange.js';
import { sparseLevelColumns } from '@/externalServices/cdcService/levelCoverageColumns.js';

const names = new Map([[1, 'P0'], [2, 'G1']]);
const def: DurationDefinition = { id: 7, identityMode: 'chartSubgroup', expression: 'difficulty("P0", 1200000).total' };
const level = (length: number | null, diffId = 1) => ({ diffId, levelLengthInMs: length });

test('unrelated writes and changes within the same duration range do not schedule a job', () => {
  assert.equal(durationChange(level(60000), { ...level(60000), clears: 7 }), null);
  assert.equal(durationChange(level(null), level(0)), null);
  assert.equal(durationChange(null, { ...level(60000), isHidden: 1 }), null);
  assert.deepEqual(changedBounds(def, durationChange(level(1), level(1199999))!), []);
  const crossing = durationChange(level(1199999), level(1200000))!;
  assert.deepEqual(changedBounds({ ...def, expression: 'difficulty("P0").total' }, crossing), []);
  assert.deepEqual(changedBounds({ ...def, expression: 'difficulty("P0", 2000).total' }, crossing), []);
});

test('a visible level moving in or out of a bounded pool refreshes that difficulty', () => {
  for (const change of [
    durationChange(level(1199999), level(1200000)),
    durationChange(level(null), level(100)),
    durationChange(level(100), { ...level(100), isDeleted: 1 }),
    durationChange(level(100), level(101, 2)),
  ]) {
    assert.ok(change);
    assert.ok(affectsDifficulty(changedBounds(def, change), names, []));
  }
});

test('only eligible linked siblings sharing the configured identity propagate credit across difficulties', () => {
  const change = durationChange(level(1500000, 2), level(3000, 2))!;
  const bounds = changedBounds(def, change);
  const sibling = { name: 'P0', durationMs: 2000, sameChart: 1, sameVfx: 0 };
  assert.equal(affectsDifficulty(bounds, names, []), false);
  assert.equal(affectsDifficulty(bounds, names, [sibling]), true);
  assert.equal(affectsDifficulty(bounds, names, [{ ...sibling, durationMs: 1200000 }]), false);
  assert.equal(affectsDifficulty(changedBounds({ ...def, identityMode: 'vfxSubgroup' }, change), names, [sibling]), false);
  assert.equal(affectsDifficulty(changedBounds({ ...def, identityMode: 'level' }, change), names, [sibling]), false);
});

test('nested and dynamic difficulty calls track their bounds, including calls inside lambdas', () => {
  const crossing = durationChange(level(1), level(1200000))!;
  const match = (expression: string) => affectsDifficulty(changedBounds({ ...def, expression }, crossing), names, []);
  assert.ok(match('sum([1], x => difficulty("P0", 1200000).total)'));
  assert.equal(match('sum([1], x => difficulty("G1", 1200000).total)'), false);
  assert.ok(match('sum(["P0"], label => difficulty(label, 1200000).total)'));
  assert.equal(match('sum([1], difficulty => difficulty("P0", 1200000).total)'), false);
});

test('minimal binlog distinguishes a column cleared to NULL from an unrelated field update', () => {
  const schema = ['id', 'diffId', 'levelLengthInMs', 'isHidden', 'isDeleted', 'clears'].map(COLUMN_NAME => ({ COLUMN_NAME }));
  const event = { tableId: 1, tableMap: { 1: { tableName: 'levels', columnSchemas: schema } }, columns_present_bitmap: Uint8Array.of(1) };
  const update = (mask: number) => sparseLevelColumns({ ...event, columns_present_bitmap2: Uint8Array.of(mask) }, true)!;
  const oldRow = { id: 10, diffId: null, levelLengthInMs: null };
  const newRow = { ...oldRow, id: null };
  assert.equal(sparseDurationChange(update(32), oldRow, newRow, 1), null);
  const changed = sparseDurationChange(update(4), oldRow, newRow, 1)!;
  assert.ok(affectsDifficulty(changedBounds(def, changed), names, []));
  assert.equal(affectsDifficulty(changedBounds({ ...def, expression: 'difficulty("G1", 1200000).total' }, changed), names, []), false);
  assert.equal(sparseLevelColumns({ ...event, columns_present_bitmap: Uint8Array.of(63), columns_present_bitmap2: Uint8Array.of(63) }, true), undefined);
});

test('physical deletion accounts for links already removed by foreign key cascade', () => {
  const deleted = durationChange(level(1000, 2), null)!;
  assert.ok(affectsDifficulty(changedBounds(def, deleted), names, []));
  assert.equal(affectsDifficulty(changedBounds({ ...def, identityMode: 'level' }, deleted), names, []), false);
  assert.deepEqual(changedBounds(def, durationChange(level(1200000, 2), null)!), []);
});
