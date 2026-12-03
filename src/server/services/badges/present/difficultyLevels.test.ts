import assert from 'node:assert/strict';
import test from 'node:test';
import { readDifficultyLevels, parseDifficultyPage, specialDifficultyClearCountsSql, type DifficultyLevelKind } from './difficultyLevels.js';
import { publicBadgeDifficultyCountsSql } from '../../stats/playerDifficultyCounts.js';

test('requires a supported category and bounded integral pagination', () => {
  assert.deepEqual(parseDifficultyPage({}), { kind: 'clear', limit: 20, offset: 0 });
  assert.deepEqual(parseDifficultyPage({ kind: 'wf', offset: '40', limit: '100' }), { kind: 'wf', limit: 100, offset: 40 });
  for (const query of [{ kind: 'wfpp' }, { kind: ['wf'] }, { offset: '-1' }, { offset: '1e2' },
    { offset: '9007199254740992' }, { limit: '5.0' }, { limit: '0' }, { limit: '101' }]) {
    assert.equal(parseDifficultyPage(query), null);
  }
});

test('public per-player pages match tier history, quantum rollups and actual earned proofs', async t => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return t.skip('node:sqlite unavailable');
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE difficulties (id INTEGER PRIMARY KEY, name TEXT, type TEXT);
    CREATE TABLE levels (id INTEGER PRIMARY KEY, diffId INTEGER, song TEXT, artist TEXT, isHidden INTEGER DEFAULT 0, isDeleted INTEGER DEFAULT 0);
    CREATE TABLE passes (id INTEGER PRIMARY KEY, levelId INTEGER, playerId INTEGER, isWorldsFirst INTEGER DEFAULT 0,
      speed REAL DEFAULT 1, accuracy REAL, vidUploadTime TEXT DEFAULT '2021-01-01',
      isHidden INTEGER DEFAULT 0, isDeleted INTEGER DEFAULT 0, isWorldsFirstPP INTEGER DEFAULT 0);
    CREATE INDEX passes_owner ON passes(playerId,isDeleted,isHidden);
    CREATE TABLE judgements (id INTEGER PRIMARY KEY, ePerfect INTEGER, perfect INTEGER, lPerfect INTEGER,
      earlySingle INTEGER, perfectMinus INTEGER, perfectPlus INTEGER, lateSingle INTEGER);
    CREATE TABLE pass_badge_snapshots (passId INTEGER PRIMARY KEY, diffId INTEGER);
    CREATE TABLE level_rerate_histories (id INTEGER PRIMARY KEY, levelId INTEGER, createdAt TEXT, previousDiffId INTEGER, newDiffId INTEGER);
    CREATE INDEX rerate_level ON level_rerate_histories(levelId,createdAt);
    CREATE TABLE badge_definitions(id INTEGER PRIMARY KEY, audience TEXT, enabled INTEGER, slug TEXT UNIQUE);
    CREATE TABLE badge_states (definitionId INTEGER, ownerType TEXT, ownerId INTEGER, tier INTEGER, provingPassIds TEXT);
    CREATE INDEX states_owner ON badge_states(ownerType,ownerId,definitionId);
    INSERT INTO difficulties VALUES (1,'G5','PGU'),(2,'G8','PGU'),(3,'GQ1 (G5~G8)','SPECIAL'),
      (4,'Impossible','SPECIAL'),(5,'P2','PGU'),(6,'Qq','SPECIAL'),(7,'UQ0','SPECIAL'),(8,'Censored','SPECIAL'),(9,'UQ1','SPECIAL');
    INSERT INTO levels(id,diffId,song,artist) VALUES (10,1,'A','a'),(11,2,'B','b'),(12,3,'C','c'),
      (13,3,'D','d'),(14,5,'E','e'),(15,5,'F','f'),(16,4,'G','g'),(17,1,'H','h'),(18,1,'I','i'),
      (19,1,'J','j'),(20,1,'K','k'),(21,1,'L','l'),(22,1,'M','m'),(23,7,'N','n'),(24,5,'O','o');
    UPDATE levels SET isHidden=1 WHERE id=17;
    UPDATE levels SET isDeleted=1 WHERE id=18;
    INSERT INTO passes(id,levelId,playerId,isWorldsFirst,speed,accuracy) VALUES
      (101,10,42,1,1,1),(102,10,42,1,1,1),(103,11,42,1,1.2,1),(104,12,42,0,1,0.9),
      (105,13,42,1,1,1),(106,14,42,1,1,1),(107,15,42,0,1,1),(108,16,42,0,1,0.9),
      (109,17,42,1,1,1),(110,18,42,1,1,1),(111,19,42,1,1,1),(112,20,42,1,1,1),
      (113,21,43,1,1,1),(114,22,42,0,1,1),(115,23,42,0,1,0.9),(116,24,42,1,1,1);
    UPDATE passes SET isHidden=1 WHERE id=111;
    UPDATE passes SET isDeleted=1 WHERE id=112;
    INSERT INTO judgements VALUES (114,5,40,5,0,0,0,0);
    INSERT INTO pass_badge_snapshots VALUES(106,6),(107,6),(116,3);
    INSERT INTO level_rerate_histories VALUES (1,14,'2022-01-01',4,5),(2,15,'2020-01-01',5,8),(3,15,'2022-01-01',8,5);
    INSERT INTO badge_definitions VALUES (35,'player',1,'wf-uq0'),(36,'player',0,'wf-uq1'),(37,'player',1,'wf-qq'),
      (38,'player',1,'pp-uq0');
    INSERT INTO badge_states VALUES (35,'player',42,1,'[105,109,110,111,112,113]'),
      (36,'player',42,1,'[101]'),(37,'player',42,0,'[101]'),(38,'player',42,1,'[101]');
  `);
  const plans: string[] = [];
  const read = async <T>(sql: string, replacements: Record<string, unknown>) => {
    const args: (string | number)[] = [];
    const bound = sql.replace(/:(\w+)/g, (_, name: string) => {
      const value = replacements[name];
      const values = Array.isArray(value) ? value : [value];
      args.push(...values as (string | number)[]);
      return values.map(() => '?').join(',');
    });
    plans.push(...db.prepare(`EXPLAIN QUERY PLAN ${bound}`).all(...args).map(row => String(row.detail)));
    return db.prepare(bound).all(...args) as T[];
  };
  const load = (id: number, kind: DifficultyLevelKind, offset = 0, limit = 20) =>
    readDifficultyLevels(read, 42, id, { kind, offset, limit });
  async function ids(id: number, kind: DifficultyLevelKind) {
    const { levels, total } = await load(id, kind);
    assert.equal(total, levels.length);
    return levels.map(level => level.id);
  }
  assert.deepEqual(await ids(1, 'clear'), [10, 22]);
  assert.deepEqual(await ids(1, 'wf'), [10]);
  assert.deepEqual(await ids(1, 'pp'), [10]); // Excludes the ancient placeholder.
  assert.deepEqual(await load(1, 'clear', 1, 1), { total: 2, levels: [{ id: 22, song: 'M', artist: 'm' }] });
  assert.deepEqual(await load(1, 'clear', 12), { total: 2, levels: [] });
  assert.deepEqual(await ids(3, 'clear'), [10, 11, 13]); // Existing WF counts replace ordinary clears on the tier.
  assert.deepEqual(await ids(3, 'wf'), [10, 13]); // Includes firsts still on the quantum tier.
  assert.deepEqual(await ids(3, 'pp'), [10]); // Same 1x WF and PP, currently rated G5–G8.
  assert.deepEqual(await ids(7, 'clear'), [23]); // No WFs: use the tier's own clear.
  assert.deepEqual(await ids(4, 'clear'), [14, 16]);
  assert.deepEqual(await ids(4, 'wf'), [14]);
  assert.deepEqual(await ids(7, 'wf'), []);
  assert.deepEqual(await ids(7, 'pp'), []); // Stale proof cannot keep a chart on the old quantum tier.
  assert.deepEqual(await ids(9, 'wf'), []); // Disabled definition.
  assert.deepEqual(await ids(4, 'pp'), [14]); // Earlier than the first rerate.
  assert.deepEqual(await ids(8, 'pp'), [15]); // Between two rerates: history wins over the Qq snapshot.
  assert.deepEqual(await ids(6, 'wf'), []); // An unearned proof is not evidence.
  db.exec("DELETE FROM passes WHERE levelId=16");
  const specialCounts = async () => Object.fromEntries((await read<{ diffId: number; count: number }>(
    specialDifficultyClearCountsSql, { playerId: 42 })).map(row => [row.diffId, row.count]));
  assert.deepEqual(await specialCounts(), { 4: 1, 8: 1 }); // No current Impossible pass, but the historical clear is visible.
  assert.deepEqual(await ids(4, 'clear'), [14]);
  db.exec("INSERT INTO passes(id,levelId,playerId,isWorldsFirst,accuracy) VALUES (117,14,88,0,0.6)");
  const historicalOnly = await readDifficultyLevels(read, 88, 4, { kind: 'clear', offset: 0, limit: 20 });
  assert.deepEqual(historicalOnly.levels.map(level => level.id), [14]);
  const unawarded = await read<{ diffId: number; count: number }>(specialDifficultyClearCountsSql, { playerId: 88 });
  assert.deepEqual(unawarded.map(row => [row.diffId, row.count]), [[4, 1]]);
  db.exec("UPDATE passes SET vidUploadTime=NULL WHERE id=106");
  assert.deepEqual(await ids(6, 'pp'), [14]); // Unknown upload time uses the snapshot.
  assert.deepEqual(await specialCounts(), { 6: 1, 8: 1 });
  assert.deepEqual(await ids(999, 'clear'), []);
  assert.ok(plans.some(line => line.includes('SEARCH p USING INDEX passes_owner')));
  assert.ok(!plans.some(line => /^SCAN p\b/.test(line)), plans.join('\n'));
  const summary = await read<{ diffId: number; cntNoDupes: number; cntWf: number }>(
    publicBadgeDifficultyCountsSql, { playerId: 42, includeHidden: 0 });
  assert.equal(summary.find(row => row.diffId === 1)?.cntNoDupes, 2);
  assert.equal(summary.find(row => row.diffId === 1)?.cntWf, 1);
  const quantumTotal = summary.filter(row => [1, 2, 3].includes(row.diffId)).reduce((sum, row) => sum + row.cntWf, 0);
  assert.equal(quantumTotal, (await load(3, 'clear')).total);
  db.exec(`
    INSERT INTO difficulties VALUES (11,'GQ0 (G1~G4)','SPECIAL'),(12,'G6','PGU'),(13,'U20','PGU'),(14,'UQ4','SPECIAL');
    INSERT INTO levels(id,diffId,song,artist) VALUES (100,12,'Rerated','x'),(101,12,'Separate clears','y');
    INSERT INTO passes(id,levelId,playerId,isWorldsFirst,speed,accuracy) VALUES
      (200,100,42,1,1,1),(201,101,42,1,1,0.9),(202,101,42,0,1,1);
    INSERT INTO pass_badge_snapshots VALUES (200,11);
  `);
  assert.deepEqual(await ids(11, 'pp'), []);
  assert.deepEqual(await ids(3, 'pp'), [10, 100]);
  db.exec('UPDATE levels SET diffId=13 WHERE id=100');
  assert.deepEqual(await ids(3, 'pp'), [10]);
  assert.deepEqual(await ids(14, 'pp'), [100]);
});
