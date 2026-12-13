import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  LevelLinkError,
  parseSubgroupValue,
  shouldKeepLinkGroup,
} from './levelLinkService.js';

describe('parseSubgroupValue', () => {
  it('treats null and undefined as None', () => {
    assert.equal(parseSubgroupValue(null, 3, 'scoreSubgroup'), null);
    assert.equal(parseSubgroupValue(undefined, 3, 'scoreSubgroup'), null);
  });

  it('accepts integers in 1..memberCount', () => {
    assert.equal(parseSubgroupValue(1, 3, 'scoreSubgroup'), 1);
    assert.equal(parseSubgroupValue(3, 3, 'scoreSubgroup'), 3);
  });

  it('accepts Ranked 1 with a single member or no group yet', () => {
    assert.equal(parseSubgroupValue(1, 1, 'scoreSubgroup'), 1);
    assert.equal(parseSubgroupValue(1, 0, 'scoreSubgroup'), 1);
  });

  it('rejects 0, out of range, and non-integers', () => {
    assert.throws(() => parseSubgroupValue(0, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue(4, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue(2, 1, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue(1.5, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue('1', 3, 'scoreSubgroup'), LevelLinkError);
  });
});

describe('shouldKeepLinkGroup', () => {
  it('keeps two or more members', () => {
    assert.equal(
      shouldKeepLinkGroup([
        {chartSubgroup: null, vfxSubgroup: null, scoreSubgroup: null},
        {chartSubgroup: null, vfxSubgroup: null, scoreSubgroup: null},
      ]),
      true,
    );
  });

  it('keeps a singleton that has Ranked set', () => {
    assert.equal(
      shouldKeepLinkGroup([
        {chartSubgroup: null, vfxSubgroup: null, scoreSubgroup: 1},
      ]),
      true,
    );
  });

  it('drops a vacant singleton and an empty group', () => {
    assert.equal(
      shouldKeepLinkGroup([
        {chartSubgroup: null, vfxSubgroup: null, scoreSubgroup: null},
      ]),
      false,
    );
    assert.equal(shouldKeepLinkGroup([]), false);
  });
});
