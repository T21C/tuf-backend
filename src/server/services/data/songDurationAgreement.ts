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

function isSupported(group: DurationObservation[]): boolean {
  return hashes(group).size >= 2 && creators(group).size >= 2;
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

/**
 * Agree a song length from chosen audio files.
 * A group counts only with two different hashes and two charter creators.
 * A shorter supported group at 80% or less of the longest is a cut.
 * Two supported groups between those bounds publish nothing.
 */
export function agreeSongDuration(observations: DurationObservation[]): DurationAgreement {
  const usable = observations.filter((observation) =>
    Number.isFinite(observation.durationMs)
    && observation.durationMs > 0
    && typeof observation.sha256 === 'string'
    && observation.sha256.length > 0
  );
  if (usable.length === 0) return EMPTY;

  const supported = cluster(usable)
    .filter(isSupported)
    .sort((a, b) => median(b.map((item) => item.durationMs)) - median(a.map((item) => item.durationMs)));

  const kept = supported.filter((group) => {
    const groupMedian = median(group.map((item) => item.durationMs));
    return !supported.some((other) => {
      if (other === group) return false;
      const otherMedian = median(other.map((item) => item.durationMs));
      return groupMedian > otherMedian
        && isDoubledExport(groupMedian, otherMedian)
        && group.length < other.length;
    });
  });

  if (kept.length === 0) return EMPTY;
  const longest = kept[0]!;
  if (kept.length === 1) return publish(longest);

  const longestMedian = median(longest.map((item) => item.durationMs));
  const nextMedian = median(kept[1]!.map((item) => item.durationMs));
  if (nextMedian <= longestMedian * CUT_RATIO) return publish(longest);
  return EMPTY;
}
