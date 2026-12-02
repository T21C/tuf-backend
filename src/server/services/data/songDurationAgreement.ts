export type DurationObservation = {
  durationMs: number;
  sha256: string;
  creatorIds: number[];
};

export type DurationAgreement = {
  durationMs: number | null;
  spreadMs: number | null;
};

const MATCH_ABS_MS = 2500;
const MATCH_REL = 0.015;
const CUT_RATIO = 0.8;
const LOOP_MIN = 1.85;
const LOOP_MAX = 2.15;

const EMPTY: DurationAgreement = { durationMs: null, spreadMs: null };

function sameEncode(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(MATCH_ABS_MS, MATCH_REL * Math.max(a, b));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function cluster(observations: DurationObservation[]): DurationObservation[][] {
  const parent = observations.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) {
      parent[cursor] = parent[parent[cursor]!]!;
      cursor = parent[cursor]!;
    }
    return cursor;
  };
  for (let i = 0; i < observations.length; i++) {
    for (let j = i + 1; j < observations.length; j++) {
      if (!sameEncode(observations[i]!.durationMs, observations[j]!.durationMs)) continue;
      const left = find(i);
      const right = find(j);
      if (left !== right) parent[right] = left;
    }
  }
  const groups = new Map<number, DurationObservation[]>();
  observations.forEach((observation, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(observation);
    else groups.set(root, [observation]);
  });
  return [...groups.values()];
}

function hashes(group: DurationObservation[]): Set<string> {
  return new Set(group.map((observation) => observation.sha256));
}

function creators(group: DurationObservation[]): Set<number> {
  const ids = new Set<number>();
  for (const observation of group) {
    for (const creatorId of observation.creatorIds) {
      if (Number.isFinite(creatorId)) ids.add(creatorId);
    }
  }
  return ids;
}

function isStrong(group: DurationObservation[]): boolean {
  return hashes(group).size >= 2 && creators(group).size >= 2;
}

/** Two creators, or two hashes, without requiring both. */
function isCamp(group: DurationObservation[]): boolean {
  return hashes(group).size >= 2 || creators(group).size >= 2;
}

function isDoubledExport(longer: number, shorter: number): boolean {
  if (shorter <= 0) return false;
  const ratio = longer / shorter;
  return ratio >= LOOP_MIN && ratio <= LOOP_MAX;
}

function publish(group: DurationObservation[]): DurationAgreement {
  const durations = group.map((observation) => observation.durationMs);
  return {
    durationMs: Math.round(median(durations)),
    spreadMs: Math.round(Math.max(...durations) - Math.min(...durations)),
  };
}

function byLongestMedian(a: DurationObservation[], b: DurationObservation[]): number {
  return median(b.map((item) => item.durationMs)) - median(a.map((item) => item.durationMs));
}

/** Drop a longer group that is about twice a shorter one and has fewer copies. */
function dropDoubledExports(groups: DurationObservation[][]): DurationObservation[][] {
  return groups.filter((group) => {
    const groupMedian = median(group.map((item) => item.durationMs));
    return !groups.some((other) => {
      if (other === group) return false;
      const otherMedian = median(other.map((item) => item.durationMs));
      return groupMedian > otherMedian
        && isDoubledExport(groupMedian, otherMedian)
        && group.length < other.length;
    });
  });
}

/**
 * Publish the longest group when every other group in the pool is a cut.
 * Two remaining lengths in the ambiguous band publish nothing.
 */
function publishLongestUnlessAmbiguous(pool: DurationObservation[][]): DurationAgreement {
  const ranked = [...pool].sort(byLongestMedian);
  const winner = ranked[0]!;
  const winnerMedian = median(winner.map((item) => item.durationMs));
  for (const rival of ranked.slice(1)) {
    const rivalMedian = median(rival.map((item) => item.durationMs));
    if (rivalMedian <= winnerMedian * CUT_RATIO) continue;
    if (isCamp(rival) || !isCamp(winner)) return EMPTY;
  }
  return publish(winner);
}

/**
 * Agree a song length from chosen audio files.
 *
 * A strong group has two different hashes and two charter creators. It is the
 * song when it is the only strong group, or when every other strong group is
 * a cut at 80% or less of the longest. Two strong groups between those bounds
 * publish nothing. A doubled export about twice as long, with fewer copies,
 * is dropped first.
 *
 * With no strong group, a single measured length is published, including one
 * chart or one creator re-uploading the same file. A shorter group at 80% or
 * less of a longer one is a cut and loses. Two undecided lengths publish nothing.
 */
export function agreeSongDuration(observations: DurationObservation[]): DurationAgreement {
  const usable = observations.filter((observation) =>
    Number.isFinite(observation.durationMs)
    && observation.durationMs > 0
    && typeof observation.sha256 === 'string'
    && observation.sha256.length > 0
  );
  if (usable.length === 0) return EMPTY;

  const kept = dropDoubledExports(cluster(usable));
  const strong = kept.filter(isStrong).sort(byLongestMedian);
  if (strong.length === 1) return publish(strong[0]!);
  if (strong.length >= 2) return publishLongestUnlessAmbiguous(strong);

  if (kept.length === 0) return EMPTY;
  if (kept.length === 1) return publish(kept[0]!);

  const camps = kept.filter(isCamp);
  return publishLongestUnlessAmbiguous(camps.length > 0 ? camps : kept);
}
