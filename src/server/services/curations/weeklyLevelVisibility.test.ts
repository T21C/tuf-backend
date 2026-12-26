import assert from 'node:assert/strict';
import test from 'node:test';
import { isCensoredWeeklyLevel, isWeeklyLevelPublic } from './weeklyLevelVisibility.js';

test('isWeeklyLevelPublic rejects missing, deleted, and hidden levels', () => {
  assert.equal(isWeeklyLevelPublic(null), false);
  assert.equal(isWeeklyLevelPublic(undefined), false);
  assert.equal(isWeeklyLevelPublic({ isDeleted: true, isHidden: false }), false);
  assert.equal(isWeeklyLevelPublic({ isDeleted: false, isHidden: true }), false);
  assert.equal(isWeeklyLevelPublic({ isDeleted: true, isHidden: true }), false);
});

test('isWeeklyLevelPublic accepts a live public level', () => {
  assert.equal(isWeeklyLevelPublic({ isDeleted: false, isHidden: false }), true);
  assert.equal(
    isWeeklyLevelPublic({
      isDeleted: false,
      isHidden: false,
      difficulty: { name: 'P10' },
    }),
    true,
  );
});

test('isWeeklyLevelPublic rejects Censored levels', () => {
  assert.equal(isCensoredWeeklyLevel({ difficulty: { name: 'Censored' } }), true);
  assert.equal(isCensoredWeeklyLevel({ difficulty: { name: 'censored' } }), true);
  assert.equal(
    isWeeklyLevelPublic({
      isDeleted: false,
      isHidden: false,
      difficulty: { name: 'Censored' },
    }),
    false,
  );
});
