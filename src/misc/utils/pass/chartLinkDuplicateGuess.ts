export type ChartLinkPassCandidate = {
  id: number | null;
  levelId: number;
  scoreV2: number | null;
  accuracy?: number | null;
  isDuplicate: boolean;
  isDuplicateOverridden: boolean;
};

export type ChartLinkDuplicateGuess = {
  markNewPass: boolean;
  existingPassIds: number[];
};

function scoreOf(pass: ChartLinkPassCandidate): number {
  const n = Number(pass.scoreV2);
  return Number.isFinite(n) ? n : 0;
}

export type DuplicateGuessOptions = {
  includeExistingDuplicates?: boolean;
  /** Skip marking accuracy ~1. Used for song-default pools, not explicit Ranked groups. */
  exemptPurePerfect?: boolean;
};

const PURE_PERFECT_ACCURACY = 1 - 1e-9;

function isPurePerfect(accuracy: ChartLinkPassCandidate['accuracy']): boolean {
  const n = Number(accuracy);
  return Number.isFinite(n) && n >= PURE_PERFECT_ACCURACY;
}

/** Lower-scoring clears on non-keeper levels in a shared reclear pool. Never unmarks. */
export function guessChartLinkDuplicatePasses(
  passes: ChartLinkPassCandidate[],
  options?: DuplicateGuessOptions,
): ChartLinkDuplicateGuess {
  if (passes.length === 0) {
    return {markNewPass: false, existingPassIds: []};
  }

  let best = -Infinity;
  for (const pass of passes) {
    const score = scoreOf(pass);
    if (score > best) best = score;
  }

  const keeperLevelIds = new Set<number>();
  for (const pass of passes) {
    if (scoreOf(pass) === best) keeperLevelIds.add(pass.levelId);
  }

  let markNewPass = false;
  const existingPassIds: number[] = [];
  for (const pass of passes) {
    if (pass.isDuplicateOverridden) continue;
    if (!options?.includeExistingDuplicates && pass.isDuplicate) continue;
    if (keeperLevelIds.has(pass.levelId)) continue;
    if (options?.exemptPurePerfect && isPurePerfect(pass.accuracy)) continue;
    if (!(scoreOf(pass) < best)) continue;
    if (pass.id === null) markNewPass = true;
    else existingPassIds.push(pass.id);
  }

  return {markNewPass, existingPassIds};
}

export type ExistingPoolPassCandidate = ChartLinkPassCandidate & {
  playerId: number;
};

function duplicatePassIdsByPlayer(
  passes: ExistingPoolPassCandidate[],
  options?: DuplicateGuessOptions,
): number[] {
  const byPlayer = new Map<number, ChartLinkPassCandidate[]>();
  for (const pass of passes) {
    const list = byPlayer.get(pass.playerId) ?? [];
    list.push(pass);
    byPlayer.set(pass.playerId, list);
  }
  const ids: number[] = [];
  for (const playerPasses of byPlayer.values()) {
    ids.push(...guessChartLinkDuplicatePasses(playerPasses, options).existingPassIds);
  }
  return ids;
}

/** Existing clears in one pool: mark lower scores per player. Never unmarks. */
export function duplicatePassIdsForExistingPool(
  passes: ExistingPoolPassCandidate[],
): number[] {
  return duplicatePassIdsByPlayer(passes);
}

/** Recompute which existing pool clears should be duplicates, including already-marked ones. */
export function desiredDuplicatePassIdsForExistingPool(
  passes: ExistingPoolPassCandidate[],
  options?: Omit<DuplicateGuessOptions, 'includeExistingDuplicates'>,
): number[] {
  return duplicatePassIdsByPlayer(passes, {
    ...options,
    includeExistingDuplicates: true,
  });
}

export type DuplicateStateUpdate = {
  markIds: number[];
  unmarkIds: number[];
};

function addDesiredFromPools(
  desired: Set<number>,
  pools: number[][],
  poolPasses: ExistingPoolPassCandidate[],
  options?: Omit<DuplicateGuessOptions, 'includeExistingDuplicates'>,
): void {
  for (const pool of pools) {
    if (pool.length < 2) continue;
    const poolSet = new Set(pool);
    const inPool = poolPasses.filter((pass) => poolSet.has(pass.levelId));
    for (const id of desiredDuplicatePassIdsForExistingPool(inPool, options)) {
      desired.add(id);
    }
  }
}

/** Desired duplicate flags for scoped passes. Overridden passes are left unchanged. */
export function duplicateStateUpdates(params: {
  poolGroups: number[][];
  songPoolGroups?: number[][];
  poolPasses: ExistingPoolPassCandidate[];
  scopedPasses: ExistingPoolPassCandidate[];
}): DuplicateStateUpdate {
  const desired = new Set<number>();
  addDesiredFromPools(desired, params.poolGroups, params.poolPasses);
  addDesiredFromPools(desired, params.songPoolGroups ?? [], params.poolPasses, {
    exemptPurePerfect: true,
  });

  const markIds: number[] = [];
  const unmarkIds: number[] = [];
  const seen = new Set<number>();
  for (const pass of params.scopedPasses) {
    if (pass.id === null || pass.isDuplicateOverridden) continue;
    if (seen.has(pass.id)) continue;
    seen.add(pass.id);
    const shouldBeDuplicate = desired.has(pass.id);
    if (shouldBeDuplicate && !pass.isDuplicate) markIds.push(pass.id);
    else if (!shouldBeDuplicate && pass.isDuplicate) unmarkIds.push(pass.id);
  }
  return {markIds, unmarkIds};
}

export function mergeDuplicateGuesses(
  ...guesses: ChartLinkDuplicateGuess[]
): ChartLinkDuplicateGuess {
  const existingPassIds: number[] = [];
  const seen = new Set<number>();
  let markNewPass = false;
  for (const guess of guesses) {
    if (guess.markNewPass) markNewPass = true;
    for (const id of guess.existingPassIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      existingPassIds.push(id);
    }
  }
  return {markNewPass, existingPassIds};
}
