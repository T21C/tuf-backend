import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyJudgements } from './CalcAcc.js';
import { ADOFAI_VERSION } from './adofaiVersion.js';
import { formatJudgementAnsi } from './judgementAnsi.js';
import { constrainXPerfect } from './passEraApply.js';

test('intermediate X-Perfect folds Perfect− and Perfect+ into perfectMinus', () => {
  const judgements = emptyJudgements();
  judgements.perfectMinus = 4;
  judgements.perfect = 10;
  judgements.perfectPlus = 6;
  const result = constrainXPerfect(judgements, ADOFAI_VERSION.V3_4_0, true, true);
  assert.equal(result.isXPerfectMode, true);
  assert.equal(result.isXPerfectCombined, true);
  assert.equal(result.judgements.perfectMinus, 10);
  assert.equal(result.judgements.perfectPlus, 0);
  assert.equal(result.judgements.perfect, 10);
});

test('combined X-Perfect is ignored outside era 3 and when X-Perfect is off', () => {
  const judgements = emptyJudgements();
  judgements.perfectMinus = 3;
  judgements.perfectPlus = 2;
  const legacy = constrainXPerfect(judgements, ADOFAI_VERSION.PRE_3_4_0, true, true);
  assert.equal(legacy.isXPerfectCombined, false);
  assert.equal(legacy.judgements.perfectMinus, 0);
  assert.equal(legacy.judgements.perfectPlus, 0);

  const split = constrainXPerfect(judgements, ADOFAI_VERSION.V3_4_0, true, false);
  assert.equal(split.isXPerfectCombined, false);
  assert.equal(split.judgements.perfectMinus, 3);
  assert.equal(split.judgements.perfectPlus, 2);
});

test('combined X-Perfect ansi prints Perfect then XPerfect', () => {
  const judgements = emptyJudgements();
  judgements.perfectMinus = 8;
  judgements.perfect = 3;
  const split = formatJudgementAnsi(judgements, true, false);
  const combined = formatJudgementAnsi(judgements, true, true);
  assert.match(combined, /\x1b\[1;32m8\x1b\[0m \x1b\[1;37m3\x1b\[0m/);
  assert.match(split, /\x1b\[1;32m8\x1b\[0m \x1b\[1;37m3\x1b\[0m \x1b\[1;32m0\x1b\[0m/);
  assert.equal(combined.includes('\x1b[1;37m3\x1b[0m \x1b[1;32m0'), false);
});
