import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  isRestrictingArtistGenAiStance,
  parseArtistGenAiStance,
} from './verificationStates.js';

describe('parseArtistGenAiStance', () => {
  it('accepts the three stored values', () => {
    assert.equal(parseArtistGenAiStance('none'), 'none');
    assert.equal(parseArtistGenAiStance('conditional'), 'conditional');
    assert.equal(parseArtistGenAiStance('declined'), 'declined');
  });

  it('trims and lowercases', () => {
    assert.equal(parseArtistGenAiStance(' Conditional '), 'conditional');
  });

  it('rejects missing or unknown values', () => {
    assert.equal(parseArtistGenAiStance(undefined), null);
    assert.equal(parseArtistGenAiStance(''), null);
    assert.equal(parseArtistGenAiStance('allowed'), null);
  });
});

describe('isRestrictingArtistGenAiStance', () => {
  it('is true only for conditional and declined', () => {
    assert.equal(isRestrictingArtistGenAiStance('conditional'), true);
    assert.equal(isRestrictingArtistGenAiStance('declined'), true);
    assert.equal(isRestrictingArtistGenAiStance('none'), false);
    assert.equal(isRestrictingArtistGenAiStance(null), false);
  });
});
