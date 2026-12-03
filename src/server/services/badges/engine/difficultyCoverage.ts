import { identityKey, type IdentityMode, type LinkInfo } from './identity.js';
import { throwIfBadgeCancelled } from '../jobs/cancelSignal.js';

export type CoverageChart = {
  id: number;
  diffName: string;
  durationMs?: number | null;
};

export type DifficultyCount = {
  total: number;
  cleared: number;
  ratio: number | null;
};

export type DifficultyBucket = {
  name: string;
  total: number;
  levelIds: number[];
  identitySet: Set<string>;
};

export type DifficultyCoverageTable = {
  mode: IdentityMode;
  maxDurationMs?: number;
  identityByLevel: Map<number, string>;
  namesByIdentity: Map<string, string[]>;
  positionInBucket: Map<number, number>;
  byName: Map<string, DifficultyBucket>;
};

export type OwnerDifficultyCounts = Partial<Record<IdentityMode, Record<string, DifficultyCount>>>;

const emptyCount: DifficultyCount = { total: 0, cleared: 0, ratio: null };

const catalogTables = new WeakMap<CoverageChart[], {
  links: Record<number, LinkInfo>;
  tables: Map<string, DifficultyCoverageTable>;
}>();

type OwnerCoverage = { identities: ReadonlySet<string>; counts?: Record<string, DifficultyCount> };
const ownerCoverageCache = new WeakMap<object, WeakMap<DifficultyCoverageTable, OwnerCoverage>>();
const clearedLevelsCache = new WeakMap<object, Set<number>>();

export function isWithinDurationLimit(durationMs: number | null | undefined, maxDurationMs: number): boolean {
  return durationMs != null && durationMs > 0 && durationMs < maxDurationMs;
}

export function catalogDifficultyCoverage(
  charts: CoverageChart[],
  links: Record<number, LinkInfo>,
  mode: IdentityMode,
  maxDurationMs?: number,
): DifficultyCoverageTable {
  let entry = catalogTables.get(charts);
  if (!entry || entry.links !== links) {
    entry = { links, tables: new Map() };
    catalogTables.set(charts, entry);
  }
  const key = `${mode}:${maxDurationMs ?? ''}`;
  const cached = entry.tables.get(key);
  if (cached) return cached;
  const identityByLevel = new Map<number, string>();
  const namesByIdentity = new Map<string, string[]>();
  const positionInBucket = new Map<number, number>();
  const byName = new Map<string, DifficultyBucket>();
  for (const chart of charts) {
    throwIfBadgeCancelled();
    if (maxDurationMs !== undefined && !isWithinDurationLimit(chart.durationMs, maxDurationMs)) continue;
    const identity = identityKey(mode, chart.id, links[chart.id] ?? null);
    identityByLevel.set(chart.id, identity);
    let bucket = byName.get(chart.diffName);
    if (!bucket) {
      bucket = { name: chart.diffName, total: 0, levelIds: [], identitySet: new Set() };
      byName.set(chart.diffName, bucket);
    }
    positionInBucket.set(chart.id, bucket.levelIds.length);
    bucket.levelIds.push(chart.id);
    if (bucket.identitySet.has(identity)) continue;
    bucket.identitySet.add(identity);
    const names = namesByIdentity.get(identity);
    if (names) names.push(chart.diffName);
    else namesByIdentity.set(identity, [chart.diffName]);
  }
  for (const bucket of byName.values()) bucket.total = bucket.identitySet.size;
  const table: DifficultyCoverageTable = { mode, maxDurationMs, identityByLevel, namesByIdentity, positionInBucket, byName };
  entry.tables.set(key, table);
  return table;
}

export function identitiesFromPasses(
  table: DifficultyCoverageTable,
  links: Record<number, LinkInfo>,
  passes: { levelId: number }[],
  frozenIds?: ReadonlySet<number>,
): Set<string> {
  let clearedLevels = clearedLevelsCache.get(passes);
  if (!clearedLevels) {
    clearedLevels = new Set<number>();
    for (const pass of passes) {
      throwIfBadgeCancelled();
      clearedLevels.add(pass.levelId);
    }
    clearedLevelsCache.set(passes, clearedLevels);
  }
  const identities = new Set<string>();
  const candidates = frozenIds && frozenIds.size < clearedLevels.size ? frozenIds : clearedLevels;
  for (const id of candidates) {
    throwIfBadgeCancelled();
    if (frozenIds && !(frozenIds.has(id) && clearedLevels.has(id))) continue;
    const identity = table.identityByLevel.get(id);
    if (identity !== undefined) {
      identities.add(identity);
    } else if (table.maxDurationMs === undefined) {
      identities.add(identityKey(table.mode, id, links[id] ?? null));
    }
  }
  return identities;
}

export function ownerDifficultyCounts(
  table: DifficultyCoverageTable,
  ownerIdentities: ReadonlySet<string>,
): Record<string, DifficultyCount> {
  const counts: Record<string, DifficultyCount> = Object.create(null);
  const clearedByName = new Map<string, number>();
  for (const identity of ownerIdentities) {
    throwIfBadgeCancelled();
    const names = table.namesByIdentity.get(identity);
    if (!names) continue;
    for (const name of names) clearedByName.set(name, (clearedByName.get(name) ?? 0) + 1);
  }
  for (const [name, bucket] of table.byName) {
    throwIfBadgeCancelled();
    const cleared = clearedByName.get(name) ?? 0;
    counts[name] = {
      total: bucket.total,
      cleared,
      ratio: bucket.total > 0 ? cleared / bucket.total : null,
    };
  }
  return counts;
}

export function cachedOwnerCoverage(
  table: DifficultyCoverageTable,
  links: Record<number, LinkInfo>,
  passes: { levelId: number }[],
): OwnerCoverage {
  let entry = ownerCoverageCache.get(passes);
  if (!entry) {
    entry = new WeakMap();
    ownerCoverageCache.set(passes, entry);
  }
  const cached = entry.get(table);
  if (cached) return cached;
  const coverage = { identities: identitiesFromPasses(table, links, passes) };
  entry.set(table, coverage);
  return coverage;
}

export function cachedOwnerDifficultyCounts(
  charts: CoverageChart[],
  links: Record<number, LinkInfo>,
  mode: IdentityMode,
  passes: { levelId: number }[],
  maxDurationMs?: number,
): Record<string, DifficultyCount> {
  const table = catalogDifficultyCoverage(charts, links, mode, maxDurationMs);
  const coverage = cachedOwnerCoverage(table, links, passes);
  return coverage.counts ??= ownerDifficultyCounts(table, coverage.identities);
}

export function frozenDifficultyCount(
  table: DifficultyCoverageTable,
  name: string,
  frozenIds: ReadonlySet<number>,
  ownerIdentities: ReadonlySet<string>,
): { count: DifficultyCount; levelIds: number[] } {
  const bucket = table.byName.get(name);
  if (!bucket) return { count: emptyCount, levelIds: [] };
  const identities = new Set<string>();
  let levelIds: number[];
  if (frozenIds.size < bucket.levelIds.length) {
    // Intersect a small snapshot by index and preserve the catalog's capture order.
    const positions: number[] = [];
    for (const id of frozenIds) {
      throwIfBadgeCancelled();
      const index = table.positionInBucket.get(id);
      if (index !== undefined && bucket.levelIds[index] === id) positions.push(index);
    }
    levelIds = positions.sort((a, b) => a - b).map((position) => bucket.levelIds[position]);
  } else {
    levelIds = bucket.levelIds.filter((id) => {
      throwIfBadgeCancelled();
      return frozenIds.has(id);
    });
  }
  for (const id of levelIds) {
    throwIfBadgeCancelled();
    const identity = table.identityByLevel.get(id);
    if (identity) identities.add(identity);
  }
  let cleared = 0;
  for (const identity of identities) {
    if (ownerIdentities.has(identity)) cleared += 1;
  }
  return {
    count: {
      total: identities.size,
      cleared,
      ratio: identities.size > 0 ? cleared / identities.size : null,
    },
    levelIds,
  };
}

export function lookupDifficultyCount(
  counts: Record<string, DifficultyCount> | undefined,
  name: string,
): DifficultyCount {
  return counts?.[name] ?? emptyCount;
}

export function identityModesForDifficultyBadges(
  defs: { reducer: string; identity: IdentityMode; params?: { expression?: string } }[],
): IdentityMode[] {
  const modes = new Set<IdentityMode>();
  for (const def of defs) {
    if (def.reducer !== 'value') continue;
    if (!/\bdifficulty\s*\(/.test(def.params?.expression || '')) continue;
    modes.add(def.identity);
  }
  return [...modes];
}

export function prepareOwnerDifficultyCounts(
  charts: CoverageChart[],
  links: Record<number, LinkInfo>,
  passes: { levelId: number }[],
  modes: IdentityMode[],
): OwnerDifficultyCounts {
  const prepared: OwnerDifficultyCounts = {};
  for (const mode of modes) {
    prepared[mode] = cachedOwnerDifficultyCounts(charts, links, mode, passes);
  }
  return prepared;
}
