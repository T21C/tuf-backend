import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateBadge, type ChartFact, type OwnerInput, type PassFact, type WorldPass } from './evaluate.js';
import { planCollectionExpression } from './collectionExpr.js';
import { emptyJudgements } from './judgement.js';
import { applyGrant } from './grant.js';
import { normalizeDefinition } from './params.js';
import { parseValueExpr } from './valueExpr.js';
import { boundedCoverageScope, computeRollups, planValueSource, unionDemands } from './planExpr.js';
import { prepareOwnerDifficultyCounts } from './difficultyCoverage.js';

function pass(partial: Partial<PassFact> & Pick<PassFact, 'id' | 'levelId'>): PassFact {
  return {
    playerId: 7,
    speed: 1,
    keyCount: null,
    vidUploadTime: '2024-06-01T00:00:00.000Z',
    uploadTimeKnown: true,
    createdAt: '2024-06-01T00:00:00.000Z',
    accuracy: 0.99,
    scoreV2: 100,
    isWorldsFirst: false,
    isWorldsFirstPP: false,
    isXPerfectMode: false,
    ancient: false,
    judgements: emptyJudgements(),
    difficultyAtName: 'G10',
    difficultyNowName: 'G10',
    difficultySource: 'history',
    durationMs: null,
    ...partial,
  };
}

function chart(id: number, diffName = 'G10'): ChartFact {
  return {
    id,
    diffName,
    songId: id,
    song: null,
    artistIds: [],
    durationMs: null,
    curationNames: [],
    charterIds: [],
    vfxerIds: [],
    clears: 0,
    isReference: false,
    curationCounts: true,
  };
}

function owner(partial: Partial<OwnerInput> = {}): OwnerInput {
  return {
    ownerId: 7,
    userId: null,
    passes: [],
    charts: [],
    links: {},
    sets: {},
    packLevels: {},
    reviews: [],
    ratings: [],
    world: [],
    frozenIds: null,
    since: null,
    ...partial,
  };
}

function valueBadge(expression: string, extra: Record<string, unknown> = {}) {
  const normalized = normalizeDefinition({
    audience: 'player',
    slug: 'value-badge',
    name: 'Value badge',
    reducer: 'value',
    grant: 'live',
    identity: 'level',
    backfill: 'now',
    curve: { start: 1, step: 1, round: 'none', direction: 'up' },
    params: { expression },
    ...extra,
  });
  assert.equal(normalized.ok, true, normalized.ok ? '' : normalized.errors.join('; '));
  if (!normalized.ok) throw new Error('normalize failed');
  return { ...normalized.value, id: 1 };
}

test('indexed chart and pack collection terms match the interpreter, including raw credit and proof order', () => {
  const charts = [1, 2, 3, 4].map(id => ({
    ...chart(id), isReference: id <= 2, curationNames: id <= 3 ? ['special'] : [], curationCounts: id !== 3,
  }));
  const passes = [3, 2, 1, 1, 4].map((levelId, i) => pass({
    id: 20 - i, levelId, createdAt: i === 2 ? '2023-05-01' : '2025-05-01',
  }));
  const input = owner({ charts, passes, packLevels: { 12: [4, 2, 2, 999] }, since: '2024-01-01' });
  for (const shape of ['reference', 'curation', 'pack']) {
    const pred = (v: string) => shape === 'reference' ? `${v}.reference == true` : `${v}.curation.includes("special")`;
    const pool = shape === 'pack' ? 'pack()' : `levels.filter(x => ${pred('x')})`;
    const member = `r => clears.some(p => p.levelId == ${shape === 'pack' ? 'r' : 'r.levelId'})`;
    const progress = shape === 'pack' ? `count(${pool}.filter(${member}))` : `count(clears.filter(x => ${pred('x')}))`;
    const formula = (zero: string) => `result(count(${pool}) > 0 && ${pool}.every(${member}) ? 2 : 0, ${progress}, ${zero}, count(${pool}))`;
    const fast = formula('0');
    // The interpreter's count over an empty literal list is zero and has no proof IDs.
    const slow = formula('count([])');
    const fastAst = parseValueExpr(fast);
    const slowAst = parseValueExpr(slow);
    assert.ok(fastAst.ok && planCollectionExpression(fastAst.ast));
    assert.ok(slowAst.ok && !planCollectionExpression(slowAst.ast));
    for (const raw of [input, { ...input, frozenIds: [1, 3, 3] }, { ...input, passes: [] }, owner()]) {
      for (const backfill of ['now', 'forward']) {
        const opts = { backfill, grant: 'resetOnGrowth', params: { expression: fast, packId: 12 } };
        const def = valueBadge(fast, opts);
        const expected = evaluateBadge({ ...def, params: { ...def.params, expression: slow } }, raw);
        const actual = evaluateBadge(def, raw);
        assert.deepEqual(actual, expected, `${shape} / ${backfill}`);
        if (raw === input && backfill === 'now') {
          assert.equal(actual.tier, 2);
          assert.equal(actual.credit, shape === 'curation' ? 4 : 3);
          const proofs = shape === 'pack' ? [] : shape === 'curation' ? [20, 19, 18, 17] : [19, 18, 17];
          assert.deepEqual(actual.provingPassIds, proofs);
        }
      }
    }
  }
});

test('collection plans keep short-circuit proofs and reject mixed targets and shadowed variables', () => {
  const source = 'result(0, false ? count(clears.filter(p => p.reference == true)) : count(levels.filter(l => l.reference == true)), 0, 1)';
  const def = valueBadge(source);
  const input = owner({ charts: [{ ...chart(1), isReference: true }], passes: [pass({ id: 2, levelId: 1 })] });
  assert.deepEqual(evaluateBadge(def, input).provingPassIds, []);
  for (const expression of [
    'count(levels.filter(l => l.reference == true)) + count(clears.filter(p => p.curation.includes("other")))',
    'pack().every(clears => clears.some(p => p.levelId == clears))',
    'levels.filter(l => l.reference == true).every(p => clears.some(p => p.levelId == p.levelId))',
    'count(levels.filter(l => l.reference == true)) + count(clears)',
  ]) {
    const parsed = parseValueExpr(expression);
    assert.ok(parsed.ok);
    assert.equal(planCollectionExpression(parsed.ast), null);
  }
});

test('equivalent predicates share target collections and a single clear index per owner', () => {
  let reads = 0;
  const charts = [{ ...chart(1), get isReference() { reads++; return true; } }, chart(2)];
  let passReads = 0;
  function countedPass(id: number, levelId: number) {
    return { ...pass({ id, levelId }), get id() { passReads++; return id; } };
  }
  const input = owner({ charts, passes: [countedPass(10, 1), countedPass(11, 2)] });
  const formulas = [
    'levels.filter(l => l.reference).every(l => clears.some(p => l.levelId === p.levelId))',
    'count(levels.filter(l => true === l.reference).filter(l => clears.some(p => p.levelId == l.levelId)))',
    'pack().every(id => clears.some(p => id === p.levelId))',
  ];
  for (const expression of formulas) {
    const parsed = parseValueExpr(expression);
    assert.ok(parsed.ok && planCollectionExpression(parsed.ast));
    const def = valueBadge(expression, { params: { expression, packId: 1 } });
    assert.equal(evaluateBadge(def, { ...input, packLevels: { 1: [2] } }).tier, 1);
  }
  assert.equal(reads, 1);
  assert.equal(passReads, 2);
  assert.equal(evaluateBadge(valueBadge(formulas[0]), owner({ charts })).tier, 0);
});

test('a value expression can require 75% of one difficulty', () => {
  const expression = 'result(difficulty("G10").total >= 8 && difficulty("G10").ratio >= 0.75 ? 1 : 0, difficulty("G10").cleared, 0, difficulty("G10").total)';
  const def = valueBadge(expression);
  const charts = Array.from({ length: 8 }, (_, index) => chart(index + 1));
  const six = evaluateBadge(def, owner({
    charts,
    passes: charts.slice(0, 6).map((item) => pass({ id: item.id, levelId: item.id })),
  }));
  const five = evaluateBadge(def, owner({
    charts,
    passes: charts.slice(0, 5).map((item) => pass({ id: item.id, levelId: item.id })),
  }));
  const tooFew = evaluateBadge(def, owner({
    charts: charts.slice(0, 7),
    passes: charts.slice(0, 7).map((item) => pass({ id: item.id, levelId: item.id })),
  }));
  assert.equal(six.tier, 1);
  assert.equal(six.credit, 6);
  assert.equal(five.tier, 0);
  assert.equal(tooFew.tier, 0);
});

test('difficulty stats ignore other difficulties and reuse one chart index', () => {
  const expression = 'result(difficulty("U6").total >= 8 && difficulty("U6").ratio >= 0.75 ? 1 : 0, difficulty("U6").cleared, 0, difficulty("U6").total)';
  const def = valueBadge(expression);
  const u6 = Array.from({ length: 8 }, (_, index) => chart(index + 1, 'U6'));
  const other = Array.from({ length: 40 }, (_, index) => chart(100 + index, index % 2 ? 'G10' : 'U7'));
  const result = evaluateBadge(def, owner({
    charts: [...other, ...u6],
    passes: u6.slice(0, 6).map((item) => pass({ id: item.id, levelId: item.id })),
  }));
  assert.equal(result.tier, 1);
  assert.equal(result.credit, 6);
  assert.equal(result.barTo, 8);
});

test('difficulty identities collapse chart subgroups', () => {
  const expression = 'result(1, difficulty("U6").cleared, 0, difficulty("U6").total)';
  const def = valueBadge(expression, { identity: 'chartSubgroup', grant: 'persistSnapshot' });
  const result = evaluateBadge(def, owner({
    charts: [chart(10, 'U6'), chart(11, 'U6'), chart(12, 'U6')],
    links: {
      10: { groupId: 1, chartSubgroup: 2, vfxSubgroup: null },
      11: { groupId: 1, chartSubgroup: 2, vfxSubgroup: null },
    },
    passes: [pass({ id: 1, levelId: 10 })],
  }));
  assert.equal(result.credit, 1);
  assert.equal(result.barTo, 2);
  assert.deepEqual(result.snapshotIds?.slice().sort((a, b) => a - b), [10, 11, 12]);
});

test('frozen difficulty snapshots keep the original chart set', () => {
  const expression = 'result(difficulty("U6").total >= 8 && difficulty("U6").ratio >= 0.75 ? 1 : 0, difficulty("U6").cleared, 0, difficulty("U6").total)';
  const def = valueBadge(expression, { grant: 'persistSnapshot' });
  const original = Array.from({ length: 8 }, (_, index) => chart(index + 1, 'U6'));
  const later = [...original, chart(9, 'U6'), chart(10, 'U6')];
  const result = evaluateBadge(def, owner({
    charts: later,
    passes: original.slice(0, 6).map((item) => pass({ id: item.id, levelId: item.id })),
    frozenIds: original.map((item) => item.id),
  }));
  assert.equal(result.tier, 1);
  assert.equal(result.credit, 6);
  assert.equal(result.barTo, 8);
});

function collectionBadge(label: string, ratio: number, backfill = 'now') {
  const coverage = `difficulty("${label}", 1200000)`;
  return valueBadge(
    `result(${coverage}.ratio >= ${ratio} && ${coverage}.total > 7 ? 1 : 0, ${coverage}.cleared, 0, ${coverage}.total)`,
    { identity: 'chartSubgroup', grant: 'persistSnapshot', backfill },
  );
}

test('bounded snapshots freeze required charts while short linked clears continue to prove their identities', () => {
  const required = Array.from({ length: 8 }, (_, i) => ({ ...chart(i + 1, 'Example0'), durationMs: 90_000 }));
  const sibling = { ...chart(20, 'G1'), durationMs: 100_000 };
  const tooLong = { ...chart(21, 'G1'), durationMs: 1_200_000 };
  const group = { groupId: 5, chartSubgroup: 3, vfxSubgroup: null };
  const initial = owner({
    charts: [...required, sibling, tooLong],
    links: { 1: group, 20: group, 21: group },
    since: '2024-01-01T00:00:00Z',
    passes: [...required.slice(1), sibling].map(({ id }) => pass({ id, levelId: id })),
  });
  for (const backfill of ['now', 'forward']) {
    const def = collectionBadge('Example0', 1, backfill);
    const live = evaluateBadge(def, initial);
    assert.deepEqual([live.tier, live.credit, live.barTo], [1, 8, 8]);
    assert.deepEqual(live.snapshotIds, required.map(({ id }) => id));
    const frozen = { ...initial, frozenIds: live.snapshotIds };
    const again = evaluateBadge(def, frozen);
    assert.deepEqual([again.tier, again.credit, again.barTo, again.snapshotIds], [1, 8, 8, live.snapshotIds]);

    const newcomer = { ...chart(22, 'Example0'), durationMs: 10_000 };
    const grown = { ...frozen, charts: [...frozen.charts, newcomer], passes: [
      ...initial.passes.filter((p) => p.levelId !== sibling.id),
      pass({ id: 21, levelId: tooLong.id }), pass({ id: 22, levelId: newcomer.id }),
    ] };
    const unrelated = evaluateBadge(def, grown);
    assert.deepEqual([unrelated.tier, unrelated.credit, unrelated.barTo], [0, 7, 8]);
    const linked = evaluateBadge(def, { ...grown, links: { ...grown.links, 22: group } });
    assert.deepEqual([linked.tier, linked.credit, linked.barTo], [1, 8, 8]);
    const rerated = evaluateBadge(def, { ...frozen, charts: [...required, { ...sibling, diffName: 'Example0' }], links: {} });
    assert.deepEqual([rerated.tier, rerated.credit, rerated.barTo], [0, 7, 8]);
  }
});

test('coverage rules use eligible chart identities for the minimum, percentage and progress', () => {
  const partial = collectionBadge('Example0', 0.7);
  const all = collectionBadge('Example0', 1);
  const charts = [1, 2, 3, 4, 5, 6, 7, 1199999, 1199999, 1200000, 1200001, null, 0]
    .map((durationMs, i) => ({ ...chart(i + 1, 'Example0'), durationMs }));
  const links = { 8: { groupId: 7, chartSubgroup: 2, vfxSubgroup: null }, 9: { groupId: 7, chartSubgroup: 2, vfxSubgroup: null } };
  const passed = (ids: number[]) => ids.map((levelId, id) => pass({ levelId, id }));
  const input = owner({ charts, links, passes: passed([1, 1, 2, 3, 4, 5, 10, 11, 12, 13]) });
  const below = evaluateBadge(partial, input);
  assert.deepEqual([below.tier, below.credit, below.barTo], [0, 5, 8]);
  const six = { ...input, passes: [...input.passes, ...passed([6])] };
  assert.equal(evaluateBadge(partial, six).tier, 1);
  assert.equal(evaluateBadge(all, six).tier, 0);
  const eight = { ...six, passes: [...six.passes, ...passed([7, 9])] };
  assert.equal(evaluateBadge(all, eight).tier, 1);
  const seven = { ...eight, charts: charts.filter(item => item.id !== 7) };
  assert.equal(evaluateBadge(partial, seven).tier, 0);
  assert.equal(evaluateBadge(all, seven).tier, 0);
  assert.deepEqual(evaluateBadge(all, eight).snapshotIds, charts.slice(0, 9).map(item => item.id));
});

test('forward and frozen rules apply their own pass window even with unbounded counts prepared', () => {
  const def = collectionBadge('Example20', 1, 'forward');
  const charts = Array.from({ length: 10 }, (_, i) => ({ ...chart(i + 1, 'Example20'), durationMs: i === 9 ? 1200000 : 90000 }));
  const passes = charts.map(item => pass({ id: item.id, levelId: item.id,
    createdAt: item.id === 1 ? '2024-01-01T00:00:00Z' : '2024-03-01T00:00:00Z' }));
  const links = {};
  const input = owner({ charts, links, passes, since: '2024-02-01T00:00:00Z',
    difficultyCounts: prepareOwnerDifficultyCounts(charts, links, passes, ['chartSubgroup']) });
  const forward = evaluateBadge(def, input);
  assert.deepEqual([forward.tier, forward.credit, forward.barTo], [0, 8, 9]);
  const frozen = evaluateBadge(def, { ...input, frozenIds: [2, 3, 4, 5, 6, 7, 8, 9, 10] });
  assert.deepEqual([frozen.tier, frozen.credit, frozen.barTo, frozen.snapshotIds], [1, 8, 8, [2, 3, 4, 5, 6, 7, 8, 9]]);
});

test('paired synthetic definitions share their bounded slots and one pass filter per publication cutoff', () => {
  const visits = { charts: 0, passes: 0, forwardWindows: 0 };
  function tracked<T>(rows: T[], kind: 'charts' | 'passes'): T[] {
    return new Proxy(rows, { get(target, property, receiver) {
      if (property === Symbol.iterator) visits[kind]++;
      if (kind === 'passes' && property === 'filter') visits.forwardWindows++;
      return Reflect.get(target, property, receiver);
    } });
  }
  const charts = tracked(Array.from({ length: 210 }, (_, id) => ({
    ...chart(id, `Example${id % 21}`), durationMs: id >= 168 ? 1200000 : 60000,
  })), 'charts');
  const passes = tracked(Array.from({ length: 126 }, (_, id) => pass({ id, levelId: id })), 'passes');
  const defs = Array.from({ length: 21 }, (_, i) => [
    collectionBadge(`Example${i}`, 0.7), collectionBadge(`Example${i}`, 1, i < 8 ? 'forward' : 'now'),
  ]).flat();
  assert.equal(boundedCoverageScope(defs)?.labels.length, 21);
  const demands = unionDemands(defs.map(def => planValueSource(def.params.expression!, def.identity)));
  assert.equal(demands.length, 21);
  const input = owner({ passes, charts, since: '2024-05-01T00:00:00Z' });
  input.rollups = computeRollups(input, demands);
  for (const [i, def] of defs.entries()) {
    const result = evaluateBadge(def, input);
    assert.deepEqual([result.tier, result.credit, result.barTo], [i % 2 === 0 ? 1 : 0, 6, 8]);
  }
  assert.deepEqual(visits, { charts: 1, passes: 1, forwardWindows: 1 });
});

test('bounded and unbounded difficulty counts stay distinct in both planner and interpreter', () => {
  const input = owner({ charts: [{ ...chart(1, 'Example0'), durationMs: 25 }, { ...chart(2, 'Example0'), durationMs: 50 }] });
  const expression = 'difficulty("Example0", 40).total + difficulty("Example0").total + difficulty("Example0", 20).total';
  assert.equal(evaluateBadge(valueBadge(expression), input).credit, 3);
  assert.equal(evaluateBadge(valueBadge(expression, { backfill: 'forward' }), input).credit, 3);
  assert.equal(boundedCoverageScope([valueBadge(expression)]), undefined);
  assert.equal(boundedCoverageScope([collectionBadge('Example0', 1), valueBadge('count(clears)')]), undefined);
  for (const limit of ['null', '0', '-1', '4.5', '"1200000"']) {
    assert.equal(parseValueExpr(`difficulty("Example0", ${limit})`).ok, false);
  }
  assert.equal(parseValueExpr('sum([1], difficulty => difficulty(1, 0))').ok, true);
});

test('sequence and consecutive walk clears in upload order', () => {
  const charts = [chart(10), chart(11), chart(12)];
  const passes = [
    pass({ id: 1, levelId: 10, vidUploadTime: '2024-01-01T00:00:00.000Z' }),
    pass({ id: 2, levelId: 99, vidUploadTime: '2024-01-02T00:00:00.000Z' }),
    pass({ id: 3, levelId: 11, vidUploadTime: '2024-01-03T00:00:00.000Z' }),
    pass({ id: 4, levelId: 12, vidUploadTime: '2024-01-04T00:00:00.000Z' }),
  ];
  const input = owner({ charts, passes });
  const loose = evaluateBadge(valueBadge('curve(sequence([10, 11, 12]), 3, 1)'), input);
  const strict = evaluateBadge(valueBadge('curve(consecutive([10, 11, 12]), 3, 1)'), input);
  assert.equal(loose.credit, 3);
  assert.equal(loose.tier, 1);
  assert.equal(strict.credit, 1);
  assert.equal(strict.tier, 0);
});

test('curve end is optional and caps the max tier', () => {
  const open = evaluateBadge(valueBadge('curve(90, 10, 20)'), owner());
  assert.equal(open.tier, 5);
  const capped = evaluateBadge(valueBadge('curve(90, 10, 20, 2)'), owner());
  assert.equal(capped.tier, 2);
  assert.equal(capped.credit, 90);
  assert.equal(capped.barFrom, 30);
  assert.equal(capped.barTo, 30);
  const down = evaluateBadge(valueBadge('curveDown(0, 4, 1, 2)'), owner());
  assert.equal(down.tier, 2);
});

const RELIC_NESTED = 'result(min(levels.filter(level => level.difficulty != "Impossible" && level.difficulty != "Censored").map(level => level.levelId)) != null && clears.some(clear => clear.levelId == min(levels.filter(level => level.difficulty != "Impossible" && level.difficulty != "Censored").map(level => level.levelId))) ? 1 : 0, min(levels.filter(level => level.difficulty != "Impossible" && level.difficulty != "Censored" && !clears.some(clear => clear.levelId == level.levelId)).map(level => level.levelId)), 0, 1)';
const RELIC_CHEAP = 'chase("Impossible", "Censored")';

test('chase matches the nested relic hunter script without building levels', () => {
  const charts = [
    chart(4, 'P1'),
    chart(9, 'Impossible'),
    chart(12, 'G1'),
    chart(2, 'Censored'),
  ];
  const uncleared = owner({ charts, passes: [] });
  const firstCleared = owner({ charts, passes: [pass({ id: 1, levelId: 4 })] });
  const nested = valueBadge(RELIC_NESTED);
  const cheap = valueBadge(RELIC_CHEAP);
  const nestedPlan = planValueSource(RELIC_CHEAP);
  assert.equal(nestedPlan?.pure, true);
  assert.equal(nestedPlan?.needClears, false);
  assert.equal(evaluateBadge(nested, uncleared).tier, 0);
  assert.equal(evaluateBadge(cheap, uncleared).tier, 0);
  assert.equal(evaluateBadge(nested, uncleared).credit, 4);
  assert.equal(evaluateBadge(cheap, uncleared).credit, 4);
  assert.equal(evaluateBadge(nested, firstCleared).tier, 1);
  assert.equal(evaluateBadge(cheap, firstCleared).tier, 1);
  assert.equal(evaluateBadge(nested, firstCleared).credit, 12);
  assert.equal(evaluateBadge(cheap, firstCleared).credit, 12);
  assert.equal(evaluateBadge(cheap, firstCleared).barTo, 1);
});

test('placeholder sheets do not satisfy judgement expressions', () => {
  const def = valueBadge('count(clears.filter(clear => clear.purePerfect == true))');
  const result = evaluateBadge(def, owner({
    charts: [chart(1)],
    passes: [pass({
      id: 1,
      levelId: 1,
      ancient: true,
      accuracy: 1,
      judgements: { ...emptyJudgements(), ePerfect: 5, perfect: 40, lPerfect: 5 },
    })],
  }));
  assert.equal(result.tier, 0);
  assert.equal(result.credit, 0);
});

test('nth and lead read the other clears of a chart', () => {
  const world: WorldPass[] = Array.from({ length: 3 }, (_, index) => ({
    passId: index + 1,
    playerId: index === 2 ? 7 : 100 + index,
    levelId: 4,
    vidUploadTime: `2024-01-0${index + 1}T00:00:00.000Z`,
    uploadTimeKnown: true,
    accuracy: index === 2 ? 0.99 : 0.9,
    scoreV2: 10,
    speed: 1,
    isWorldsFirst: index === 0,
    ancient: false,
  }));
  const input = owner({
    charts: [chart(4, 'G2')],
    world,
  });
  assert.equal(evaluateBadge(valueBadge('curve(nth(3), 1, 100000)'), input).tier, 1);
  assert.equal(evaluateBadge(valueBadge('count(levels.filter(level => lead(level, "accuracy")))'), input).credit, 1);
  assert.equal(evaluateBadge(valueBadge('curve(nth(2), 1, 100000)'), owner({
    ownerId: 101,
    charts: [chart(4, 'G2')],
    world,
  })).tier, 1);
  assert.equal(evaluateBadge(valueBadge('count(levels.filter(level => lead(level, "accuracy")))'), owner({
    ownerId: 100,
    charts: [chart(4, 'G2')],
    world,
  })).credit, 0);
});

test('count distinct identity arrows lower to the same rollup as a field name', () => {
  const arrow = 'curve(count(distinct(clears.filter(clear => clear.worldsFirst == true), clear => clear.identity)), 1, 1)';
  const field = 'curve(count(distinct(clears.filter(clear => clear.worldsFirst == true), "identity")), 1, 1)';
  const arrowPlan = planValueSource(arrow);
  const fieldPlan = planValueSource(field);
  assert.equal(arrowPlan?.pure, true);
  assert.equal(fieldPlan?.pure, true);
  assert.equal(arrowPlan?.demands[0]?.key, fieldPlan?.demands[0]?.key);
});

test('quantum PP moves a live award with the chart and requires one first, perfect clear', () => {
  const badge = (condition: string) => valueBadge(
    `curve(count(distinct(clears.filter(clear => (clear.purePerfect == true && ${condition})), clear => clear.identity)), 1, 100000)`,
    { identity: 'chartSubgroup', grant: 'live' },
  );
  const ranked = (ranks: string[]) => badge(
    `clear.worldsFirst == true && (${ranks.map(rank => `clear.difficulty == "${rank}"`).join(' || ')})`,
  );
  const oldRule = badge('clear.difficultyAt == "GQ0"');
  const gq0 = ranked(['G1', 'G2', 'G3', 'G4']);
  const gq1 = ranked(['G5', 'G6', 'G7', 'G8']);
  const first = pass({ id: 1, levelId: 100, difficultyAtName: 'GQ0', difficultyNowName: 'G6', isWorldsFirst: true, accuracy: 1 });
  const input = owner({ charts: [chart(100, 'G6')], passes: [first] });
  const grant = (rule: typeof gq0, previous: ReturnType<typeof applyGrant> | null) => applyGrant({
    grant: rule.grant, labels: rule.tierLabels, previous, next: evaluateBadge(rule, input), replace: false, now: '2026-12-03',
  });
  const old = grant(oldRule, null);
  assert.equal(old.tier, 1);
  const revoked = grant(gq0, old);
  assert.equal(revoked.tier, 0);
  assert.deepEqual(revoked.provingPassIds, []);
  const earned = grant(gq1, null);
  assert.equal(earned.tier, 1);
  assert.deepEqual(earned.provingPassIds, [1]);

  input.passes = [{ ...first, accuracy: 0.99 }, { ...first, id: 2, isWorldsFirst: false, isWorldsFirstPP: true }];
  assert.equal(grant(gq1, earned).tier, 0);
  input.passes = [{ ...first, speed: 1.2 }];
  assert.equal(grant(gq1, null).tier, 0);
});

test('blocks counts owner clears and treats empty id ranges as complete', () => {
  const def = valueBadge('curve(blocks(10, "Impossible", "Censored"), 1, 1)');
  const charts = [
    ...Array.from({ length: 10 }, (_, index) => chart(index + 1, 'G1')),
    chart(15, 'G1'),
    chart(25, 'Censored'),
    chart(26, 'G1'),
  ];
  const passes = charts
    .filter((item) => item.diffName !== 'Censored' && item.id <= 15)
    .map((item, index) => pass({ id: index + 1, levelId: item.id }));
  const result = evaluateBadge(def, owner({ charts, passes }));
  assert.equal(result.credit, 2);
});

test('expressions cannot reach object internals', () => {
  const parsed = parseValueExpr('clears.filter(clear => clear.constructor)');
  assert.equal(parsed.ok, false);
  const def = valueBadge('count(clears.filter(clear => clear["constructor"]))');
  const result = evaluateBadge(def, owner({
    charts: [chart(1)],
    passes: [pass({ id: 1, levelId: 1 })],
  }));
  assert.equal(result.tier, 0);
});

const ACC_FARMER = 'curve(maxCount(clears, "identity"), 10, 100000)';
const GU_X100 = 'curve(maxCount(clears.filter(clear => clear.familyAt == "G" || clear.familyAt == "U"), "identity"), 100, 100000)';
const OBSESSED = 'curve(maxGroup(clears, "songId", "identity"), 10, 100000)';

test('maxCount is the most times one chart was cleared', () => {
  const charts = [chart(1, 'G10'), chart(2, 'U1'), chart(3, 'P1')];
  const passes = [
    ...Array.from({ length: 12 }, (_, index) => pass({
      id: index + 1,
      levelId: 1,
      difficultyAtName: 'G10',
      difficultyNowName: 'P1',
    })),
    ...Array.from({ length: 4 }, (_, index) => pass({
      id: 20 + index,
      levelId: 2,
      difficultyAtName: 'U1',
      difficultyNowName: 'U1',
    })),
    ...Array.from({ length: 8 }, (_, index) => pass({
      id: 40 + index,
      levelId: 3,
      difficultyAtName: 'P1',
      difficultyNowName: 'P1',
    })),
  ];
  const input = owner({ charts, passes });
  const farmer = evaluateBadge(valueBadge(ACC_FARMER), input);
  const gu = evaluateBadge(valueBadge(GU_X100), input);
  assert.equal(farmer.credit, 12);
  assert.equal(gu.credit, 12);
  assert.deepEqual(gu.provingPassIds.slice().sort((a, b) => a - b), Array.from({ length: 12 }, (_, index) => index + 1));
});

test('maxGroup is the most distinct charts of one song', () => {
  const charts = [
    { ...chart(1, 'G1'), songId: 9 },
    { ...chart(2, 'G1'), songId: 9 },
    { ...chart(3, 'G1'), songId: 9 },
    { ...chart(4, 'P1'), songId: 8 },
    { ...chart(5, 'P1'), songId: 8 },
  ];
  const passes = [
    pass({ id: 1, levelId: 1 }),
    pass({ id: 2, levelId: 2 }),
    pass({ id: 3, levelId: 3 }),
    pass({ id: 4, levelId: 3 }),
    pass({ id: 5, levelId: 4 }),
    pass({ id: 6, levelId: 5 }),
  ];
  const result = evaluateBadge(valueBadge(OBSESSED), owner({ charts, passes }));
  assert.equal(result.credit, 3);
});

test('reclear badges stay cheap with a thousand P-band clears', () => {
  const charts = Array.from({ length: 200 }, (_, index) => chart(index + 1, 'P1'));
  const passes = Array.from({ length: 1300 }, (_, index) => pass({
    id: index + 1,
    levelId: (index % 200) + 1,
    difficultyAtName: 'P1',
    difficultyNowName: 'P1',
  }));
  const input = owner({ charts, passes });
  const started = Date.now();
  const farmer = evaluateBadge(valueBadge(ACC_FARMER), input);
  const gu = evaluateBadge(valueBadge(GU_X100), input);
  const elapsed = Date.now() - started;
  assert.equal(farmer.credit, 7);
  assert.equal(gu.credit, 0);
  assert.ok(elapsed < 500, `took ${elapsed}ms`);
});

const GU_NESTED = 'curve(max(clears.filter(clear => clear.familyAt == "G" || clear.familyAt == "U").map(x => count(clears.filter(clear => (clear.familyAt == "G" || clear.familyAt == "U") && clear.identity == x.identity)))), 100, 100000)';

test('nested G/U identity count lowers to the same credit as maxCount', () => {
  const nestedPlan = planValueSource(GU_NESTED);
  const linearPlan = planValueSource(GU_X100);
  assert.equal(nestedPlan?.pure, true);
  assert.equal(linearPlan?.pure, true);
  assert.equal(nestedPlan?.demands[0]?.kind, 'maxCount');
  assert.equal(linearPlan?.demands[0]?.kind, 'maxCount');
  assert.equal(nestedPlan?.demands[0]?.key, linearPlan?.demands[0]?.key);
  const charts = [chart(1, 'G10'), chart(2, 'U1'), chart(3, 'P1')];
  const passes = [
    ...Array.from({ length: 12 }, (_, index) => pass({
      id: index + 1,
      levelId: 1,
      difficultyAtName: 'G10',
      difficultyNowName: 'P1',
    })),
    ...Array.from({ length: 8 }, (_, index) => pass({
      id: 40 + index,
      levelId: 3,
      difficultyAtName: 'P1',
      difficultyNowName: 'P1',
    })),
  ];
  const input = owner({ charts, passes });
  assert.equal(evaluateBadge(valueBadge(GU_NESTED), input).credit, 12);
  assert.equal(evaluateBadge(valueBadge(GU_X100), input).credit, 12);
});

test('coverage badges share one rollup table and skip per-badge clears', () => {
  const charts = [
    ...Array.from({ length: 8 }, (_, index) => chart(index + 1, 'U6')),
    ...Array.from({ length: 40 }, (_, index) => chart(100 + index, 'P1')),
  ];
  const passes = Array.from({ length: 1300 }, (_, index) => pass({
    id: index + 1,
    levelId: (index % 40) + 100,
    difficultyAtName: 'P1',
    difficultyNowName: 'P1',
  }));
  const expressions = Array.from({ length: 20 }, () => 'result(difficulty("U6").total >= 8 && difficulty("U6").ratio >= 0.75 ? 1 : 0, difficulty("U6").cleared, 0, difficulty("U6").total)');
  const defs = expressions.map((expression, index) => ({ ...valueBadge(expression), id: index + 1 }));
  const plans = defs.map((item) => planValueSource(item.params.expression || '', item.identity));
  assert.ok(plans.every((plan) => plan?.pure && plan.needClears === false));
  const difficultyCounts = prepareOwnerDifficultyCounts(charts, {}, passes, ['level']);
  const rollups = computeRollups(
    { passes, charts, links: {}, ownerId: 7, difficultyCounts },
    unionDemands(plans),
  );
  const input = owner({ charts, passes, difficultyCounts, rollups });
  const started = Date.now();
  const results = defs.map((item) => evaluateBadge(item, input));
  const elapsed = Date.now() - started;
  assert.equal(results[0].tier, 0);
  assert.equal(results[0].credit, 0);
  assert.equal(results[0].barTo, 8);
  assert.ok(elapsed < 500, `took ${elapsed}ms`);
});

void test('pass rollups index each catalog once across owners, including misses', () => {
  let idReads = 0;
  const fact = { ...chart(11), durationMs: 500, charterIds: [7], isReference: true };
  const charts = [{ ...fact, get id() { idReads += 1; return 11; } }];
  const expressions = [
    'count(clears.filter(clear => clear.ownerIsCharter == true))',
    'count(clears.filter(clear => clear.durationMs >= 500))',
    'count(clears.filter(clear => clear.reference == false && clear.charterCount == 0))',
  ];
  const plans = expressions.map((expression) => {
    const plan = planValueSource(expression, 'level');
    assert.ok(plan?.pure);
    return plan;
  });
  const demands = unionDemands(plans);
  const credits = (input: OwnerInput) => {
    const slots = computeRollups(input, demands);
    return plans.map((plan) => slots.get(plan.demands[0].key)?.n);
  };
  assert.deepEqual(credits(owner({ charts })), [0, 0, 0]);
  assert.equal(idReads, 0);

  const passes = [pass({ id: 1, levelId: 11 }), pass({ id: 2, levelId: 99, durationMs: 600 })];
  assert.deepEqual(credits(owner({ charts, passes })), [1, 2, 1]);
  assert.deepEqual(credits(owner({ charts, passes, ownerId: 8 })), [0, 2, 1]);
  assert.equal(idReads, 1);
  const replaced = [{ ...fact, durationMs: 400, charterIds: [], isReference: false }];
  assert.deepEqual(credits(owner({ charts: replaced, passes })), [0, 1, 2]);
});

test('manualLock still matches from the expression without an approved review', () => {
  const def = valueBadge('count(clears)', { grant: 'manualLock' });
  const result = evaluateBadge(def, owner({
    charts: [chart(1)],
    passes: [pass({ id: 11, levelId: 1 })],
    reviews: [],
  }));
  assert.ok(result.tier > 0);
  assert.equal(result.credit, 1);
});
