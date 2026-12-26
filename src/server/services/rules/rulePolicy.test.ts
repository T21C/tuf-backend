import assert from 'node:assert/strict';
import test from 'node:test';
import {
  composeActionReason,
  countActivePoints,
  currentBanKey,
  decideThreshold,
  hasWarningStackingLock,
  incidentReasonLine,
  isBuiltinOtherSlug,
  ladderStep,
  otherReasonNeedsExplanation,
  pickLocale,
  resolvePunishment,
  warningWindow,
} from './rulePolicy.js';

const ladder = [1, 3, 6, 12, null];

test('punishment inherits from the group and a rule can override it', () => {
  assert.deepEqual(
    resolvePunishment({punishmentKind: 'warnings', warningPoints: 1}, {punishmentKind: null, warningPoints: null}),
    {kind: 'warnings', warningPoints: 1},
  );
  assert.deepEqual(
    resolvePunishment(
      {punishmentKind: 'warnings', warningPoints: 1},
      {punishmentKind: 'permanent', warningPoints: 9},
    ),
    {kind: 'permanent', warningPoints: 0},
  );
  assert.deepEqual(
    resolvePunishment(
      {punishmentKind: 'warnings', warningPoints: 1},
      {punishmentKind: 'warnings', warningPoints: 4},
    ),
    {kind: 'warnings', warningPoints: 4},
  );
});

test('warning window locks stacking until grace ends and counts ttl from apply', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');
  const window = warningWindow(now, 24, 2);
  assert.equal(window.activatesAt.toISOString(), '2026-01-02T00:00:00.000Z');
  assert.equal(window.expiresAt.toISOString(), '2026-03-01T00:00:00.000Z');
});

test('a recent warning with a future activatesAt is a stacking lock', () => {
  const now = new Date('2026-01-01T12:00:00.000Z');
  assert.equal(hasWarningStackingLock([
    {status: 'active', pointsApplied: 1, activatesAt: '2026-01-02T00:00:00.000Z'},
  ], now), true);
  assert.equal(hasWarningStackingLock([
    {status: 'active', pointsApplied: 1, activatesAt: '2026-01-01T00:00:00.000Z'},
  ], now), false);
  assert.equal(hasWarningStackingLock([
    {status: 'recorded', pointsApplied: 0, activatesAt: '2026-01-02T00:00:00.000Z'},
  ], now), false);
});

test('stacked points ban once and a timed ban queues the next step', () => {
  assert.deepEqual(countActivePoints([
    {status: 'pending', pointsApplied: 4},
    {status: 'active', pointsApplied: 2},
    {status: 'active', pointsApplied: 3},
  ]), 9);
  assert.deepEqual(decideThreshold({
    activePoints: 4,
    cap: 5,
    banCount: 0,
    ladder,
    banState: 'none',
    hasQueuedSanction: false,
  }), {type: 'clear'});
  assert.deepEqual(decideThreshold({
    activePoints: 6,
    cap: 5,
    banCount: 0,
    ladder,
    banState: 'none',
    hasQueuedSanction: false,
  }), {type: 'start', step: 0, months: 1});
  assert.deepEqual(decideThreshold({
    activePoints: 5,
    cap: 5,
    banCount: 1,
    ladder,
    banState: 'timed',
    hasQueuedSanction: false,
  }), {type: 'queue', step: 1, months: 3});
  assert.equal(decideThreshold({
    activePoints: 9,
    cap: 5,
    banCount: 1,
    ladder,
    banState: 'timed',
    hasQueuedSanction: true,
  }).type, 'hold');
  assert.equal(decideThreshold({
    activePoints: 5,
    cap: 5,
    banCount: 0,
    ladder,
    banState: 'permanent',
    hasQueuedSanction: false,
  }).type, 'hold');
});

test('the ladder ends in a permanent ban', () => {
  assert.deepEqual(ladderStep(0, ladder), {step: 0, months: 1});
  assert.deepEqual(ladderStep(3, ladder), {step: 3, months: 12});
  assert.deepEqual(ladderStep(4, ladder), {step: 4, months: null});
  assert.deepEqual(ladderStep(9, ladder), {step: 4, months: null});
});

test('decline text names each rule and keeps a staff note', () => {
  assert.equal(incidentReasonLine('Pausing', 'warnings', 1), 'Pausing (+1 warning)');
  assert.equal(incidentReasonLine('Macro', 'permanent', 0), 'Macro (permanent ban)');
  assert.equal(
    composeActionReason(['Non-Strict Clear (+1 warning)'], 'Fix the video'),
    'Non-Strict Clear (+1 warning)\n\nFix the video',
  );
});

test('other is a decline reason that still needs an explanation', () => {
  assert.equal(isBuiltinOtherSlug('pass-other'), true);
  assert.equal(isBuiltinOtherSlug('level-other'), true);
  assert.equal(isBuiltinOtherSlug('macro'), false);
  assert.equal(otherReasonNeedsExplanation(['pausing'], ''), false);
  assert.equal(otherReasonNeedsExplanation(['pass-other'], '  '), true);
  assert.equal(otherReasonNeedsExplanation(['level-other', 'mischarted'], 'The tiles stop early'), false);
});

test('missing translations fall back to English', () => {
  const rows = [
    {languageCode: 'en', title: 'English'},
    {languageCode: 'jp', title: 'Japanese'},
  ];
  assert.equal(pickLocale(rows, 'jp')?.title, 'Japanese');
  assert.equal(pickLocale(rows, 'kr')?.title, 'English');
  assert.equal(pickLocale(rows, 'us')?.title, 'English');
});

test('current ban key uses the open sanction then until or permanent', () => {
  const now = new Date('2026-06-01T00:00:00.000Z');
  assert.equal(currentBanKey({isBanned: false}, 4, now), null);
  assert.equal(currentBanKey({isBanned: true, bannedUntil: null}, 12, now), 'sanction:12');
  assert.equal(
    currentBanKey({isBanned: true, bannedUntil: '2026-07-01T00:00:00.000Z'}, null, now),
    'until:2026-07-01T00:00:00.000Z',
  );
  assert.equal(currentBanKey({isBanned: true, bannedUntil: null}, null, now), 'permanent');
  assert.equal(
    currentBanKey({isBanned: true, bannedUntil: '2026-01-01T00:00:00.000Z'}, 9, now),
    null,
  );
});
