import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {LevelLinkError, parseSubgroupValue} from './levelLinkService.js';

describe('parseSubgroupValue', () => {
  it('treats null and undefined as None', () => {
    assert.equal(parseSubgroupValue(null, 3, 'scoreSubgroup'), null);
    assert.equal(parseSubgroupValue(undefined, 3, 'scoreSubgroup'), null);
  });

  it('accepts integers in 1..memberCount', () => {
    assert.equal(parseSubgroupValue(1, 3, 'scoreSubgroup'), 1);
    assert.equal(parseSubgroupValue(3, 3, 'scoreSubgroup'), 3);
  });

  it('rejects 0, out of range, and non-integers', () => {
    assert.throws(() => parseSubgroupValue(0, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue(4, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue(1.5, 3, 'scoreSubgroup'), LevelLinkError);
    assert.throws(() => parseSubgroupValue('1', 3, 'scoreSubgroup'), LevelLinkError);
  });
});
