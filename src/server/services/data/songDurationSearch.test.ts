import assert from 'node:assert/strict';
import test from 'node:test';
import { Op } from 'sequelize';
import { songDurationSearchWhere, songDurationTerms } from './songDurationSearch.js';

type DurationClause = { durationMs: Record<symbol, number> };

function clause(where: object): DurationClause {
  return where as DurationClause;
}

test('time: uses the level duration syntax and ignores songs without a length', () => {
  const longer = songDurationSearchWhere([{ value: '>3m', isNot: false }]);
  assert.equal(longer.status, 'where');
  if (longer.status !== 'where') return;
  assert.equal(clause(longer.where).durationMs[Op.gt], 180000);

  const between = songDurationSearchWhere([
    { value: '>=2m', isNot: false },
    { value: '<5m', isNot: false },
  ]);
  assert.equal(between.status, 'where');
  if (between.status !== 'where') return;
  const parts = (between.where as Record<symbol, DurationClause[]>)[Op.and]!;
  assert.equal(parts[0]!.durationMs[Op.gte], 120000);
  assert.equal(parts[1]!.durationMs[Op.lt], 300000);

  const excluded = songDurationSearchWhere([{ value: '>10m', isNot: true }]);
  assert.equal(excluded.status, 'where');
  if (excluded.status !== 'where') return;
  assert.equal(clause(excluded.where).durationMs[Op.lte], 600000);

  assert.deepEqual(songDurationSearchWhere([{ value: 'nope', isNot: false }]), { status: 'impossible' });
  assert.deepEqual(songDurationSearchWhere([]), { status: 'none' });
});

test('only time terms are taken from a song search', () => {
  const terms = songDurationTerms([
    {
      terms: [
        { field: 'any', value: 'coma', isNot: false },
        { field: 'time', value: '>2m30s', isNot: false },
        { field: 'artists', value: '1', isNot: false },
      ],
    },
  ]);
  assert.deepEqual(terms, [{ value: '>2m30s', isNot: false }]);
});
