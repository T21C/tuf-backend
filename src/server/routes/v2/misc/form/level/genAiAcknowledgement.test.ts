import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  artistIdsForGenAiCheck,
  genAiAcknowledgementMissing,
} from './genAiAcknowledgement.js';

describe('artistIdsForGenAiCheck', () => {
  it('uses song credit ids for an existing song', () => {
    assert.deepEqual(
      artistIdsForGenAiCheck({
        isNewSongRequest: false,
        songId: 10,
        songCreditArtistIds: [3, 3, 5, 0],
        artistRequests: [{artistId: 99, isNewRequest: false}],
      }),
      [3, 5],
    );
  });

  it('uses established artist requests for a new song', () => {
    assert.deepEqual(
      artistIdsForGenAiCheck({
        isNewSongRequest: true,
        songId: null,
        songCreditArtistIds: [1],
        artistRequests: [
          {artistId: 8, isNewRequest: false},
          {artistId: 9, isNewRequest: true},
          {artistId: null, isNewRequest: false},
        ],
      }),
      [8],
    );
  });
});

describe('genAiAcknowledgementMissing', () => {
  it('requires acknowledgement when any stance restricts genAI', () => {
    assert.equal(genAiAcknowledgementMissing(['none', 'declined'], false), true);
    assert.equal(genAiAcknowledgementMissing(['conditional'], true), false);
    assert.equal(genAiAcknowledgementMissing(['none'], false), false);
    assert.equal(genAiAcknowledgementMissing(['allowed'], false), false);
  });
});
