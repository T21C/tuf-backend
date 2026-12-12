import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {
  desiredDuplicatePassIdsForExistingPool,
  duplicatePassIdsForExistingPool,
  duplicateStateUpdates,
  guessChartLinkDuplicatePasses,
  mergeDuplicateGuesses,
  type ChartLinkPassCandidate,
  type ExistingPoolPassCandidate,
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

  it('marks a lower pure perfect in a score subgroup', () => {
    const guess = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 1}),
    ]);
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: [1]});
  });

  it('does not mark a lower pure perfect when exemptPurePerfect is set', () => {
    const existing = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 7000}),
        pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 1}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(existing, {markNewPass: false, existingPassIds: []});

    const incoming = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 1100, accuracy: 1}),
        pass({id: 1, levelId: 200, scoreV2: 7000}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(incoming, {markNewPass: false, existingPassIds: []});
  });

  it('still marks a lower non-PP when exemptPurePerfect is set', () => {
    const guess = guessChartLinkDuplicatePasses(
      [
        pass({id: null, levelId: 100, scoreV2: 7000}),
        pass({id: 1, levelId: 200, scoreV2: 1100, accuracy: 0.99}),
      ],
      {exemptPurePerfect: true},
    );
    assert.deepEqual(guess, {markNewPass: false, existingPassIds: [1]});
  });
});

describe('mergeDuplicateGuesses', () => {
  it('unions markNewPass and unique existing ids', () => {
    const first = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100}),
    ]);
    const second = guessChartLinkDuplicatePasses([
      pass({id: null, levelId: 100, scoreV2: 7000}),
      pass({id: 1, levelId: 200, scoreV2: 1100}),
      pass({id: 2, levelId: 300, scoreV2: 5000}),
    ]);
    assert.deepEqual(mergeDuplicateGuesses(first, second), {
      markNewPass: false,
      existingPassIds: [1, 2],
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
  it('marks each player independently in a shared score pool', () => {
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
});

describe('duplicateStateUpdates', () => {
  it('unmarks a pass that is no longer in any score pool', () => {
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

  it('leaves a score-pool duplicate marked', () => {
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

  it('does not treat None (empty / singleton) groups as a pool', () => {
    const update = duplicateStateUpdates({
      poolGroups: [[100], []],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
      ],
      scopedPasses: [
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, isDuplicate: true}),
      ],
    });
    assert.deepEqual(update, {markIds: [], unmarkIds: [2]});
  });

  it('marks song-pool reclears but skips and unmarks pure perfects', () => {
    const update = duplicateStateUpdates({
      poolGroups: [],
      songPoolGroups: [[100, 200, 300]],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100}),
        existingPass({
          id: 3,
          playerId: 10,
          levelId: 300,
          scoreV2: 500,
          accuracy: 1,
          isDuplicate: true,
        }),
      ],
      scopedPasses: [
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100}),
        existingPass({
          id: 3,
          playerId: 10,
          levelId: 300,
          scoreV2: 500,
          accuracy: 1,
          isDuplicate: true,
        }),
      ],
    });
    assert.deepEqual(update, {markIds: [2], unmarkIds: [3]});
  });

  it('keeps marking a lower pure perfect in an explicit score pool', () => {
    const update = duplicateStateUpdates({
      poolGroups: [[100, 200]],
      songPoolGroups: [[300, 400]],
      poolPasses: [
        existingPass({id: 1, playerId: 10, levelId: 100, scoreV2: 7000}),
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, accuracy: 1}),
        existingPass({id: 3, playerId: 10, levelId: 300, scoreV2: 8000}),
        existingPass({id: 4, playerId: 10, levelId: 400, scoreV2: 500, accuracy: 1}),
      ],
      scopedPasses: [
        existingPass({id: 2, playerId: 10, levelId: 200, scoreV2: 1100, accuracy: 1}),
        existingPass({id: 4, playerId: 10, levelId: 400, scoreV2: 500, accuracy: 1}),
      ],
    });
    assert.deepEqual(update, {markIds: [2], unmarkIds: []});
  });
});
