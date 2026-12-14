import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIST_GEN_AI_CONDITIONS_MAX_CHARS,
  isRestrictingArtistGenAiStance,
  parseArtistGenAiConditions,
  parseArtistGenAiStance,
} from './verificationStates.js';

describe('parseArtistGenAiStance', () => {
  it('accepts the stored values', () => {
    assert.equal(parseArtistGenAiStance('none'), 'none');
    assert.equal(parseArtistGenAiStance('conditional'), 'conditional');
    assert.equal(parseArtistGenAiStance('declined'), 'declined');
    assert.equal(parseArtistGenAiStance('allowed'), 'allowed');
  });

  it('trims and lowercases', () => {
    assert.equal(parseArtistGenAiStance(' Conditional '), 'conditional');
  });

  it('rejects missing or unknown values', () => {
    assert.equal(parseArtistGenAiStance(undefined), null);
    assert.equal(parseArtistGenAiStance(''), null);
    assert.equal(parseArtistGenAiStance('permit'), null);
  });
});

describe('parseArtistGenAiConditions', () => {
  it('trims and treats empty as null', () => {
    assert.deepEqual(parseArtistGenAiConditions(null), {ok: true, value: null});
    assert.deepEqual(parseArtistGenAiConditions('  '), {ok: true, value: null});
    assert.deepEqual(parseArtistGenAiConditions('  no AI thumbs  '), {
      ok: true,
      value: 'no AI thumbs',
    });
  });

  it('rejects non-strings and over-length text', () => {
    assert.deepEqual(parseArtistGenAiConditions(1), {ok: false});
    assert.deepEqual(
      parseArtistGenAiConditions('x'.repeat(ARTIST_GEN_AI_CONDITIONS_MAX_CHARS + 1)),
      {ok: false},
    );
  });
});

describe('isRestrictingArtistGenAiStance', () => {
  it('is true only for conditional and declined', () => {
    assert.equal(isRestrictingArtistGenAiStance('conditional'), true);
    assert.equal(isRestrictingArtistGenAiStance('declined'), true);
    assert.equal(isRestrictingArtistGenAiStance('allowed'), false);
    assert.equal(isRestrictingArtistGenAiStance('none'), false);
    assert.equal(isRestrictingArtistGenAiStance(null), false);
  });
});
