import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { planValueSource } from '../engine/planExpr.js';

const require = createRequire(import.meta.url);
const shortP = require('../../../../database/migrations/1796300001_short_p_collection_badges.cjs');
const quantumPp = require('../../../../database/migrations/1796300002_quantum_pp_current_difficulty.cjs');

async function migrationFixture(t: TestContext) {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) { t.skip('node:sqlite unavailable'); return null; }
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.function('JSON_UNQUOTE', text => text);
  db.function('NOW', () => '2026-01-01');
  db.exec(`
    CREATE TABLE badge_definitions(id INTEGER PRIMARY KEY, slug TEXT, audience TEXT, reducer TEXT, params TEXT, display TEXT, updatedAt TEXT);
    CREATE TABLE badge_jobs(id INTEGER PRIMARY KEY, scope TEXT, definitionId INTEGER, ownerKind TEXT, replaceState INTEGER,
      status TEXT, dirt TEXT, createdAt TEXT);
  `);
  async function query(sql: string, { replacements }: { replacements: Record<string, string | number | null | string[]> }) {
    const args: (string | number | null)[] = [];
    const bound = sql.replace(' FOR UPDATE', '').replace('CAST(:dirt AS JSON)', ':dirt').replace(/:(\w+)/g, (_, name: string) => {
      const value = replacements[name];
      const values = Array.isArray(value) ? value : [value];
      args.push(...values);
      return values.map(() => '?').join(',');
    });
    const statement = db.prepare(bound);
    return /^SELECT/.test(sql) ? statement.all(...args) : statement.run(...args);
  }
  const sequelize = { query, transaction: async (run: (transaction: object) => Promise<void>) => {
    db.exec('BEGIN');
    try { await run({}); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  } };
  const driver = { QueryTypes: { SELECT: 'SELECT' } };
  const jobs = () => db.prepare('SELECT dirt FROM badge_jobs ORDER BY id').all().map(row => JSON.parse(String(row.dirt)));
  return { db, sequelize, driver, jobs };
}

test('a duration migration round-trips original expressions and skips unrelated, bounded and subsequently edited rules', async t => {
  const fixture = await migrationFixture(t);
  if (!fixture) return;
  const { db, sequelize, driver, jobs } = fixture;
  const store = db.prepare("INSERT INTO badge_definitions(id, slug, audience, reducer, params) VALUES(?, ?, 'player', 'value', ?)");
  function sample(tier: string) {
    const call = `difficulty ( "${tier}" )`;
    return ` result( ${call}.total >= 13 && ${call}.ratio >= 0.19 ? 1 : 0,\n  ${call}.cleared, 0, ${call}.total ) `;
  }
  const original = sample('P3');
  const rows = [
    ['p75-p3', original], ['p75-p4', sample('P4')], ['custom-p3', original],
    ['p75-p5', original], ['p75-p6', 'count(clears)'], ['p75-p7', 'difficulty("P7", 12345).total'],
  ];
  for (const [index, [slug, expression]] of rows.entries()) {
    store.run(index + 1, slug, JSON.stringify({ expression, other: 'keep' }));
  }
  const up = () => shortP.up({ sequelize }, driver);
  const down = () => shortP.down({ sequelize }, driver);
  const params = () => db.prepare('SELECT params FROM badge_definitions ORDER BY id').all().map(row => JSON.parse(String(row.params)));

  await up();
  await up();
  assert.equal(jobs().length, 1);
  assert.deepEqual(jobs()[0].definitions.map((item: { id: number; reopenBelow: number }) => [item.id, item.reopenBelow]), [[1, 13], [2, 13]]);
  assert.equal(params()[0].expression, original.replaceAll('"P3" )', '"P3" , 1200000)'));
  assert.deepEqual(params().slice(2).map(item => item.expression), rows.slice(2).map(item => item[1]));
  assert.ok(params().every(item => item.other === 'keep'));

  const edited = 'count(clears) + 2';
  db.prepare("UPDATE badge_definitions SET params = json_set(params, '$.expression', ?) WHERE id = 2").run(edited);
  await down();
  await down();
  assert.equal(jobs().length, 2);
  assert.deepEqual(jobs()[1].definitions, [{ id: 1, expression: original }]);
  assert.deepEqual(params().map(item => item.expression), [original, edited, ...rows.slice(2).map(item => item[1])]);

  await up(); // Only the first definition still qualifies.
  const setFirst = db.prepare("UPDATE badge_definitions SET params = json_set(params, '$.expression', ?) WHERE id = 1");
  const bounded = params()[0].expression;
  setFirst.run(edited);
  await down(); // All definitions from this run were customized. No inverse job is needed.
  assert.equal(jobs().length, 3);
  setFirst.run(bounded);
  await up(); // A subsequent no-op upgrade must not adopt the older run's change.
  await down();
  assert.equal(params()[0].expression, bounded);
  assert.equal(jobs().length, 3);
});

test('quantum PP migrates the ten catalog rules and queues one live backfill, preserving subsequent edits', async t => {
  const fixture = await migrationFixture(t);
  if (!fixture) return;
  const { db, sequelize, driver, jobs } = fixture;
  const up = () => quantumPp.up({ sequelize }, driver);
  const down = () => quantumPp.down({ sequelize }, driver);
  const store = db.prepare('INSERT INTO badge_definitions(id, slug, audience, reducer, params, display) VALUES(?,?,?,?,?,?)');
  const tiers = ['GQ0', 'GQ1', 'GQ2', 'GQ3', 'GQ4', 'UQ0', 'UQ1', 'UQ2', 'UQ3', 'UQ4'];
  function legacy(tier: string) {
    return `curve(count(distinct(clears.filter(clear => (clear.purePerfect == true && clear.difficultyAt == "${tier}")), clear => clear.identity)), 1, 100000)`;
  }
  const columns = db.prepare('SELECT id, params, display FROM badge_definitions ORDER BY id');
  const read = () => columns.all().map(row => ({ id: Number(row.id), params: JSON.parse(String(row.params)), display: JSON.parse(String(row.display)) }));
  const description = (tier: string) => `Pure perfect a ${tier} chart.`;
  for (const [index, tier] of tiers.entries()) {
    const expression = index === 0 ? `\n${legacy(tier)}\n` : legacy(tier);
    store.run(index + 1, `pp-${tier.toLowerCase()}`, 'player', 'value', JSON.stringify({ expression, extra: true }),
      JSON.stringify({ description: index === 2 ? 'Custom text' : description(tier), icon: 'keep' }));
  }
  const original = read();
  for (const [index, [slug, audience, reducer, expression]] of [
    ['pp-g1', 'player', 'value', legacy('GQ0')], ['pp-gq0', 'creator', 'value', legacy('GQ0')],
    ['pp-gq0', 'player', 'best', legacy('GQ0')], ['pp-uq1', 'player', 'value', 'count(clears)'],
    ['pp-gq2', 'player', 'value', legacy('UQ2')],
  ].entries()) {
    store.run(100 + index, slug, audience, reducer, JSON.stringify({ expression }), JSON.stringify({ description: 'keep' }));
  }
  const unrelated = read().slice(10);

  await up();
  await up();
  const updated = read();
  const [batch] = jobs();
  assert.equal(jobs().length, 1);
  const job = db.prepare('SELECT scope, ownerKind, replaceState, status FROM badge_jobs').get();
  assert.deepEqual({ ...job }, { scope: 'definitions', ownerKind: 'player', replaceState: 0, status: 'pending' });
  assert.deepEqual(batch.definitions.map((item: { id: number; expression: string }) => [item.id, item.expression]),
    updated.slice(0, 10).map(row => [row.id, row.params.expression]));
  for (const [index, tier] of tiers.entries()) {
    const ranks = Array.from({ length: 4 }, (_, i) => `${tier[0]}${Number(tier[2]) * 4 + i + 1}`);
    const current = `clear.worldsFirst == true && (${ranks.map(rank => `clear.difficulty == "${rank}"`).join(' || ')})`;
    assert.equal(updated[index].params.expression, legacy(tier).replace(`clear.difficultyAt == "${tier}"`, current));
    assert.equal(planValueSource(updated[index].params.expression, 'chartSubgroup')?.pure, true);
    assert.equal(updated[index].params.extra, true);
    assert.equal(updated[index].display.icon, 'keep');
    if (index === 2) assert.equal(updated[index].display.description, 'Custom text');
    else assert.match(updated[index].display.description, new RegExp(`world's first clear.*${ranks[0]} through ${ranks[3]}`));
  }
  assert.deepEqual(updated.slice(10), unrelated);

  db.prepare("UPDATE badge_definitions SET params = json_set(params, '$.expression', ?) WHERE id = 1").run('count(clears) + 2');
  db.prepare("UPDATE badge_definitions SET display = json_set(display, '$.description', ?) WHERE id = 2").run('Revised wording');
  await down();
  await down();
  const restored = read();
  assert.equal(restored[0].params.expression, 'count(clears) + 2');
  assert.equal(restored[1].display.description, 'Revised wording');
  assert.equal(restored[1].params.expression, original[1].params.expression);
  assert.deepEqual(restored.slice(2, 10), original.slice(2));
  assert.deepEqual(restored.slice(10), unrelated);
  assert.equal(jobs().length, 2);
  assert.deepEqual(jobs()[1].definitions.map((item: { id: number }) => item.id), [2, 3, 4, 5, 6, 7, 8, 9, 10]);
});
