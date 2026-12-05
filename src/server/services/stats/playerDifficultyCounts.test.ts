import assert from 'node:assert/strict';
import test from 'node:test';
import {playerDifficultyCountsSql} from './playerDifficultyCounts.js';

void test('profile and badge grids count unique levels, WF passes and hidden passes consistently', async (t) => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return t.skip('node:sqlite is unavailable');
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE difficulties (id INTEGER PRIMARY KEY, type TEXT);
    CREATE TABLE levels (id INTEGER PRIMARY KEY, diffId INTEGER, isDeleted INTEGER);
    CREATE TABLE passes (id INTEGER PRIMARY KEY, playerId INTEGER, levelId INTEGER,
      isHidden INTEGER, isDeleted INTEGER, isWorldsFirst INTEGER, isWorldsFirstPP INTEGER);
    CREATE INDEX passes_owner ON passes(playerId, isDeleted, isHidden);
    INSERT INTO difficulties VALUES (1,'PGU'),(2,'SPECIAL');
    INSERT INTO levels VALUES (10,1,0),(11,1,0),(12,2,0),(13,1,1);
    INSERT INTO passes VALUES
      (1,8,10,0,0,1,0),(2,8,10,0,0,0,1),(3,8,11,0,0,0,0),(4,8,12,1,0,1,1),
      (5,8,12,0,1,1,1),(6,8,13,0,0,1,1),(7,9,12,0,0,1,1);
  `);
  const counts = db.prepare(playerDifficultyCountsSql);
  const publicResult = {diffId: 1, diffType: 'PGU', cnt: 3, cntNoDupes: 2, cntWf: 1, cntWfpp: 1, cntWfAndPp: 0};
  const hiddenResult = {diffId: 2, diffType: 'SPECIAL', cnt: 1, cntNoDupes: 1, cntWf: 1, cntWfpp: 1, cntWfAndPp: 1};
  const rows = (playerId: number, includeHidden: number) =>
    counts.all({playerId, includeHidden}).map((row) => ({...row})).sort((a, b) => Number(a.diffId) - Number(b.diffId));
  assert.deepEqual(rows(8, 0), [publicResult]);
  assert.deepEqual(rows(8, 1), [publicResult, hiddenResult]);
  assert.deepEqual(rows(9, 0), [hiddenResult]);
  assert.deepEqual(rows(7, 0), []);
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${playerDifficultyCountsSql}`).all({playerId: 8, includeHidden: 0});
  assert.ok(plan.some(row => String(row.detail).includes('SEARCH p USING INDEX passes_owner')));
});
