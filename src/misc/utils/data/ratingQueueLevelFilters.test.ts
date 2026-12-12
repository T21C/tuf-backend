import assert from 'node:assert/strict';
import test from 'node:test';
import {
  emptyRatingQueueLevelFilters,
  parseRatingQueueLevelFilters,
  ratingQueueLevelFiltersActive,
} from './ratingQueueLevelFilters.js';

test('parseRatingQueueLevelFilters keeps an empty filter set inactive', () => {
  const parsed = parseRatingQueueLevelFilters({});
  assert.deepEqual(parsed, emptyRatingQueueLevelFilters());
  assert.equal(ratingQueueLevelFiltersActive(parsed), false);
});

test('parseRatingQueueLevelFilters reads level-list controls', () => {
  const parsed = parseRatingQueueLevelFilters({
    pguRange: 'P5, G12',
    specialDifficulties: 'Qq, UQ4',
    clearedFilter: 'only',
    availableDlFilter: 'hide',
    facetQuery: '{"v":1}',
  });
  assert.equal(parsed.pguFrom, 'P5');
  assert.equal(parsed.pguTo, 'G12');
  assert.deepEqual(parsed.specialDifficulties, ['Qq', 'UQ4']);
  assert.equal(parsed.clearedFilter, 'only');
  assert.equal(parsed.availableDlFilter, 'hide');
  assert.equal(parsed.facetQuery, '{"v":1}');
  assert.equal(ratingQueueLevelFiltersActive(parsed), true);
});

test('parseRatingQueueLevelFilters ignores a one-sided difficulty range', () => {
  const parsed = parseRatingQueueLevelFilters({ pguRange: 'P1' });
  assert.equal(parsed.pguFrom, null);
  assert.equal(parsed.pguTo, null);
  assert.equal(ratingQueueLevelFiltersActive(parsed), false);
});
