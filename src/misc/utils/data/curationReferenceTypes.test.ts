import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareCurationReferenceTypes,
  curationReferenceTab,
  isCurationReferenceTypeName,
} from './curationReferenceTypes.js';

test('curationReferenceTab maps C/O to charting and V to vfx', () => {
  assert.equal(curationReferenceTab('C0'), 'charting');
  assert.equal(curationReferenceTab('O3'), 'charting');
  assert.equal(curationReferenceTab('V1'), 'vfx');
  assert.equal(curationReferenceTab('H1'), null);
  assert.equal(curationReferenceTab('Epic'), null);
});

test('isCurationReferenceTypeName keeps C/O/V only', () => {
  assert.equal(isCurationReferenceTypeName('C2'), true);
  assert.equal(isCurationReferenceTypeName('V0'), true);
  assert.equal(isCurationReferenceTypeName('H2'), false);
});

test('compareCurationReferenceTypes orders C then O then V by tier', () => {
  const names = ['V3', 'O1', 'C2', 'C0', 'V0', 'O3', 'C3'];
  const sorted = names
    .map((name, id) => ({id, name}))
    .sort(compareCurationReferenceTypes)
    .map((item) => item.name);
  assert.deepEqual(sorted, ['C0', 'C2', 'C3', 'O1', 'O3', 'V0', 'V3']);
});
