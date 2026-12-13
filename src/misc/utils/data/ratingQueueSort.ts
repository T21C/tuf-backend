/** Sort keys shared by the difficulty and curation rating queues. */

export const LEVEL_QUEUE_SORTS = [
  'RECENT',
  'DIFF',
  'CLEARS',
  'TOTAL_CLEARS',
  'LIKES',
  'BASESCORE',
  'BPM',
  'TILES',
  'TIME',
  'RANDOM',
] as const;

export const RATING_QUEUE_SORTS = [
  'id',
  'ratings',
  'updatedAt',
  'createdAt',
  ...LEVEL_QUEUE_SORTS,
] as const;

export type LevelQueueSort = (typeof LEVEL_QUEUE_SORTS)[number];
export type RatingQueueSort = (typeof RATING_QUEUE_SORTS)[number];
export type RatingQueueOrder = 'ASC' | 'DESC';

const RATING_QUEUE_SORT_SET = new Set<string>(RATING_QUEUE_SORTS);
const LEVEL_QUEUE_SORT_SET = new Set<string>(LEVEL_QUEUE_SORTS);

export function isLevelQueueSort(value: string): value is LevelQueueSort {
  return LEVEL_QUEUE_SORT_SET.has(value);
}

export function parseRatingQueueSort(value: unknown, fallback: RatingQueueSort): RatingQueueSort {
  const text = String(value ?? '').trim();
  if (RATING_QUEUE_SORT_SET.has(text)) return text as RatingQueueSort;
  const upper = text.toUpperCase();
  if (LEVEL_QUEUE_SORT_SET.has(upper)) return upper as LevelQueueSort;
  return fallback;
}

export function parseRatingQueueOrder(value: unknown): RatingQueueOrder {
  return String(value || '').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
}

/** Unsigned 32-bit seed for RANDOM sort. Missing or invalid values stay unset. */
export function parseRatingQueueSeed(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value >>> 0;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isInteger(parsed) && parsed >= 0) return parsed >>> 0;
  }
  return null;
}

/**
 * Stable reorder: rows follow `orderedLevelIds`, then any level id Elasticsearch did not return.
 * Multiple rows for one level keep their original relative order.
 */
export function orderRowsByLevelIds<T>(
  rows: readonly T[],
  orderedLevelIds: readonly number[],
  levelIdOf: (row: T) => number,
): T[] {
  const buckets = new Map<number, T[]>();
  for (const row of rows) {
    const levelId = levelIdOf(row);
    const list = buckets.get(levelId);
    if (list) list.push(row);
    else buckets.set(levelId, [row]);
  }

  const ordered: T[] = [];
  const placed = new Set<number>();
  for (const levelId of orderedLevelIds) {
    if (placed.has(levelId)) continue;
    const list = buckets.get(levelId);
    if (!list) continue;
    placed.add(levelId);
    ordered.push(...list);
  }
  for (const row of rows) {
    const levelId = levelIdOf(row);
    if (placed.has(levelId)) continue;
    const list = buckets.get(levelId);
    if (!list) continue;
    placed.add(levelId);
    ordered.push(...list);
  }
  return ordered;
}
