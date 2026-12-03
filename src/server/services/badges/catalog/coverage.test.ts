import assert from 'node:assert/strict';
import test from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { catalogDifficultyCoverage, cachedOwnerDifficultyCounts } from '../engine/difficultyCoverage.js';
import { loadCoverageCatalog } from './coverage.js';
import { collectionScope, loadCollectionCatalog } from './collections.js';
import { normalizeDefinition } from '../engine/params.js';

function queryRecorder(db: DatabaseSync) {
  const plans: string[] = [];
  const read = async <T extends Record<string, unknown>>(sql: string, replacements: Record<string, unknown>) => {
    const values: (string | number)[] = [];
    const bound = sql.replace(/:(\w+)/g, (_, key: string) => {
      const value = replacements[key];
      const args = Array.isArray(value) ? value : [value];
      values.push(...args);
      return args.map(() => '?').join(', ');
    });
    for (const item of db.prepare(`EXPLAIN QUERY PLAN ${bound}`).all(...values)) plans.push(String(item.detail));
    return db.prepare(bound).all(...values) as T[];
  };
  return { plans, read };
}

test('bounded catalog reads use targeted indexes and preserve linked coverage and forward clears', async (t) => {
  // The app supports Node 18; exercise the embedded SQL planner where available (Node 22+).
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return t.skip('node:sqlite is unavailable on this Node version');
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE difficulties (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    CREATE TABLE levels (id INTEGER PRIMARY KEY, diffId INTEGER, isDeleted INTEGER, isHidden INTEGER, levelLengthInMs REAL, dlLink TEXT, isExternallyAvailable INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE level_link_members (levelId INTEGER PRIMARY KEY, groupId INTEGER, chartSubgroup INTEGER, vfxSubgroup INTEGER);
    CREATE TABLE passes (id INTEGER PRIMARY KEY, playerId INTEGER, levelId INTEGER, createdAt TEXT, isHidden INTEGER, isDeleted INTEGER);
    CREATE INDEX idx_levels_diff_visibility_duration ON levels(diffId, isDeleted, isHidden, levelLengthInMs);
    CREATE INDEX idx_links_group ON level_link_members(groupId);
    CREATE INDEX idx_passes_level ON passes(levelId);
    CREATE INDEX idx_passes_player_level ON passes(playerId, levelId);
    INSERT INTO difficulties VALUES (1, 'P0'), (2, 'P1'), (3, 'G1');
    INSERT INTO levels VALUES
      (1,1,0,0,199,'https://cdn.example/1.zip',0), (2,1,0,0,200,'https://cdn.example/2.zip',0),
      (3,3,0,0,100,'https://cdn.example/3.zip',0), (4,3,0,0,250,'https://cdn.example/4.zip',0),
      (5,1,0,0,NULL,'https://cdn.example/5.zip',0), (6,1,0,1,50,'https://cdn.example/6.zip',0),
      (7,1,1,0,50,'https://cdn.example/7.zip',0), (8,1,0,0,0,'https://cdn.example/8.zip',0),
      (9,1,0,0,60,'https://cdn.example/9.zip',0), (10,3,0,0,30,'https://cdn.example/10.zip',0),
      (11,1,0,0,-1,'https://cdn.example/11.zip',0),
      (12,1,0,0,40,'',0), (13,1,0,0,41,NULL,1), (14,1,0,0,42,'removed',0),
      (15,1,0,0,43,'https://drive.google.com/file',0);
    INSERT INTO level_link_members VALUES (1,1,1,NULL), (3,1,1,NULL), (4,1,1,NULL), (10,1,2,NULL);
    INSERT INTO passes VALUES (1,7,3,'2024-01-01',0,0), (2,7,3,'2025-01-01',NULL,NULL),
      (3,8,4,'2025-01-01',0,0), (4,9,2,'2025-01-01',0,0), (5,10,1,'2025-01-01',0,0),
      (6,7,9,'2025-05-01',1,0), (7,7,9,'2025-05-01',0,1);
    WITH RECURSIVE seq(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM seq WHERE i<4100)
      INSERT INTO levels SELECT i, 3, 0, 0, 300+i, 'https://cdn.example/bulk.zip', 0 FROM seq;
    INSERT INTO passes SELECT id, 1000+id, id, '2025-01-01', 0, 0 FROM levels WHERE id>=100;
  `);
  const { read, plans } = queryRecorder(db);
  const filter = { labels: ['P0'], maxDurationMs: 200 };
  const catalog = await loadCoverageCatalog(read, filter);
  assert.deepEqual(catalog.charts.map(({ id }) => id), [1, 3, 9, 13, 15]);
  assert.deepEqual(Object.keys(catalog.links), ['1', '3']);
  assert.equal(catalog.passes.length, 2);
  const player = catalog.passes.filter((pass) => pass.playerId === 7);
  assert.equal(player.length, 1);
  assert.equal(player[0].createdAt, '2025-01-01T00:00:00.000Z');
  const table = catalogDifficultyCoverage(catalog.charts, catalog.links, 'chartSubgroup', 200);
  assert.deepEqual(table.byName.get('P0')?.levelIds, [1, 9, 13, 15]);
  assert.deepEqual(cachedOwnerDifficultyCounts(catalog.charts, catalog.links, 'chartSubgroup', player, 200).P0,
    { total: 4, cleared: 1, ratio: 0.25 });
  assert.deepEqual(cachedOwnerDifficultyCounts(catalog.charts, catalog.links, 'level', player, 200).P0,
    { total: 4, cleared: 0, ratio: 0 });
  assert.ok(plans.some((p) => p.includes('SEARCH l USING INDEX idx_levels_diff_visibility_duration')));
  assert.ok(plans.some((p) => p.includes('SEARCH m USING INDEX idx_links_group')));
  assert.ok(plans.some((p) => p.includes('SEARCH p USING INDEX idx_passes_level')));
  assert.ok(!plans.some((p) => /^SCAN (l|p|m)( |$)/.test(p)), plans.join('\n'));

  plans.length = 0;
  const selected = await loadCoverageCatalog(read, filter, [7, 10], { from: 8, to: 10 });
  assert.deepEqual(selected.passes.map(({ playerId }) => playerId), [10]);
  assert.ok(plans.some((p) => p.includes('SEARCH p USING INDEX idx_passes_player_level')));
  plans.length = 0;
  const empty = await loadCoverageCatalog(read, filter, []);
  assert.equal(empty.passes.length, 0);
  assert.deepEqual(empty.charts, catalog.charts);
  assert.ok(!plans.some((p) => /(?:SCAN|SEARCH) p /.test(p)));
});

test('collection data is scoped only when every definition can use it', () => {
  function rule(expression: string) {
    const def = normalizeDefinition({
      audience: 'player', name: 'Collection', slug: 'collection', reducer: 'value',
      grant: 'live', backfill: 'now', identity: 'level', params: { expression, packId: 8 },
    });
    if (!def.ok) throw new Error(def.errors.join('\n'));
    return def.value;
  }
  const references = rule('count(clears.filter(c => c.reference == true))');
  const curation = rule('count(levels.filter(x => x.curation.includes("C1")))');
  const pack = rule('count(pack())');
  assert.deepEqual(collectionScope([references, curation, curation, pack]),
    { references: true, curations: ['C1'], packs: [8], readsClearRows: true });
  assert.deepEqual(collectionScope([pack]), { references: false, curations: [], packs: [8], readsClearRows: false });
  assert.equal(collectionScope([pack, rule('count(clears)')]), undefined);
  assert.equal(collectionScope([{ ...curation, audience: 'creator' }]), undefined);
  assert.equal(collectionScope([]), undefined);
});

test('scoped collections preserve repeated clears, duplicate-only curations and repeated pack entries', async (t) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return t.skip('node:sqlite is unavailable on this Node version');
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE difficulties (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE levels (id INTEGER PRIMARY KEY, diffId INTEGER, levelLengthInMs INTEGER, isHidden INTEGER, isDeleted INTEGER, dlLink TEXT, isExternallyAvailable INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE "references" (levelId INTEGER);
    CREATE TABLE curations (id INTEGER PRIMARY KEY, levelId INTEGER, isDuplicate INTEGER);
    CREATE INDEX curations_level ON curations(levelId);
    CREATE TABLE curation_types (id INTEGER PRIMARY KEY, name TEXT UNIQUE);
    CREATE TABLE curation_curation_types (curationId INTEGER, typeId INTEGER, PRIMARY KEY (curationId, typeId));
    CREATE INDEX curations_type ON curation_curation_types(typeId);
    CREATE TABLE level_pack_items (packId INTEGER, type TEXT, levelId INTEGER);
    CREATE INDEX items_pack ON level_pack_items(packId);
    CREATE TABLE passes (id INTEGER PRIMARY KEY, playerId INTEGER, levelId INTEGER, createdAt TEXT, isHidden INTEGER, isDeleted INTEGER);
    CREATE INDEX passes_level ON passes(levelId);
    CREATE INDEX passes_player_level ON passes(playerId, levelId);
    INSERT INTO difficulties VALUES (1,'G1');
    INSERT INTO levels VALUES
      (1,1,NULL,0,0,'https://cdn.example/1.zip',0),(2,1,100,0,0,'https://cdn.example/2.zip',0),
      (3,1,300,0,0,'https://cdn.example/3.zip',0),(4,1,400,1,0,'https://cdn.example/4.zip',0),
      (5,1,500,0,1,'https://cdn.example/5.zip',0),(6,1,600,0,0,'https://cdn.example/6.zip',0),
      (7,1,700,0,0,'',0),(8,1,800,0,0,NULL,1),(9,1,900,0,0,'removed',0);
    INSERT INTO "references" VALUES (1),(1),(4),(5),(7),(8),(9);
    INSERT INTO curation_types VALUES (1,'A'), (2,'B');
    INSERT INTO curations VALUES (1,1,1),(2,1,0),(3,2,1);
    INSERT INTO curation_curation_types VALUES (1,1),(2,2),(3,1);
    INSERT INTO level_pack_items VALUES (8,'level',3),(8,'level',3),(8,'level',4),(8,'folder',6),(9,'level',6),
      (8,'level',7),(8,'level',8),(8,'level',9);
    INSERT INTO passes VALUES (1,5,1,'2025-01-01',0,0),(2,5,1,'2025-02-01',NULL,NULL),
      (3,5,2,'2025-02-02',0,0),(4,5,3,'2025-02-03',0,0),(5,5,3,'2025-02-04',0,0),
      (6,5,3,'2025-02-05',1,0),(7,5,3,'2025-02-06',0,1),(8,6,3,'2025-02-07',0,0),(9,5,6,'2025-02-08',0,0);
  `);
  const { read, plans } = queryRecorder(db);
  const scope = { references: true, curations: ['A'], packs: [8], readsClearRows: true };
  const selected = await loadCollectionCatalog(read, scope, [5, 6], { to: 5 });
  assert.deepEqual(selected.charts.map(chart => chart.id).sort(), [1, 2, 3, 8]);
  assert.ok(selected.charts.find(chart => chart.id === 1)?.isReference);
  assert.deepEqual(selected.charts.filter(chart => chart.curationNames.includes('A')).map(chart => [chart.id, chart.curationCounts]),
    [[1, true], [2, false]]);
  assert.deepEqual(selected.packLevels[8], [3, 3, 8]);
  assert.deepEqual(selected.passes.map(pass => pass.id).sort(), [1, 2, 3, 4, 5]);
  assert.ok(plans.some(p => p.includes('SEARCH p USING INDEX passes_player_level')), plans.join('\n'));
  const pack = await loadCollectionCatalog(read, { references: false, curations: [], packs: [8], readsClearRows: false }, [5]);
  assert.deepEqual(pack.passes.map(pass => [pass.levelId, pass.createdAt]), [[3, '2025-02-04T00:00:00.000Z']]);
  assert.deepEqual((await loadCollectionCatalog(read, scope, [])).passes, []);
});
