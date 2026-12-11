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

export type SongPassDedupLevel = {
  id: number;
  songId: number | null;
  songPassDedupDisabled: boolean;
  isDeleted: boolean;
};

function scoreOf(pass: ChartLinkPassCandidate): number {
  const n = Number(pass.scoreV2);
  return Number.isFinite(n) ? n : 0;
}

export type DuplicateGuessOptions = {
  includeExistingDuplicates?: boolean;
  /** Song-link only: do not mark pure perfects, so they still take a ranked slot. */
  exemptPurePerfect?: boolean;
};

/** Lower-scoring clears on non-keeper levels in a shared chart subgroup. Never unmarks. */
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
    if (options?.exemptPurePerfect && pass.accuracy === 1) continue;
    if (keeperLevelIds.has(pass.levelId)) continue;
    if (!(scoreOf(pass) < best)) continue;
    if (pass.id == null) markNewPass = true;
    else existingPassIds.push(pass.id);
  }

  return {markNewPass, existingPassIds};
}

export function levelJoinsSongPassDedupPool(level: SongPassDedupLevel): boolean {
  const songId = Number(level.songId);
  if (!Number.isInteger(songId) || songId <= 0) return false;
  if (level.isDeleted) return false;
  if (level.songPassDedupDisabled) return false;
  return true;
}

/** Levels that share the subject's song and are not opted out or deleted. */
export function songPassDedupPoolLevelIds(
  subject: SongPassDedupLevel,
  candidates: SongPassDedupLevel[],
): number[] {
  if (!levelJoinsSongPassDedupPool(subject)) return [];
  const songId = Number(subject.songId);
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const level of candidates) {
    if (!levelJoinsSongPassDedupPool(level)) continue;
    if (Number(level.songId) !== songId) continue;
    if (seen.has(level.id)) continue;
    seen.add(level.id);
    ids.push(level.id);
  }
  return ids;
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
    includeExistingDuplicates: true,
    ...options,
  });
}

export type DuplicateStateUpdate = {
  markIds: number[];
  unmarkIds: number[];
};

function addDesiredIds(
  desired: Set<number>,
  poolGroups: number[][] | undefined,
  poolPasses: ExistingPoolPassCandidate[],
  options?: Omit<DuplicateGuessOptions, 'includeExistingDuplicates'>,
): void {
  if (!poolGroups) return;
  for (const pool of poolGroups) {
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
  poolGroups?: number[][];
  songPoolGroups?: number[][];
  chartPoolGroups?: number[][];
  poolPasses: ExistingPoolPassCandidate[];
  scopedPasses: ExistingPoolPassCandidate[];
}): DuplicateStateUpdate {
  const desired = new Set<number>();
  addDesiredIds(desired, params.poolGroups, params.poolPasses);
  addDesiredIds(desired, params.chartPoolGroups, params.poolPasses);
  addDesiredIds(desired, params.songPoolGroups, params.poolPasses, {exemptPurePerfect: true});

  const markIds: number[] = [];
  const unmarkIds: number[] = [];
  const seen = new Set<number>();
  for (const pass of params.scopedPasses) {
    if (pass.id == null || pass.isDuplicateOverridden) continue;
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
