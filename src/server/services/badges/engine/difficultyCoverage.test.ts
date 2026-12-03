import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cachedOwnerCoverage,
  cachedOwnerDifficultyCounts,
  catalogDifficultyCoverage,
  frozenDifficultyCount,
  identitiesFromPasses,
  ownerDifficultyCounts,
} from './difficultyCoverage.js';

function chart(id: number, diffName: string) {
  return { id, diffName };
}

test('catalog coverage counts unique identities per difficulty once', () => {
  const charts = [
    chart(1, 'U6'),
    chart(2, 'U6'),
    chart(3, 'U6'),
    chart(4, 'G10'),
    chart(5, 'G10'),
  ];
  const links = {
    1: { groupId: 1, chartSubgroup: 2, vfxSubgroup: null },
    2: { groupId: 1, chartSubgroup: 2, vfxSubgroup: null },
  };
  const table = catalogDifficultyCoverage(charts, links, 'chartSubgroup');
  assert.equal(table.byName.get('U6')?.total, 2);
  assert.equal(table.byName.get('G10')?.total, 2);
  assert.equal(catalogDifficultyCoverage(charts, links, 'chartSubgroup'), table);
});

test('owner counts are a prepared list across every difficulty', () => {
  const charts = [
    chart(1, 'U6'),
    chart(2, 'U6'),
    chart(3, 'U6'),
    chart(4, 'U6'),
    chart(10, 'G10'),
    chart(11, 'G10'),
  ];
  const links = {};
  const table = catalogDifficultyCoverage(charts, links, 'level');
  const identities = identitiesFromPasses(table, links, [{ levelId: 1 }, { levelId: 2 }, { levelId: 10 }]);
  const counts = ownerDifficultyCounts(table, identities);
  assert.equal(counts.U6.total, 4);
  assert.equal(counts.U6.cleared, 2);
  assert.equal(counts.G10.cleared, 1);
  assert.equal(counts.G10.total, 2);
  const again = cachedOwnerDifficultyCounts(charts, links, 'level', [{ levelId: 1 }, { levelId: 2 }, { levelId: 10 }]);
  assert.equal(again.U6.cleared, 2);
});

test('frozen snapshots count only the captured charts', () => {
  const charts = [
    chart(1, 'U6'),
    chart(2, 'U6'),
    chart(3, 'U6'),
    chart(4, 'U6'),
  ];
  const links = {};
  const table = catalogDifficultyCoverage(charts, links, 'level');
  const identities = identitiesFromPasses(table, links, [{ levelId: 1 }, { levelId: 2 }, { levelId: 3 }]);
  const sliced = frozenDifficultyCount(table, 'U6', new Set([1, 2]), identities);
  assert.equal(sliced.count.total, 2);
  assert.equal(sliced.count.cleared, 2);
  assert.deepEqual(sliced.levelIds, [1, 2]);
});

test('duration caps exclude unknown and boundary lengths before deduplicating linked clears', () => {
  const cap = 20 * 60 * 1000;
  const charts = [cap - 1, cap + 1, 42, cap, 0, null, -1, undefined].map((durationMs, index) => ({
    id: index + 1, diffName: 'P8', durationMs,
  }));
  const shared = { groupId: 1, chartSubgroup: 2, vfxSubgroup: null };
  const links = { 1: shared, 2: shared };
  const passes = [{ levelId: 2 }, { levelId: 3 }, { levelId: 3 }, { levelId: 4 }, { levelId: 8 }];
  const counts = (limit?: number) => cachedOwnerDifficultyCounts(charts, links, 'chartSubgroup', passes, limit);

  assert.deepEqual(counts(cap).P8, { total: 2, cleared: 1, ratio: 0.5 });
  assert.deepEqual(counts(cap + 2).P8, { total: 3, cleared: 3, ratio: 1 });
  assert.deepEqual(counts().P8, { total: 7, cleared: 4, ratio: 4 / 7 });
  assert.equal(counts(cap), counts(cap));
  assert.deepEqual(catalogDifficultyCoverage(charts, links, 'chartSubgroup', cap).byName.get('P8')?.levelIds, [1, 3]);
});

test('frozen coverage keeps captured chart order and can reuse eligible owner identities', () => {
  const charts = [
    { id: 1, diffName: 'P1', durationMs: 10 },
    { id: 2, diffName: 'P1', durationMs: 20 },
    { id: 3, diffName: 'P1', durationMs: 5 },
    { id: 4, diffName: 'P1', durationMs: 5 },
    { id: 5, diffName: 'P1', durationMs: 5 },
    { id: 6, diffName: 'P2', durationMs: 5 },
    { id: 7, diffName: 'P1', durationMs: 5 },
  ];
  const shared = { groupId: 1, chartSubgroup: 1, vfxSubgroup: null };
  const links = { 1: shared, 2: shared, 7: shared };
  const table = catalogDifficultyCoverage(charts, links, 'chartSubgroup', 20);
  const passes = [{ levelId: 2 }, { levelId: 3 }, { levelId: 7 }];
  const frozenIds = new Set([3, 2, 1, 6]);
  const owner = cachedOwnerCoverage(table, links, passes);
  assert.equal(cachedOwnerCoverage(table, links, passes), owner);
  const sliced = frozenDifficultyCount(table, 'P1', frozenIds, owner.identities);
  assert.deepEqual(sliced, { count: { total: 2, cleared: 2, ratio: 1 }, levelIds: [1, 3] });
});
