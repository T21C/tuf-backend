import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  desiredDuplicatePassIdsForExistingPool,
  duplicatePassIdsForExistingPool,
  duplicateStateUpdates,
  guessChartLinkDuplicatePasses,
  mergeDuplicateGuesses,
  songPassDedupPoolLevelIds,
  type ChartLinkPassCandidate,
  type ExistingPoolPassCandidate,
  type SongPassDedupLevel,
} from './chartLinkDuplicateGuess.js';

function pass(
  partial: Partial<ChartLinkPassCandidate> & Pick<ChartLinkPassCandidate, 'id' | 'levelId' | 'scoreV2'>,
): ChartLinkPassCandidate {
  return {
    isDuplicate: false,
    isDuplicateOverridden: false,
    ...partial,
  };
}

describe('guessChartLinkDuplicatePasses', () => {
  it('marks the lower score on the other level regardless of which pass is new', () => {
    const first = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 1100}),
      pass({id: 1, levelId: 200, scoreV2: 7000}),
    ]);
    assert.deepEqual(first, {markNewPass: true, existingPassIds: []});

    const second = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 200, scoreV2: 7000}),
      pass({id: 2, levelId: 100, scoreV2: 1100}),
    ]);
    assert.deepEqual(second, {markNewPass: false, existingPassIds: [2]});
  });

  it('leaves same-level reclears on a keeper unmarked', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 1100}),
      pass({id: 1, levelId: 200, scoreV2: 7000}),
      pass({id: 2, levelId: 200, scoreV2: 6000}),
    ]);
    assert.deepEqual(guess, {markNewPass: true, existingPassIds: []});
  });

  it('leaves exact ties unmarked', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 7000}),
    ]);
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: []});
  });

  it('skips overridden passes and does not unmark existing duplicates', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 1100}),
      pass({id: 1, levelId: 200, scoreV2: 7000}),
      pass({id: 2, levelId: 300, scoreV2: 900, isDuplicateOverridden: true}),
      pass({id: 3, levelId: 400, scoreV2: 800, isDuplicate: true}),
    ]);
    assert.deepEqual(guess, {markNewPass: true, existingPassIds: []});
  });

  it('marks every strictly lower pass on non-keeper levels', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100}),
      pass({id: 2, levelId: 200, scoreV2: 900}),
      pass({id: 3, levelId: 300, scoreV2: 5000}),
    ]);
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: [1, 2, 3]});
  });

  it('marks nothing when the player only has one level in the pool', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 1100}),
    ]);
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: []});
  });

  it('still marks a lower pure perfect when exemption is off (chart-link)', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 1}),
    ]);
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: [1]});
  });

  it('does not mark a lower pure perfect when song-link exemption is on', () => {
    const guess = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 7000}),
        pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 1}),
        pass({id: 2, levelId: 300, scoreV2: 900, accuracy: 0.99}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: [2]});
  });

  it('does not mark a new pure perfect as a song-link duplicate', () => {
    const guess = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 1100, accuracy: 1}),
        pass({id: 1, levelId: 200, scoreV2: 7000, accuracy: 0.99}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: []});
  });

  it('treats floating accuracy at 1 as a pure perfect and missing accuracy as not', () => {
    const almost = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 7000}),
        pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 1 - 1e-9}),
      ],
      {exemptPurePerfect: true},
    );
    const missing = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 7000}),
        pass({id: 2, levelId: 200, scoreV2: 1100}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(almost, {markNewPass: false, existingPassIds: []});
    assert.deepEqual(missing, {markNewPass: false, existingPassIds: [2]});
  });
});

function level(
  partial: Partial<SongPassDedupLevel> & Pick<SongPassDedupLevel, 'id'>,
): SongPassDedupLevel {
  return {
    songId: 1,
    songPassDedupDisabled: false,
    isDeleted: false,
    ...partial,
  };
}

describe('songPassDedupPoolLevelIds', () => {
  it('keeps undeleted opted-in levels that share the subject song', () => {
    const subject = level({id: 10, songId: 7});
    assert.deepEqual(
      songPassDedupPoolLevelIds(subject, [
        subject,
        level({id: 11, songId: 7}),
        level({id: 12, songId: 7, isDeleted: true}),
        level({id: 13, songId: 7, songPassDedupDisabled: true}),
        level({id: 14, songId: 8}),
        level({id: 15, songId: null}),
      ]),
      [10, 11],
    );
  });

  it('returns no pool when the subject has no songId', () => {
    const subject = level({id: 10, songId: null});
    assert.deepEqual(
      songPassDedupPoolLevelIds(subject, [subject, level({id: 11, songId: 7})]),
      [],
    );
  });

  it('returns no pool when the subject is opted out or deleted', () => {
    const optedOut = level({id: 10, songPassDedupDisabled: true});
    const deleted = level({id: 20, isDeleted: true});
    const sibling = level({id: 11});
    assert.deepEqual(songPassDedupPoolLevelIds(optedOut, [optedOut, sibling]), []);
    assert.deepEqual(songPassDedupPoolLevelIds(deleted, [deleted, sibling]), []);
  });
});

describe('mergeDuplicateGuesses', () => {
  it('unions markNewPass and unique existing ids from chart and song pools', () => {
    const chart = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100}),
    ]);
    const song = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100}),
      pass({id: 2, levelId: 300, scoreV2: 5000}),
    ]);
    assert.deepEqual(mergeDuplicateGuesses(chart, song), {
      markNewPass: false,
      existingPassIds: [1, 2],
    });
  });

  it('marks the new pass when either pool would', () => {
    const chart = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 1100}),
      pass({id: 1, levelId: 200, scoreV2: 7000}),
    ]);
    const song = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 2, levelId: 300, scoreV2: 1100}),
    ]);
    assert.deepEqual(mergeDuplicateGuesses(chart, song), {
      markNewPass: true,
      existingPassIds: [2],
    });
  });

  it('leaves empty guesses empty', () => {
    assert.deepEqual(
      mergeDuplicateGuesses(
        {markNewPass: false, existingPassIds: []},
        {markNewPass: false, existingPassIds: []},
      ),
      {markNewPass: false, existingPassIds: []},
    );
  });
});

function existingPass(
  partial: Pick<ExistingPoolPassCandidate, 'id' | 'playerId' | 'levelId' | 'scoreV2'> &
    Partial<ExistingPoolPassCandidate>,
): ExistingPoolPassCandidate {
  return {
    isDuplicate: false,
    isDuplicateOverridden: false,
    ...partial,
  };
}

describe('duplicatePassIdsForExistingPool', () => {
  it('marks each player independently in a shared song pool', () => {
    const ids = duplicatePassIdsForExistingPool([
      existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
      existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100}),
      existingPass({id: 3, playerId: 11, levelId: 100, scoreV2: 500}),
      existingPass({id: 4, playerId: 11, levelId: 200, scoreV2: 8000}),
    ]);
    assert.deepEqual([...ids].sort((a, b) => a - b), [2, 3]);
  });

  it('leaves same-level reclears on a keeper unmarked', () => {
    assert.deepEqual(
      duplicatePassIdsForExistingPool([
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 100, scoreV2: 6000}),
        existingPass({id: 3, playerId: 10, levelId: 200, scoreV2: 1100}),
      ]),
      [3],
    );
  });

  it('marks nothing when a player only cleared one level', () => {
    assert.deepEqual(
      duplicatePassIdsForExistingPool([
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 1100}),
        existingPass({id: 2, playerId: 10, levelId: 100, scoreV2: 900}),
      ]),
      [],
    );
  });
});

describe('desiredDuplicatePassIdsForExistingPool', () => {
  it('still lists already-marked lower clears so resync can keep them', () => {
    assert.deepEqual(
      desiredDuplicatePassIdsForExistingPool([
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
      ]),
      [2],
    );
  });

  it('drops already-marked pure perfects when song-link exemption is on', () => {
    assert.deepEqual(
      desiredDuplicatePassIdsForExistingPool(
        [
          existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
          existingPass({
            id: 2,
            playerId: 10,
            levelId: 200,
            scoreV2: 1100,
            accuracy: 1,
            isDuplicate: true,
          }),
        ],
        {exemptPurePerfect: true},
      ),
      [],
    );
  });
});

describe('duplicateStateUpdates', () => {
  it('unmarks an opted-out level that is no longer in the song pool', () => {
    const update = duplicateStateUpdates({
      poolGroups: [[100, 300]],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 3, playerId: 10, levelId: 300, scoreV2: 500, isDuplicate: true}),
      ],
      scopedPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
        existingPass({id: 3, playerId: 10, levelId: 300, scoreV2: 500, isDuplicate: true}),
      ],
    });
    assert.deepEqual(update, {markIds: [], unmarkIds: [2]});
  });

  it('keeps a chart-link duplicate marked after song opt-out', () => {
    const update = duplicateStateUpdates({
      poolGroups: [[200, 400]],
      poolPasses: [
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
        existingPass({id: 4, playerId: 10, levelId: 400, scoreV2: 9000}),
      ],
      scopedPasses: [
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
      ],
    });
    assert.deepEqual(update, {markIds: [], unmarkIds: []});
  });

  it('leaves overridden passes unchanged', () => {
    const update = duplicateStateUpdates({
      poolGroups: [[100]],
      poolPasses: [],
      scopedPasses: [
        existingPass({
          id: 2,
          playerId: 10,
          levelId: 200,
          scoreV2: 1100,
          isDuplicate: true,
          isDuplicateOverridden: true,
        }),
      ],
    });
    assert.deepEqual(update, {markIds: [], unmarkIds: []});
  });

  it('unmarks a song-linked pure perfect while still marking a non-PP sibling', () => {
    const update = duplicateStateUpdates({
      songPoolGroups: [[100, 200, 300]],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000, accuracy: 0.99}),
        existingPass({
          id: 2,
          playerId: 10,
          levelId: 200,
          scoreV2: 1100,
          accuracy: 1,
          isDuplicate: true,
        }),
        existingPass({id: 3, playerId: 10, levelId: 300, scoreV2: 900, accuracy: 0.98}),
      ],
      scopedPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000, accuracy: 0.99}),
        existingPass({
          id: 2,
          playerId: 10,
          levelId: 200,
          scoreV2: 1100,
          accuracy: 1,
          isDuplicate: true,
        }),
        existingPass({id: 3, playerId: 10, levelId: 300, scoreV2: 900, accuracy: 0.98}),
      ],
    });
    assert.deepEqual(update, {markIds: [3], unmarkIds: [2]});
  });

  it('keeps a chart-linked pure perfect marked even when the song pool would exempt it', () => {
    const update = duplicateStateUpdates({
      songPoolGroups: [[100, 200]],
      chartPoolGroups: [[200, 400]],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000, accuracy: 0.99}),
        existingPass({
          id: 2,
          playerId: 10,
          levelId: 200,
          scoreV2: 1100,
          accuracy: 1,
          isDuplicate: true,
        }),
        existingPass({id: 4, playerId: 10, levelId: 400, scoreV2: 9000, accuracy: 0.99}),
      ],
      scopedPasses: [
        existingPass({
          id: 2,
          playerId: 10,
          levelId: 200,
          scoreV2: 1100,
          accuracy: 1,
          isDuplicate: true,
        }),
      ],
    });
    assert.deepEqual(update, {markIds: [], unmarkIds: []});
  });
});
