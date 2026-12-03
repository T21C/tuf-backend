/** Elasticsearch default `index.max_result_window`. `from + size` must stay at or under this. */
export const ES_MAX_RESULT_WINDOW = 10_000;

export type ResultWindowMode = 'from-size' | 'search-after';

/** Clamp a requested page so the window check and the search use the same integers. */
export function normalizeResultWindow(from: number, size: number): {from: number; size: number} {
  const start = Number.isFinite(from) ? Math.max(0, Math.floor(from)) : 0;
  const count = Number.isFinite(size) ? Math.max(0, Math.floor(size)) : 0;
  return {from: start, size: count};
}

/** True when a `from`/`size` search would be rejected with "Result window is too large". */
export function exceedsMaxResultWindow(from: number, size: number): boolean {
  const window = normalizeResultWindow(from, size);
  return window.from + window.size > ES_MAX_RESULT_WINDOW;
}

/**
 * `from-size` while the page fits in the result window.
 * `search-after` once `from + size` would be rejected (the logged failure was 10001).
 */
export function resultWindowMode(from: number, size: number): ResultWindowMode {
  return exceedsMaxResultWindow(from, size) ? 'search-after' : 'from-size';
}
