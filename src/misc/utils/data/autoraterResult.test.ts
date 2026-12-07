import assert from 'node:assert/strict';
import test from 'node:test';
import {autoraterLean, autoraterModelLabels, validateAutoraterResult, ratingForAverage} from './autoraterResult.js';

const result = {
  tufid: 17158, rating_result: 'U7 high (U8, U7, U6, U7)',
  avg: 'U7 high', rr: 'U8', v2: 'U7', v21: 'U6', v22: 'U7',
};

test('accepts three model labels and counts the supplied Combined tier as one vote', () => {
  const current = {tufid: 17158, avg: 'U7 high', rr: 'U8', v2: 'U7', v21: 'U6',
    rating_result: 'U7 high (U8, U7, U6)'};
  assert.equal(validateAutoraterResult(current, 17158), current);
  assert.deepEqual(autoraterModelLabels(current.rating_result), ['U8', 'U7', 'U6']);
  assert.equal(ratingForAverage(current.rating_result, 'bot', 'bot'), 'U7');
  assert.equal(autoraterLean(current.rating_result), 'high');
  for (const invalid of [
    {...current, v22: 'U7'}, {...current, v22: null}, {...current, v21: null},
    {...current, rating_result: result.rating_result}, {...current, rating_result: 'U7 high (U7, U8, U6)'},
  ]) assert.throws(() => validateAutoraterResult(invalid, 17158));
  for (const malformed of ['U7 high ()', 'U7 high (U8, , U6)', 'U7 high (U7, )']) {
    assert.equal(autoraterModelLabels(malformed), null);
    assert.equal(ratingForAverage(malformed, 'bot', 'bot'), malformed);
  }
});

test('ordered models and stored votes accept arbitrary model names, counts and tiers', () => {
  const tiers = ['U6', 'P0', 'G20', 'Censored', 'Impossible'];
  for (const count of [1, 2, 5]) {
    const labels = tiers.slice(0, count);
    const current = {tufid: 17158, avg: 'U7 high', rating_result: `U7 high (${labels.join(', ')})`,
      models: labels.map((tier, i) => ({id: `revision-${count - i}`, tier, weight: 1, value: i}))};
    assert.equal(validateAutoraterResult(current, 17158), current);
    assert.deepEqual(autoraterModelLabels(current.rating_result), labels);
    assert.equal(ratingForAverage(current.rating_result, 'bot', 'bot'), 'U7');
  }
});

test('rejects malformed model lists even alongside a valid legacy response', () => {
  const models = ['U8', 'U7', 'U6', 'U7'].map((tier, i) => ({id: `m${i}`, tier}));
  const distinctIds = {...result, models: [{id: ' m1 ', tier: 'U8'}, ...models.slice(1)]};
  assert.equal(validateAutoraterResult(distinctIds, 17158), distinctIds);
  for (const invalid of [null, {}, [], [null, ...models.slice(1)], models.slice(1),
    [{id: '  ', tier: 'U8'}, ...models.slice(1)], [{tier: 'U8'}, ...models.slice(1)],
    [{id: 'm1', tier: 'U8'}, ...models.slice(1)], [{id: 'm0'}, ...models.slice(1)],
    [{id: 'm0', tier: 'U50'}, ...models.slice(1)], [...models].reverse()]) {
    assert.throws(() => validateAutoraterResult({...result, models: invalid}, 17158));
  }
  assert.throws(() => validateAutoraterResult({...result, models, avg: 'U6 mid'}, 17158));
  assert.throws(() => validateAutoraterResult({...result, models}, 1));
});

test('accepts votes that fill the rating column and rejects longer votes before storage', () => {
  const models = Array.from({length: 63}, (_, i) => ({id: String(i), tier: 'P1'}));
  const rating_result = `P1 (${models.map(model => model.tier).join(', ')})`;
  assert.equal(rating_result.length, 255);
  const current = {tufid: 17158, avg: 'P1', models, rating_result};
  assert.equal(validateAutoraterResult(current, 17158), current);
  assert.throws(() => validateAutoraterResult({...current, avg: 'P10',
    rating_result: rating_result.replace('P1 (', 'P10 (')}, 17158));
});

test('accepts P0 without changing the display string or counting model labels as votes', () => {
  const p0 = {tufid: 17663, avg: 'P0', rr: 'P0', v2: 'P0', v21: 'P0', v22: 'P0',
    rating_result: 'P0 (P0, P0, P0, P0)'};
  assert.equal(validateAutoraterResult(p0, 17663), p0);
  assert.equal(ratingForAverage(p0.rating_result, 'bot', 'bot'), 'P0');
  assert.deepEqual(autoraterModelLabels(p0.rating_result), ['P0', 'P0', 'P0', 'P0']);
  assert.equal(autoraterLean(p0.rating_result), null);
  const mixed = {...result, rr: 'P0', rating_result: 'U7 high (P0, U7, U6, U7)'};
  assert.equal(validateAutoraterResult(mixed, 17158), mixed);
  for (const invalid of [
    {...p0, tufid: 1}, {...p0, v22: null}, {...p0, rr: 'P1'},
    ...['G0', 'U0', 'P00', 'P21', 'P-1'].map(label => ({...p0, avg: label,
      rr: label, v2: label, v21: label, v22: label,
      rating_result: `${label} (${label}, ${label}, ${label}, ${label})`})),
  ]) assert.throws(() => validateAutoraterResult(invalid, 17663));
});

test('keeps the API display string exactly and checks the requested level', () => {
  assert.equal(validateAutoraterResult(result, 17158), result);
  assert.throws(() => validateAutoraterResult(result, 16931));
  for (const invalid of [null, {}, {...result, v22: null}, {...result, avg: 'U70 high'},
    {...result, rating_result: 'U7 high (U6, U7, U8, U7)'}, {...result, rr: '<iframe>'}]) {
    assert.throws(() => validateAutoraterResult(invalid, 17158));
  }
});

test('autoraterLean reads low mid high from AVG and display strings', () => {
  assert.equal(autoraterLean(result.rating_result), 'high');
  assert.equal(autoraterLean('P1 high (P1, P2, P1, P1)'), 'high');
  assert.equal(autoraterLean('P12 low'), 'low');
  assert.equal(autoraterLean('G20 mid (G19, U1, G20, G20)'), 'mid');
  assert.equal(autoraterLean('P12'), null);
  assert.equal(autoraterLean('Impossible (Impossible, Impossible, Impossible, Impossible)'), null);
});

test('one AutoRater vote uses AVG, never averages the component models as a range', () => {
  assert.equal(ratingForAverage(result.rating_result, 'bot', 'bot'), 'U7');
  assert.equal(ratingForAverage('P1 low (P1, P1, P1, P1)', 'bot', 'bot'), 'P1');
  assert.equal(ratingForAverage('G20 mid (G19, U1, G20, G20)', 'bot', 'bot'), 'G20');
  assert.equal(ratingForAverage('Qq-Qq', 'bot', 'bot'), 'Qq-Qq');
  assert.equal(ratingForAverage(result.rating_result, 'human', 'bot'), result.rating_result);
  assert.equal(ratingForAverage(result.rating_result, 'bot'), result.rating_result);
});

test('special labels stay special and malformed strings are not silently repaired', () => {
  for (const label of ['P0', 'Censored', 'Impossible']) {
    const rating = `${label} (${label}, ${label}, ${label})`;
    const current = {tufid: 17158, avg: label, rr: label, v2: label, v21: label, rating_result: rating};
    assert.equal(validateAutoraterResult(current, 17158), current);
    assert.equal(ratingForAverage(rating, 'bot', 'bot'), label);
  }
  const special = {...result, avg: 'Impossible', rr: 'Impossible', v2: 'Impossible', v21: 'Impossible', v22: 'Impossible',
    rating_result: 'Impossible (Impossible, Impossible, Impossible, Impossible)'};
  validateAutoraterResult(special, 17158);
  assert.equal(ratingForAverage(special.rating_result, 'bot', 'bot'), 'Impossible');
  assert.equal(ratingForAverage('Censored (Censored, Censored, Censored, Censored)', 'bot', 'bot'), 'Censored');
  assert.equal(ratingForAverage('U7 high (U80)', 'bot', 'bot'), 'U7 high (U80)');
});
