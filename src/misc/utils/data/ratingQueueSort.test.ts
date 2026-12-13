import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isLevelQueueSort,
  orderRowsByLevelIds,
  parseRatingQueueOrder,
  parseRatingQueueSeed,
  parseRatingQueueSort,
} from './ratingQueueSort.js';

test('parseRatingQueueSort keeps rating sorts and level sorts', () => {
  assert.equal(parseRatingQueueSort('ratings', 'id'), 'ratings');
  assert.equal(parseRatingQueueSort('createdAt', 'id'), 'createdAt');
  assert.equal(parseRatingQueueSort('DIFF', 'ratings'), 'DIFF');
  assert.equal(parseRatingQueueSort('total_clears', 'id'), 'TOTAL_CLEARS');
  assert.equal(parseRatingQueueSort('nope', 'ratings'), 'ratings');
  assert.equal(parseRatingQueueSort('', 'id'), 'id');
});

test('isLevelQueueSort distinguishes level fields from rating fields', () => {
  assert.equal(isLevelQueueSort('BPM'), true);
  assert.equal(isLevelQueueSort('RANDOM'), true);
  assert.equal(isLevelQueueSort('ratings'), false);
  assert.equal(isLevelQueueSort('id'), false);
});

test('parseRatingQueueOrder and seed', () => {
  assert.equal(parseRatingQueueOrder('desc'), 'DESC');
  assert.equal(parseRatingQueueOrder('ASC'), 'ASC');
  assert.equal(parseRatingQueueOrder(''), 'ASC');
  assert.equal(parseRatingQueueSeed('42'), 42);
  assert.equal(parseRatingQueueSeed(7), 7);
  assert.equal(parseRatingQueueSeed('-1'), null);
  assert.equal(parseRatingQueueSeed(''), null);
  assert.equal(parseRatingQueueSeed('1.5'), null);
});

test('orderRowsByLevelIds follows the level order and keeps leftovers', () => {
  const rows = [
    {id: 1, levelId: 10},
    {id: 2, levelId: 20},
    {id: 3, levelId: 30},
    {id: 4, levelId: 20},
  ];
  assert.deepEqual(
    orderRowsByLevelIds(rows, [30, 20], (row) => row.levelId).map((row) => row.id),
    [3, 2, 4, 1],
  );
});
