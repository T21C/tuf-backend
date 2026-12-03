import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const migration = createRequire(import.meta.url)('../../../../database/migrations/1796300001_short_p_collection_badges.cjs');

test('a duration migration round-trips original expressions and skips unrelated, bounded and subsequently edited rules', async t => {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (!sqlite) return t.skip('node:sqlite unavailable');
  const db = new sqlite.DatabaseSync(':memory:');
  t.after(() => db.close());
  db.function('JSON_UNQUOTE', text => text);
  db.function('NOW', () => '2026-01-01');
  db.exec(`
    CREATE TABLE badge_definitions(id INTEGER PRIMARY KEY, slug TEXT, audience TEXT, reducer TEXT, params TEXT, updatedAt TEXT);
    CREATE TABLE badge_jobs(id INTEGER PRIMARY KEY, scope TEXT, definitionId INTEGER, ownerKind TEXT, replaceState INTEGER,
      status TEXT, dirt TEXT, createdAt TEXT);
  `);
  const store = db.prepare("INSERT INTO badge_definitions VALUES(?, ?, 'player', 'value', ?, NULL)");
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
  async function query(sql: string, { replacements }: { replacements: Record<string, string | number | string[]> }) {
    const args: (string | number)[] = [];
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
  const up = () => migration.up({ sequelize }, { QueryTypes: { SELECT: 'SELECT' } });
  const down = () => migration.down({ sequelize }, { QueryTypes: { SELECT: 'SELECT' } });
  const jobs = () => db.prepare('SELECT dirt FROM badge_jobs ORDER BY id').all().map(row => JSON.parse(String(row.dirt)));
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
