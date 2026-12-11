import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  GENERAL_SCORE_PASS_JOINS,
  GENERAL_SCORE_PASS_WHERE,
  playerStatsQuery,
} from './playerStatsSql.js';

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

describe('general score ignores duplicate flags', () => {
  it('does not filter isDuplicate on the shared live/visible pass predicate', () => {
    assert.equal(/isDuplicate/i.test(GENERAL_SCORE_PASS_WHERE), false);
    assert.equal(/isDuplicate/i.test(GENERAL_SCORE_PASS_JOINS), false);
    assert.match(GENERAL_SCORE_PASS_JOINS, /FROM passes p/);
    assert.equal(/player_pass_summary/i.test(GENERAL_SCORE_PASS_JOINS), false);
  });

  it('sums general score from passes, not the duplicate-dropping summary view', () => {
    const general = sqlCteBody(playerStatsQuery, 'GeneralPassesData');
    assert.match(general, /FROM passes p/);
    assert.equal(/player_pass_summary/i.test(general), false);
    assert.equal(/isDuplicate/i.test(general), false);

    const ranked = sqlCteBody(playerStatsQuery, 'PassesData');
    assert.match(ranked, /FROM player_pass_summary p/);
  });

  it('keeps the same reclear-inclusive general score source in historical ranks', () => {
    const historicalPath = join(
      dirname(fileURLToPath(import.meta.url)),
      '../../leaderboard/historicalPlayerStatsAtCutoff.ts',
    );
    const historicalSrc = readFileSync(historicalPath, 'utf8');
    assert.match(historicalSrc, /GENERAL_SCORE_PASS_WHERE/);
    assert.match(historicalSrc, /FROM EligiblePasses p/);
    assert.match(
      historicalSrc,
      /SELECT \* FROM EligiblePasses WHERE IFNULL\(isDuplicate, 0\) = 0/,
    );
    assert.match(historicalSrc, /totalPasses > 0 OR s\.generalScore > 0/);
  });
});
