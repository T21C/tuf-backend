import type { ChartFact, PassFact } from './evaluate.js';
import { chartsById } from './chartIndex.js';
import { evalValueExpr, fn, parseValueExpr, type Ast, type Value } from './valueExpr.js';
import type { BadgeDraft } from './params.js';
import { throwIfBadgeCancelled } from '../jobs/cancelSignal.js';

export type CollectionTarget = { kind: 'reference' } | { kind: 'curation'; name: string } | { kind: 'pack' };
type Measure = 'total' | 'complete' | 'clearedEntries' | 'clearRows';
type Term = { target: CollectionTarget; measure: Measure };
export type CollectionPlan = { target: CollectionTarget; readsClearRows: boolean; ast: Ast };

export function playerCollectionPlan(def: BadgeDraft): CollectionPlan | null {
  if (def.audience !== 'player' || def.reducer !== 'value') return null;
  const parsed = parseValueExpr(def.params.expression);
  return parsed.ok ? planCollectionExpression(parsed.ast) : null;
}

function named(node: Ast, name: string): boolean {
  return node.k === 'name' && node.name === name;
}

function member(node: Ast, variable: string, field: string): boolean {
  return node.k === 'member' && node.name === field && named(node.a, variable);
}

function equality(node: Ast, left: (operand: Ast) => boolean, right: (operand: Ast) => boolean): boolean {
  return node.k === 'bin' && (node.op === '==' || node.op === '===')
    && ((left(node.a) && right(node.b)) || (left(node.b) && right(node.a)));
}

function staticFilter(predicate: Ast): CollectionTarget | null {
  if (predicate.k !== 'arrow' || predicate.params.length !== 1) return null;
  const [variable] = predicate.params;
  const body = predicate.body;
  const reference = (operand: Ast) => member(operand, variable, 'reference');
  if (reference(body) || equality(body, reference, operand => operand.k === 'bool' && operand.v)) return { kind: 'reference' };
  if (body.k === 'method' && body.name === 'includes' && member(body.a, variable, 'curation')
    && body.args.length === 1 && body.args[0].k === 'str') return { kind: 'curation', name: body.args[0].v };
  return null;
}

function targetOf(source: Ast): CollectionTarget | null {
  if (source.k === 'call' && named(source.callee, 'pack') && !source.args.length) return { kind: 'pack' };
  if (source.k === 'method' && source.name === 'filter' && named(source.a, 'levels') && source.args.length === 1) {
    return staticFilter(source.args[0]);
  }
  return null;
}

// target.every(level => clears.some(clear => clear.levelId == level.levelId))
// pack() supplies scalar IDs instead of level records.
function matchesClear(predicate: Ast, target: CollectionTarget): boolean {
  if (predicate.k !== 'arrow' || predicate.params.length !== 1 || predicate.params[0] === 'clears') return false;
  const [targetVar] = predicate.params;
  const some = predicate.body;
  if (some.k !== 'method' || some.name !== 'some' || !named(some.a, 'clears') || some.args.length !== 1) return false;
  const compare = some.args[0];
  if (compare.k !== 'arrow' || compare.params.length !== 1 || compare.params[0] === targetVar) return false;
  return equality(compare.body,
    operand => member(operand, compare.params[0], 'levelId'),
    operand => target.kind === 'pack' ? named(operand, targetVar) : member(operand, targetVar, 'levelId'));
}

function collectionTerm(node: Ast): Term | null {
  const counted = node.k === 'call' && named(node.callee, 'count') && node.args.length === 1;
  const list = counted ? node.args[0] : node;
  const direct = counted ? targetOf(list) : null;
  if (direct) return { target: direct, measure: 'total' };
  if (list.k !== 'method' || list.args.length !== 1 || list.name !== (counted ? 'filter' : 'every')) return null;
  if (counted && named(list.a, 'clears')) {
    const target = staticFilter(list.args[0]);
    return target && { target, measure: 'clearRows' };
  }
  const target = targetOf(list.a);
  return target && matchesClear(list.args[0], target)
    ? { target, measure: counted ? 'clearedEntries' : 'complete' } : null;
}

const plans = new WeakMap<Ast, CollectionPlan | null>();
const scalarCalls = new Set(['result', 'curve', 'curveDown', 'abs', 'floor', 'round', 'ceil', 'min', 'max', 'threshold']);

/** Replace collection terms only in otherwise scalar expressions over the same target. */
export function planCollectionExpression(source: Ast): CollectionPlan | null {
  const cached = plans.get(source);
  if (cached !== undefined) return cached;
  let target: CollectionTarget | null = null;
  let readsClearRows = false;
  let supported = true;
  function rewrite(node: Ast): Ast {
    const term = collectionTerm(node);
    if (term) {
      if (target && (target.kind !== term.target.kind || (target.kind === 'curation'
        && term.target.kind === 'curation' && target.name !== term.target.name))) supported = false;
      target = term.target;
      if (term.measure === 'clearRows') readsClearRows = true;
      // A generated binding cannot collide with expression identifiers. Keep calls lazy
      // so that proof IDs are recorded only on evaluated branches.
      return { k: 'call', callee: { k: 'name', name: `@collection.${term.measure}` }, args: [] };
    }
    switch (node.k) {
      case 'num': case 'str': case 'bool': case 'null': return node;
      case 'un': return { ...node, a: rewrite(node.a) };
      case 'and': case 'or': case 'bin': return { ...node, a: rewrite(node.a), b: rewrite(node.b) };
      case 'if': return { ...node, c: rewrite(node.c), a: rewrite(node.a), b: rewrite(node.b) };
      case 'call':
        if (node.callee.k === 'name' && scalarCalls.has(node.callee.name)) return { ...node, args: node.args.map(rewrite) };
    }
    supported = false;
    return node;
  }
  const ast = rewrite(source);
  const plan = supported && target ? { target, readsClearRows, ast } : null;
  plans.set(source, plan);
  return plan;
}

type Pool = { required: Map<number, number>; count: number; credit: Set<number> };
type CatalogPools = { filters: Map<string, Pool>; packs: WeakMap<number[], Pool>; owner?: OwnerIndex };
const catalogs = new WeakMap<ChartFact[], CatalogPools>();
const emptyPack: number[] = [];

function catalogPools(charts: ChartFact[]): CatalogPools {
  let catalog = catalogs.get(charts);
  if (!catalog) {
    catalog = { filters: new Map(), packs: new WeakMap() };
    catalogs.set(charts, catalog);
  }
  return catalog;
}

function collectionPool(catalog: CatalogPools, charts: ChartFact[], target: CollectionTarget, pack: number[]): Pool {
  const key = target.kind === 'curation' ? `curation:${target.name}` : target.kind;
  const cached = target.kind === 'pack' ? catalog.packs.get(pack) : catalog.filters.get(key);
  if (cached) return cached;
  const pool: Pool = { required: new Map(), count: 0, credit: new Set() };
  if (target.kind === 'pack') {
    const byId = chartsById(charts);
    for (const id of pack) {
      throwIfBadgeCancelled();
      if (!byId.has(id)) continue;
      pool.required.set(id, (pool.required.get(id) ?? 0) + 1);
      pool.count++;
    }
    catalog.packs.set(pack, pool);
  } else {
    for (const chart of charts) {
      throwIfBadgeCancelled();
      const matches = target.kind === 'reference' ? chart.isReference : chart.curationNames.includes(target.name);
      if (!matches) continue;
      // clear.curation includes duplicate-only curations; level.curation omits them.
      pool.credit.add(chart.id);
      if (target.kind === 'curation' && !chart.curationCounts) continue;
      pool.required.set(chart.id, (pool.required.get(chart.id) ?? 0) + 1);
      pool.count++;
    }
    catalog.filters.set(key, pool);
  }
  return pool;
}

type Progress = { entries: number; passIds: number[] };
type OwnerIndex = {
  passes: PassFact[];
  byLevel: Map<number, number[]>;
  ids: number[];
  progress: WeakMap<Pool, Progress>;
};

// The worker evaluates one owner at a time. Retaining only the latest pass window
// lets successive definitions reuse it without duplicating all players' data.
function ownerIndex(catalog: CatalogPools, passes: PassFact[]): OwnerIndex {
  if (catalog.owner?.passes === passes) return catalog.owner;
  const owner: OwnerIndex = { passes, byLevel: new Map(), ids: [], progress: new WeakMap() };
  for (const pass of passes) {
    throwIfBadgeCancelled();
    let positions = owner.byLevel.get(pass.levelId);
    if (!positions) {
      positions = [];
      owner.byLevel.set(pass.levelId, positions);
    }
    positions.push(owner.ids.length);
    owner.ids.push(pass.id);
  }
  catalog.owner = owner;
  return owner;
}

function progressFor(owner: OwnerIndex, pool: Pool, frozen: Set<number> | null): Progress {
  const cached = !frozen && owner.progress.get(pool);
  if (cached) return cached;
  let entries = 0;
  const matchingPositions: number[] = [];
  // credit is a superset of required for chart collections. Packs use required
  // alone because counting pack entries never records a proving pass.
  const targets = pool.credit.size ? pool.credit : pool.required;
  let candidates = owner.byLevel.size < targets.size ? owner.byLevel.keys() : targets.keys();
  if (frozen && frozen.size < Math.min(targets.size, owner.byLevel.size)) candidates = frozen.keys();
  for (const id of candidates) {
    throwIfBadgeCancelled();
    if (frozen && !frozen.has(id)) continue;
    const positions = owner.byLevel.get(id);
    if (!positions) continue;
    entries += pool.required.get(id) ?? 0;
    if (pool.credit.has(id)) {
      for (const position of positions) matchingPositions.push(position);
    }
  }
  matchingPositions.sort((a, b) => a - b);
  const progress = { entries, passIds: matchingPositions.map(position => owner.ids[position]) };
  if (!frozen) owner.progress.set(pool, progress);
  return progress;
}

export function evalCollectionExpression(
  plan: CollectionPlan, bindings: Map<string, Value>, charts: ChartFact[], passes: PassFact[],
  frozenIds: number[] | null, pack: number[] | undefined, matchedPasses: Set<number>,
): Value {
  const catalog = catalogPools(charts);
  const pool = collectionPool(catalog, charts, plan.target, pack ?? emptyPack);
  const frozen = frozenIds ? new Set(frozenIds) : null;
  let total = pool.count;
  if (frozen && plan.target.kind !== 'pack') {
    total = 0;
    for (const levelId of frozen) total += pool.required.get(levelId) ?? 0;
  }
  let memo: Progress | undefined;
  const progress = () => memo ??= progressFor(ownerIndex(catalog, passes), pool, frozen);
  bindings.set('@collection.total', fn(() => total));
  bindings.set('@collection.complete', fn(() => progress().entries === total));
  bindings.set('@collection.clearedEntries', fn(() => progress().entries));
  bindings.set('@collection.clearRows', fn(() => {
    const { passIds } = progress();
    for (const id of passIds) matchedPasses.add(id);
    return passIds.length;
  }));
  return evalValueExpr(plan.ast, bindings);
}
