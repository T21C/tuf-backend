import assert from 'node:assert/strict';
import test from 'node:test';
import {
  autoraterHideBand,
  combinedTierFromAutorater,
  evaluateRatingFlow,
  explicitRequestBand,
  parseAutoraterCombined,
  readStoredCombined,
  resolveCombinedTier,
  type FlowDifficulty,
  type FlowDetail,
} from './ratingFlow.js';

function ladder(): FlowDifficulty[] {
  const rows: FlowDifficulty[] = [];
  let order = 1;
  for (const letter of ['P', 'G', 'U'] as const) {
    for (let n = 1; n <= 20; n += 1) {
      rows.push({ id: order, name: `${letter}${n}`, type: 'PGU', sortOrder: order });
      order += 1;
    }
  }
  rows.push(
    { id: 200, name: 'GQ0 (G1~G4)', type: 'SPECIAL', sortOrder: 200 },
    { id: 201, name: 'GQ4 (G17~G20)', type: 'SPECIAL', sortOrder: 201 },
    { id: 202, name: 'UQ0 (U1~U4)', type: 'SPECIAL', sortOrder: 202 },
    { id: 206, name: 'UQ1 (U5~U8)', type: 'SPECIAL', sortOrder: 206 },
    { id: 207, name: 'UQ2 (U9~U12)', type: 'SPECIAL', sortOrder: 207 },
    { id: 203, name: 'Impossible', type: 'SPECIAL', sortOrder: 300 },
    { id: 204, name: 'Censored', type: 'SPECIAL', sortOrder: 301 },
    { id: 205, name: 'Unranked', type: 'SPECIAL', sortOrder: 0 },
  );
  return rows;
}

const difficulties = ladder();

function detail(id: number, rating: string): FlowDetail {
  return { id, userId: `user-${id}`, rating, isCommunityRating: false };
}

function evaluate(overrides: Partial<Parameters<typeof evaluateRatingFlow>[0]>) {
  return evaluateRatingFlow({
    diffId: 0,
    diffName: 'Unranked',
    clears: 0,
    rerateNum: '',
    isDiscordVote: false,
    combinedTier: null,
    details: [],
    autoraterUserId: 'autorater',
    tags: [],
    manuallyBlocked: false,
    difficulties,
    ...overrides,
  });
}

test('explicitRequestBand ignores text that is not a rating', () => {
  assert.equal(explicitRequestBand('cleared'), null);
  assert.equal(explicitRequestBand('P12'), 'P');
  assert.equal(explicitRequestBand('vote U1'), 'U');
  assert.equal(explicitRequestBand('GQ0'), 'G');
});

test('P0 AutoRater results keep their tier and use the P card and filter band', () => {
  const rating = 'P0 (P0, P0, P0, P0)';
  assert.equal(combinedTierFromAutorater(rating), 'P0');
  assert.equal(autoraterHideBand(rating), 'P');
  assert.equal(autoraterHideBand('P0'), 'P');
  assert.equal(evaluate({combinedTier: rating}).cardBand, 'P');
  for (const invalid of ['G0', 'U0', 'P00', 'P21']) {
    assert.equal(autoraterHideBand(invalid), null);
  }
});

test('parseAutoraterCombined reads an AutoRater V2 rating result', () => {
  const parsed = parseAutoraterCombined({
    tufid: 17158,
    rating_result: 'U7 high (U8, U7, U6, U7)',
    avg: 'U7 high',
    rr: 'U8',
    v2: 'U7',
    v21: 'U6',
    v22: 'U7',
  });
  assert.equal(parsed?.tier, 'U7');
  assert.equal(parsed?.rule, 'U7 high');
  assert.deepEqual(parsed?.used, ['U8', 'U7', 'U6', 'U7']);
  assert.equal(parsed?.value, null);
});

test('parseAutoraterCombined reads the embed combined tier', () => {
  const parsed = parseAutoraterCombined({
    rating: {
      model_fingerprint: 'abc',
      result: {
        combined: { tier: 'G17', value: 37.3925, used: ['rr', 'v22'], rule: 'average of 2 raters' },
        rr: { tier: 'G11', range: ['G11', 'U1'] },
      },
    },
  });
  assert.equal(parsed?.tier, 'G17');
  assert.equal(parsed?.value, 37.3925);
  assert.deepEqual(parsed?.used, ['rr', 'v22']);
  assert.equal(parsed?.modelFingerprint, 'abc');
});

test('parseAutoraterCombined reads the three-model compact result', () => {
  const parsed = parseAutoraterCombined({avg: 'U7 high', rr: 'U8', v2: 'U7', v21: 'U6',
    rating_result: 'U7 high (U8, U7, U6)'});
  assert.equal(parsed?.tier, 'U7');
  assert.deepEqual(parsed?.used, ['U8', 'U7', 'U6']);
});

test('parseAutoraterCombined uses the declared model order even when legacy labels are present', () => {
  const payload = {avg: 'U7 high', rating_result: 'U7 high (U8, U6)',
    models: [{id: 'z', tier: 'U8'}, {id: 'a', tier: 'U6'}], rr: 'P1', v2: 'G1', v21: 'U1'};
  const parsed = parseAutoraterCombined(payload);
  assert.equal(parsed?.tier, 'U7');
  assert.deepEqual(parsed?.used, ['U8', 'U6']);
  assert.equal(parseAutoraterCombined({...payload, models: null}), null);
  assert.equal(parseAutoraterCombined({...payload, models: [...payload.models].reverse()}), null);
});

test('historical vote-only snapshots keep their tier, including plain ladder ratings', () => {
  for (const rating_result of ['U7', 'U7 high (U8, U7, U6, U7)']) {
    assert.equal(readStoredCombined({rating_result})?.tier, 'U7');
    assert.deepEqual(readStoredCombined({rating_result})?.used, []);
    assert.equal(parseAutoraterCombined({rating_result, models: []}), null);
    assert.equal(parseAutoraterCombined({rating_result, rr: 'U8'}), null);
  }
});

test('stored combined snapshots use the same parser for objects and JSON strings', () => {
  const current = {avg: 'P2', rating_result: 'P2 (P1, P3)', models: [{id: 'a', tier: 'P1'}, {id: 'b', tier: 'P3'}]};
  const legacy = {avg: 'U7 high', rating_result: 'U7 high (U8, U7, U6, U7)', rr: 'U8', v2: 'U7', v21: 'U6', v22: 'U7'};
  for (const vote of [current, legacy]) {
    assert.deepEqual(readStoredCombined(JSON.stringify(vote)), parseAutoraterCombined(vote));
    assert.deepEqual(readStoredCombined(vote), parseAutoraterCombined(vote));
  }
  const summary = {tier: 'G17', value: 37.39, used: ['rr'], rule: 'mean', modelFingerprint: 'old'};
  assert.deepEqual(readStoredCombined(summary), summary);
  assert.deepEqual(readStoredCombined(JSON.stringify(summary)), summary);
  const malformed = {...current, models: null, tier: 'P2'};
  assert.equal(readStoredCombined(malformed), null);
  assert.equal(readStoredCombined(JSON.stringify(malformed)), null);
  assert.equal(readStoredCombined('{'), null);
});

test('resolveCombinedTier uses the saved AutoRater display string', () => {
  assert.equal(combinedTierFromAutorater('P12 low (P12, P11, P12, P13)'), 'P12');
  assert.equal(combinedTierFromAutorater('Impossible (Impossible, Impossible, Impossible, Impossible)'), 'Impossible');
  assert.equal(combinedTierFromAutorater('not a rating'), null);
  assert.equal(resolveCombinedTier([
    { id: 2, userId: 'human', rating: 'P11', isCommunityRating: false },
    { id: 1, userId: 'autorater', rating: 'P12 mid (P11, P12, P12, P13)', isCommunityRating: false },
  ], 'autorater', null), 'P12');
});

test('flow 1 uses the V2 AVG tier from the display string', () => {
  const decision = evaluate({
    combinedTier: 'P12 mid (P11, P12, P12, P13)',
    details: [detail(1, 'P12')],
  });
  assert.equal(decision.flow, 1);
  assert.equal(decision.cardBand, 'P');
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'rater');
  assert.equal(decision.suggestedDiffName, 'P12');
});

test('flow 1 exact P match is settlable by a rater', () => {
  const decision = evaluate({
    combinedTier: 'P12',
    details: [detail(1, 'P12')],
  });
  assert.equal(decision.flow, 1);
  assert.equal(decision.cardBand, 'P');
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'rater');
  assert.equal(decision.suggestedDiffName, 'P12');
  assert.equal(decision.showRankable, true);
});

test('flow 1 P off by one waits, then a second vote between is admin settle', () => {
  const waiting = evaluate({
    combinedTier: 'P12',
    details: [detail(1, 'P11')],
  });
  assert.equal(waiting.rankState, 'waiting');
  assert.equal(waiting.settleActor, null);

  const ready = evaluate({
    combinedTier: 'P12',
    details: [detail(1, 'P11'), detail(2, 'P12')],
  });
  assert.equal(ready.rankState, 'rankable');
  assert.equal(ready.settleActor, 'admin');
  assert.equal(ready.suggestedDiffName, 'P12');

  const outside = evaluate({
    combinedTier: 'P12',
    details: [detail(1, 'P11'), detail(2, 'P10')],
  });
  assert.equal(outside.rankState, 'ratingOff');
  assert.equal(outside.showRatingOff, true);
  assert.equal(outside.showRankable, false);
});

test('P20 to G1 is one ladder step', () => {
  const decision = evaluate({
    combinedTier: 'P20',
    details: [detail(1, 'G1')],
  });
  assert.equal(decision.flow, 1);
  assert.equal(decision.rankState, 'waiting');
});

test('flow 1 high or low lets a rater settle one step in that direction', () => {
  const high = evaluate({
    combinedTier: 'P1 high (P1, P2, P1, P1)',
    details: [detail(1, 'P2')],
  });
  assert.equal(high.flow, 1);
  assert.equal(high.rankState, 'rankable');
  assert.equal(high.settleActor, 'rater');
  assert.equal(high.suggestedDiffName, 'P2');
  assert.equal(high.showRankable, true);

  const low = evaluate({
    combinedTier: 'P12 low (P12, P11, P12, P12)',
    details: [detail(1, 'P11')],
  });
  assert.equal(low.rankState, 'rankable');
  assert.equal(low.settleActor, 'rater');
  assert.equal(low.suggestedDiffName, 'P11');

  const wrongWay = evaluate({
    combinedTier: 'P12 high (P12, P13, P12, P12)',
    details: [detail(1, 'P11')],
  });
  assert.equal(wrongWay.rankState, 'waiting');
  assert.equal(wrongWay.showRankable, false);
});

test('flow 1 U high lets a rater settle the next Q bucket', () => {
  const decision = evaluate({
    combinedTier: 'U8 high (U8, U9, U8, U8)',
    details: [detail(1, 'UQ2')],
  });
  assert.equal(decision.flow, 1);
  assert.equal(decision.cardBand, 'U');
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'rater');
  assert.equal(decision.suggestedDiffName, 'UQ2 (U9~U12)');
  assert.equal(decision.showRankable, true);

  const sameBucket = evaluate({
    combinedTier: 'U8 high (U8, U9, U8, U8)',
    details: [detail(1, 'U7')],
  });
  assert.equal(sameBucket.suggestedDiffName, 'UQ1 (U5~U8)');
  assert.equal(sameBucket.settleActor, 'rater');
});

test('flow 1 G agreement settles the Q bucket', () => {
  const decision = evaluate({
    combinedTier: 'G17',
    details: [detail(1, 'G18')],
  });
  assert.equal(decision.flow, 1);
  assert.equal(decision.cardBand, 'G');
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'rater');
  assert.equal(decision.suggestedDiffName, 'GQ4 (G17~G20)');
});

test('cleared unranked G moves to flow 2', () => {
  const decision = evaluate({
    clears: 1,
    combinedTier: 'G17',
    details: [detail(1, 'G17'), detail(2, 'G18')],
  });
  assert.equal(decision.flow, 2);
  assert.equal(decision.cardBand, 'G');
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'admin');
  assert.equal(decision.showRankable, false);
  assert.equal(decision.autoRankDisabled, false);
});

test('UQ tiers, discord votes, and cleared U rerates are flow 3', () => {
  for (let tier = 0; tier <= 4; tier += 1) {
    assert.equal(evaluate({ diffId: 8, diffName: `UQ${tier} (U1~U4)`, combinedTier: 'U2' }).flow, 3);
  }
  assert.equal(evaluate({ isDiscordVote: true, rerateNum: 'U12', diffId: 40, diffName: 'U5' }).flow, 3);
  assert.equal(evaluate({ diffId: 40, diffName: 'G12', rerateNum: 'U8', clears: 1 }).flow, 3);
  assert.equal(evaluate({ diffId: 45, diffName: 'U5', rerateNum: 'U8', clears: 1 }).flow, 3);
});

test('uncleared rerate requests are flow 1', () => {
  assert.equal(evaluate({ diffId: 12, diffName: 'P8', rerateNum: 'P10' }).flow, 1);
  assert.equal(evaluate({ diffId: 40, diffName: 'G12', rerateNum: 'G14' }).flow, 1);
  assert.equal(evaluate({ diffId: 40, diffName: 'G12', rerateNum: 'U8' }).flow, 1);
  assert.equal(evaluate({ diffId: 45, diffName: 'U5', rerateNum: 'U8' }).flow, 1);
  assert.equal(evaluate({ diffId: 45, diffName: 'U5', rerateNum: 'U12~U14' }).flow, 1);
  assert.equal(evaluate({ diffId: 45, diffName: 'U5' }).flow, 2);
});

test('GQ tiers, Qq, and a cleared P rerate are flow 2', () => {
  for (let tier = 0; tier <= 4; tier += 1) {
    assert.equal(evaluate({ diffId: 4, diffName: `GQ${tier} (G1~G4)`, clears: 1 }).flow, 2);
  }
  assert.equal(evaluate({ diffId: 9, diffName: 'Qq', clears: 1 }).flow, 2);
  assert.equal(evaluate({ diffId: 12, diffName: 'P8', rerateNum: 'P10', clears: 1 }).flow, 2);
});

test('one manager Censored blocks auto rank and a community Censored does not', () => {
  const manager = evaluate({
    combinedTier: 'P12',
    details: [
      detail(1, 'P12'),
      { id: 2, userId: 'user-2', rating: 'Censored', isCommunityRating: false },
    ],
  });
  assert.equal(manager.cardBand, 'P');
  assert.equal(manager.autoRankDisabled, true);
  assert.equal(manager.settleActor, 'admin');
  assert.equal(manager.showRankable, false);

  const community = evaluate({
    combinedTier: 'P12',
    details: [
      detail(1, 'P12'),
      { id: 2, userId: 'user-2', rating: 'Censored', isCommunityRating: true },
    ],
  });
  assert.equal(community.autoRankDisabled, false);
  assert.equal(community.settleActor, 'rater');
});

test('an Impossible model blocks auto rank and colors the card', () => {
  for (const vote of ['P12 mid (Impossible)', 'P12 mid (P12, P11, Impossible)',
    'P12 mid (P12, P11, P12, Impossible)', 'P12 mid (P12, P11, P12, P13, Impossible)']) {
    const decision = evaluate({combinedTier: vote, details: [detail(1, 'P12')]});
    assert.equal(decision.flow, 1);
    assert.equal(decision.cardBand, 'Impossible');
    assert.equal(decision.autoRankDisabled, true);
    assert.equal(decision.rankState, 'rankable');
    assert.equal(decision.settleActor, 'admin');
    assert.equal(decision.showRankable, false);
    assert.equal(autoraterHideBand(vote), 'P');
  }
  assert.equal(autoraterHideBand('U7 high (U8, U7, U6, U7)'), 'U');
  assert.equal(autoraterHideBand(null), null);
});

test('flow 2 color follows the AutoRater estimate', () => {
  const decision = evaluate({
    diffId: 12,
    diffName: 'P8',
    rerateNum: 'P10',
    clears: 1,
    combinedTier: 'G17 high (G17, Impossible, G16, G18)',
    details: [
      detail(1, 'P12'),
      detail(2, 'P13'),
      { id: 3, userId: 'autorater', rating: 'P1', isCommunityRating: false },
    ],
  });
  assert.equal(decision.flow, 2);
  assert.equal(decision.cardBand, 'G');
  assert.equal(decision.autoRankDisabled, false);
  assert.equal(decision.showRankable, false);
  assert.equal(decision.indicators.judgementLimit, false);

  const none = evaluate({
    diffId: 12,
    diffName: 'P8',
    rerateNum: 'P10',
    clears: 1,
    details: [detail(1, 'P12'), detail(2, 'G17')],
  });
  assert.equal(none.cardBand, null);

  const impossibleAvg = evaluate({
    diffId: 12,
    diffName: 'P8',
    rerateNum: 'P10',
    clears: 1,
    combinedTier: 'Impossible (Impossible, Impossible, Impossible, Impossible)',
    details: [detail(1, 'P12')],
  });
  assert.equal(impossibleAvg.cardBand, 'Impossible');
});

test('flow 3 stays manual even with an auto-rank tag', () => {
  const decision = evaluate({
    diffId: 8,
    diffName: 'UQ0 (U1~U4)',
    combinedTier: 'U2',
    details: [detail(1, 'U2')],
    tags: [{ name: 'Judgement Limit' }],
  });
  assert.equal(decision.flow, 3);
  assert.equal(decision.autoRankDisabled, false);
  assert.equal(decision.showRankable, false);
  assert.equal(decision.indicators.judgementLimit, false);
  assert.equal(decision.settleActor, null);
});

test('Impossible and Censored human votes disable rater settle without recoloring', () => {
  const decision = evaluate({
    combinedTier: 'P12',
    details: [detail(1, 'P12'), detail(2, 'Impossible')],
  });
  assert.equal(decision.cardBand, 'P');
  assert.equal(decision.autoRankDisabled, true);
  assert.equal(decision.settleActor, 'admin');
  assert.equal(decision.showRankable, false);
});

test('judgement and key limit tags disable auto rank', () => {
  const decision = evaluate({
    combinedTier: 'P4',
    details: [detail(1, 'P4')],
    tags: [{ name: 'Judgement Limit' }, { name: '4 Key Limit' }],
  });
  assert.equal(decision.autoRankDisabled, true);
  assert.equal(decision.indicators.judgementLimit, true);
  assert.equal(decision.indicators.keyLimit, true);
  assert.equal(decision.settleActor, 'admin');
});

test('a rater block keeps the card manual', () => {
  const decision = evaluate({
    combinedTier: 'G17',
    details: [detail(1, 'G18')],
    manuallyBlocked: true,
  });
  assert.equal(decision.rankState, 'rankable');
  assert.equal(decision.settleActor, 'admin');
  assert.equal(decision.showRankable, false);
});
