import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareActivityByCount,
  inclusiveActivityDays,
  sliceActivityPage,
} from './activityLeaderboard.js';

test('inclusiveActivityDays counts both ends of a same-day window', () => {
  const start = new Date(2026, 0, 1, 0, 0, 0, 0);
  const end = new Date(2026, 0, 1, 23, 59, 59, 999);
  assert.equal(inclusiveActivityDays(start, end), 1);
});

test('inclusiveActivityDays counts a full week as seven days', () => {
  const start = new Date(2026, 0, 1, 0, 0, 0, 0);
  const end = new Date(2026, 0, 7, 23, 59, 59, 999);
  assert.equal(inclusiveActivityDays(start, end), 7);
});

test('inclusiveActivityDays uses the end of today when no end date is set', () => {
  const start = new Date(2026, 0, 1, 0, 0, 0, 0);
  const now = new Date(2026, 0, 3, 15, 0, 0, 0);
  assert.equal(inclusiveActivityDays(start, null, now), 3);
});

test('compareActivityByCount puts votes ahead of zeros, then higher counts first', () => {
  const rows = [
    {id: 'zero-a', ratingCount: 0},
    {id: 'two', ratingCount: 2},
    {id: 'five', ratingCount: 5},
    {id: 'zero-b', ratingCount: 0},
  ];
  const sorted = [...rows].sort(compareActivityByCount);
  assert.deepEqual(sorted.map((row) => row.id), ['five', 'two', 'zero-a', 'zero-b']);
});

test('sliceActivityPage pages the already sorted list', () => {
  const rows = ['a', 'b', 'c', 'd', 'e'];
  const first = sliceActivityPage(rows, 1, 0, 2);
  assert.deepEqual(first.rows, ['a', 'b']);
  assert.equal(first.totalUsers, 5);
  assert.equal(first.totalPages, 3);
  assert.equal(first.hasNextPage, true);
  assert.equal(first.hasPrevPage, false);

  const last = sliceActivityPage(rows, 3, 4, 2);
  assert.deepEqual(last.rows, ['e']);
  assert.equal(last.hasNextPage, false);
  assert.equal(last.hasPrevPage, true);
});
