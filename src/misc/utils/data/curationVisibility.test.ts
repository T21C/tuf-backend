import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertCurationQueueCanTurnOn,
  CurationBlockedByCreatorError,
  CURATION_BLOCKED_BY_CREATOR_MESSAGE,
  isCurationTypeHiddenOnLevel,
  publicCurationsForDisplay,
  visibleCurationTypes,
} from './curationVisibility.js';

test('visibleCurationTypes keeps assignments the creator has not hidden', () => {
  const types = [
    {id: 1, CurationCurationType: {hiddenOnLevel: false}},
    {id: 2, CurationCurationType: {hiddenOnLevel: true}},
    {id: 3, CurationCurationType: {hiddenOnLevel: 1}},
    {id: 4, curationCurationType: {dataValues: {hiddenOnLevel: '1'}}},
    {id: 5},
    {id: 6, CurationCurationType: {hiddenOnLevel: 0}},
  ];
  assert.equal(isCurationTypeHiddenOnLevel(types[1]), true);
  assert.deepEqual(
    visibleCurationTypes(types).map((type) => type.id),
    [1, 5, 6],
  );
});

test('publicCurationsForDisplay drops a curation once every type is hidden', () => {
  const hidden = {
    id: 10,
    types: [{id: 2, CurationCurationType: {hiddenOnLevel: true}}],
  };
  const mixed = {
    id: 11,
    types: [
      {id: 2, CurationCurationType: {hiddenOnLevel: true}},
      {id: 4, CurationCurationType: {hiddenOnLevel: false}},
    ],
  };
  const shown = publicCurationsForDisplay([hidden, mixed]);
  assert.deepEqual(shown.map((curation) => curation.id), [11]);
  assert.deepEqual(shown[0].types?.map((type) => (type as {id: number}).id), [4]);
});

test('assertCurationQueueCanTurnOn blocks only a new queue add', () => {
  const blocked = {curationBlockedByCreator: true, toCuration: false};
  assert.throws(
    () => assertCurationQueueCanTurnOn(blocked, true),
    (error: unknown) => {
      assert.ok(error instanceof CurationBlockedByCreatorError);
      assert.equal(error.status, 403);
      assert.equal(error.code, 'curation_blocked');
      assert.equal(error.message, CURATION_BLOCKED_BY_CREATOR_MESSAGE);
      return true;
    },
  );
  assert.doesNotThrow(() => assertCurationQueueCanTurnOn(blocked, false));
  assert.doesNotThrow(() =>
    assertCurationQueueCanTurnOn({curationBlockedByCreator: 1, toCuration: 1}, true),
  );
  assert.doesNotThrow(() =>
    assertCurationQueueCanTurnOn({curationBlockedByCreator: false, toCuration: false}, true),
  );
});
