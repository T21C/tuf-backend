import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ES_MAX_RESULT_WINDOW,
  exceedsMaxResultWindow,
  normalizeResultWindow,
  resultWindowMode,
} from './resultWindow.js';

void test('result window allows from + size up to 10000 and switches at 10001', () => {
  assert.equal(ES_MAX_RESULT_WINDOW, 10_000);
  assert.equal(exceedsMaxResultWindow(0, 30), false);
  assert.equal(exceedsMaxResultWindow(9900, 100), false);
  assert.equal(exceedsMaxResultWindow(10_000, 0), false);
  assert.equal(exceedsMaxResultWindow(9999, 1), false);
  assert.equal(exceedsMaxResultWindow(9901, 100), true);
  assert.equal(exceedsMaxResultWindow(9971, 30), true);
  assert.equal(exceedsMaxResultWindow(10_000, 1), true);
  assert.equal(exceedsMaxResultWindow(0, 10_001), true);
  assert.equal(resultWindowMode(9999, 1), 'from-size');
  assert.equal(resultWindowMode(10_000, 1), 'search-after');
});

void test('result window normalizes non-integers without reading env', () => {
  assert.deepEqual(normalizeResultWindow(-4, 3.9), {from: 0, size: 3});
  assert.deepEqual(normalizeResultWindow(Number.NaN, Number.POSITIVE_INFINITY), {from: 0, size: 0});
  assert.equal(exceedsMaxResultWindow(10_000.2, 1), true);
  assert.equal(resultWindowMode(10_000.2, 0.2), 'from-size');
});
