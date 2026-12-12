/** Level-list filters shared by the difficulty and curation rating queues. */

export type ShowHideOnly = 'show' | 'hide' | 'only';

export interface RatingQueueLevelFilters {
  pguFrom: string | null;
  pguTo: string | null;
  specialDifficulties: string[];
  clearedFilter: ShowHideOnly;
  availableDlFilter: ShowHideOnly;
  facetQuery: string | null;
}

export function emptyRatingQueueLevelFilters(): RatingQueueLevelFilters {
  return {
    pguFrom: null,
    pguTo: null,
    specialDifficulties: [],
    clearedFilter: 'show',
    availableDlFilter: 'show',
    facetQuery: null,
  };
}

function parseShowHideOnly(value: unknown): ShowHideOnly {
  const text = String(value || '').trim();
  if (text === 'hide' || text === 'only') return text;
  return 'show';
}

function parseNameList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((part) => String(part).trim()).filter(Boolean);
  }
  if (typeof value !== 'string') return [];
  return value.split(',').map((part) => part.trim()).filter(Boolean);
}

function parsePguBound(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text : null;
}

/** `pguRange` is `from,to` (difficulty names). Either bound alone is ignored. */
export function parseRatingQueueLevelFilters(
  query: Record<string, unknown>,
): RatingQueueLevelFilters {
  let pguFrom: string | null = null;
  let pguTo: string | null = null;
  if (typeof query.pguRange === 'string' && query.pguRange.includes(',')) {
    const [from, to] = query.pguRange.split(',');
    pguFrom = parsePguBound(from);
    pguTo = parsePguBound(to);
    if (!pguFrom || !pguTo) {
      pguFrom = null;
      pguTo = null;
    }
  }

  const facetQuery = typeof query.facetQuery === 'string' ? query.facetQuery.trim() : '';

  return {
    pguFrom,
    pguTo,
    specialDifficulties: parseNameList(query.specialDifficulties),
    clearedFilter: parseShowHideOnly(query.clearedFilter),
    availableDlFilter: parseShowHideOnly(query.availableDlFilter),
    facetQuery: facetQuery || null,
  };
}

export function ratingQueueLevelFiltersActive(filters: RatingQueueLevelFilters): boolean {
  return Boolean(
    (filters.pguFrom && filters.pguTo)
    || filters.specialDifficulties.length > 0
    || filters.clearedFilter !== 'show'
    || filters.availableDlFilter !== 'show'
    || filters.facetQuery,
  );
}
