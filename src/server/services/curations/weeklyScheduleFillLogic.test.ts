import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addUtcDays,
  cronHallNeedsFill,
  getWeekStartMonday,
} from './weeklyScheduleFillLogic.js';

test('getWeekStartMonday returns the UTC Monday for mid-week and Sunday', () => {
  assert.equal(
    getWeekStartMonday('2026-12-23T15:49:00.000Z').toISOString(),
    '2026-12-21T00:00:00.000Z',
  );
  assert.equal(
    getWeekStartMonday('2026-12-20T06:00:00.000Z').toISOString(),
    '2026-12-14T00:00:00.000Z',
  );
  assert.equal(
    getWeekStartMonday('2026-12-21T00:00:00.000Z').toISOString(),
    '2026-12-21T00:00:00.000Z',
  );
});

test('cronHallNeedsFill is true only when the hall has no public levels', () => {
  assert.equal(cronHallNeedsFill(0), true);
  assert.equal(cronHallNeedsFill(1), false);
  assert.equal(cronHallNeedsFill(15), false);
});

test('next week start is seven days after the current Monday', () => {
  const current = getWeekStartMonday('2026-12-23T12:00:00.000Z');
  assert.equal(addUtcDays(current, 7).toISOString(), '2026-12-28T00:00:00.000Z');
});
