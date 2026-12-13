import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  GENERAL_SCORE_PASS_JOINS,
  GENERAL_SCORE_PASS_WHERE,
  RANKED_PASS_DUPLICATE_FILTER,
  historicalPlayerStatsAtCutoffSql,
  playerStatsQuery,
} from './playerScoreSql.js';

function sqlCteBody(sql: string, name: string): string {
  const header = `${name} AS (`;
  const start = sql.indexOf(header);
  assert.ok(start >= 0, `missing CTE ${name}`);
  let depth = 0;
  for (let i = start + header.length - 1; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return sql.slice(start + header.length, i);
    }
  }
  throw new Error(`unclosed CTE ${name}`);
}

describe('PlayerScoreService SQL contracts', () => {
  it('does not filter isDuplicate on the shared live/visible pass predicate', () => {
    assert.equal(/isDuplicate/i.test(GENERAL_SCORE_PASS_WHERE), false);
    assert.equal(/isDuplicate/i.test(GENERAL_SCORE_PASS_JOINS), false);
    assert.match(GENERAL_SCORE_PASS_JOINS, /FROM passes p/);
    assert.equal(/player_pass_summary/i.test(GENERAL_SCORE_PASS_JOINS), false);
  });

  it('drops reclears only on ranked snapshot, never on general or total score', () => {
    const snapshot = sqlCteBody(playerStatsQuery, 'PassesSnapshot');
    assert.ok(snapshot.includes(RANKED_PASS_DUPLICATE_FILTER));
    assert.match(snapshot, /EligiblePasses/);

    const ranked = sqlCteBody(playerStatsQuery, 'PassesData');
    assert.match(ranked, /FROM PassesSnapshot p/);
    assert.equal(/player_pass_summary/i.test(playerStatsQuery), false);

    const general = sqlCteBody(playerStatsQuery, 'GeneralPassesData');
    assert.match(general, /FROM EligiblePasses p/);
    assert.equal(/isDuplicate/i.test(general), false);

    const uniqueLevels = sqlCteBody(playerStatsQuery, 'UniqueLevelPasses');
    assert.match(uniqueLevels, /FROM EligiblePasses p/);
    assert.equal(/isDuplicate/i.test(uniqueLevels), false);
    assert.match(uniqueLevels, /MAX\(p\.scoreV2\)/);

    const total = sqlCteBody(playerStatsQuery, 'TotalScoreV2Calc');
    assert.match(total, /FROM UniqueLevelPasses p/);
    assert.equal(/PassesData/.test(total), false);
    assert.equal(/isDuplicate/i.test(total), false);

    const totalPasses = sqlCteBody(playerStatsQuery, 'TotalPassesCalc');
    assert.match(totalPasses, /FROM UniqueLevelPasses p/);
    assert.equal(/PassesData/.test(totalPasses), false);
  });

  it('keeps historical ranks on the same SQL module', () => {
    assert.match(historicalPlayerStatsAtCutoffSql, /EligiblePasses AS/);
    assert.match(playerStatsQuery, /EligiblePasses AS/);
    assert.ok(historicalPlayerStatsAtCutoffSql.includes(RANKED_PASS_DUPLICATE_FILTER));
    assert.ok(playerStatsQuery.includes(RANKED_PASS_DUPLICATE_FILTER));
    assert.match(historicalPlayerStatsAtCutoffSql, /vidUploadTime <= :cutoff/);
    assert.match(historicalPlayerStatsAtCutoffSql, /totalPasses > 0 OR s\.generalScore > 0/);

    const historicalSrc = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../leaderboard/historicalPlayerStatsAtCutoff.ts'),
      'utf8',
    );
    assert.match(historicalSrc, /playerScoreSql\.js/);
    assert.match(historicalSrc, /PlayerScoreService\.js/);
  });
});
