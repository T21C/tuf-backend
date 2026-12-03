import { setImmediate } from 'node:timers/promises';
import type { estypes } from '@elastic/elasticsearch';
import client from '@/config/elasticsearch.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { optimizeQueryForScroll } from '@/server/services/elasticsearch/search/tools/scrollHelpers.js';
import {
  ES_MAX_RESULT_WINDOW,
  exceedsMaxResultWindow,
  normalizeResultWindow,
} from '@/server/services/elasticsearch/search/tools/resultWindow.js';

/** Id-only pages used to walk past `from` once it exceeds Elasticsearch's result window. */
const ID_ONLY_PAGE = 1000;

/**
 * Furthest offset we will walk. Beyond this a request would issue hundreds of
 * searches; the caller gets an empty page and the real total instead.
 */
const MAX_DEEP_OFFSET = 100_000;

export type EsHit = {
  _id?: string | null;
  _source?: unknown;
  sort?: Array<string | number | boolean | null>;
};

type EsSearchBody = estypes.SearchResponse<unknown>;

export type ElasticPageSource = boolean | string[];

export type ElasticPageArgs = {
  label: string;
  index: string;
  query: unknown;
  sort: estypes.Sort;
  from: number;
  size: number;
  trackScores?: boolean;
  source?: ElasticPageSource;
};

function queryForDeepPage(query: unknown): unknown {
  if (query == null || typeof query !== 'object') return query;
  try {
    return optimizeQueryForScroll(query);
  } catch (error) {
    logger.warn('ES deep page kept the original query', error);
    return query;
  }
}

function totalHits(total: number | { value?: number } | null | undefined): number {
  if (typeof total === 'number') return total;
  if (total && typeof total.value === 'number') return total.value;
  return 0;
}

function asSortList(sort: estypes.Sort | undefined): unknown[] {
  if (sort == null) return [];
  return Array.isArray(sort) ? [...sort] : [sort];
}

function withIdTiebreaker(sort: unknown[]): unknown[] {
  const hasId = sort.some((clause) => clause != null && typeof clause === 'object' && 'id' in clause);
  if (hasId) return sort;
  return [...sort, { id: 'desc' }];
}

async function runSearch(body: estypes.SearchRequest): Promise<EsSearchBody> {
  return await client.search(body) as EsSearchBody;
}

/**
 * Page past Elasticsearch's max_result_window without downloading `_source`
 * for the skipped prefix. Skip pages are ids and sort values only; the
 * requested window is loaded afterwards, in chunks that each stay inside the
 * result window.
 */
export async function fetchDeepSearchPage(args: {
  label: string;
  index: string;
  query: unknown;
  sort: estypes.Sort;
  offset: number;
  limit: number;
  trackScores?: boolean;
  source?: ElasticPageSource;
}): Promise<{ hits: EsHit[]; total: number }> {
  const sort = withIdTiebreaker(asSortList(args.sort));
  let total = 0;
  let totalKnown = false;

  if (args.offset > MAX_DEEP_OFFSET) {
    logger.warn('ES deep page offset exceeds walk cap', {
      label: args.label,
      offset: args.offset,
      limit: args.limit,
      cap: MAX_DEEP_OFFSET,
    });
    const counted = await runSearch({
      index: args.index,
      query: args.query,
      size: 0,
      track_total_hits: true,
      _source: false,
    } as estypes.SearchRequest);
    return { hits: [], total: totalHits(counted.hits?.total) };
  }

  let searchAfter: EsHit['sort'] | undefined;
  let skipped = 0;

  while (skipped < args.offset) {
    const pageSize = Math.min(ID_ONLY_PAGE, args.offset - skipped);
    const result = await runSearch({
      index: args.index,
      query: args.query,
      sort,
      size: pageSize,
      _source: false,
      track_total_hits: !totalKnown,
      track_scores: false,
      ...(searchAfter ? { search_after: searchAfter } : {}),
    } as estypes.SearchRequest);

    const hits = (result.hits?.hits ?? []) as EsHit[];
    if (!totalKnown) {
      total = totalHits(result.hits?.total);
      totalKnown = true;
    }
    if (hits.length === 0) return { hits: [], total };

    skipped += hits.length;
    const lastSort = hits[hits.length - 1]?.sort;
    if (!lastSort || lastSort.length === 0) {
      logger.error('ES deep page hit is missing sort values', {
        label: args.label,
        offset: args.offset,
        skipped,
      });
      return { hits: [], total };
    }
    searchAfter = lastSort;
    if (hits.length < pageSize) return { hits: [], total };
    await setImmediate();
  }

  const collected: EsHit[] = [];
  let remaining = args.limit;
  while (remaining > 0) {
    const pageSize = Math.min(ES_MAX_RESULT_WINDOW, remaining);
    const result = await runSearch({
      index: args.index,
      query: args.query,
      sort,
      size: pageSize,
      track_total_hits: !totalKnown,
      track_scores: args.trackScores === true,
      ...(searchAfter ? { search_after: searchAfter } : {}),
      _source: args.source === undefined ? true : args.source,
    } as estypes.SearchRequest);

    const hits = (result.hits?.hits ?? []) as EsHit[];
    if (!totalKnown) {
      total = totalHits(result.hits?.total);
      totalKnown = true;
    }
    if (hits.length === 0) break;

    collected.push(...hits);
    remaining -= hits.length;
    if (hits.length < pageSize || remaining <= 0) break;

    const lastSort = hits[hits.length - 1]?.sort;
    if (!lastSort || lastSort.length === 0) {
      logger.error('ES deep page hit is missing sort values', {
        label: args.label,
        offset: args.offset,
        collected: collected.length,
      });
      break;
    }
    searchAfter = lastSort;
    await setImmediate();
  }

  return { hits: collected, total };
}

/**
 * Paged Elasticsearch search.
 * Windows that fit in `index.max_result_window` use `from`/`size`.
 * Past that, the same query walks with `search_after` instead of failing
 * with "Result window is too large".
 */
export async function searchElasticPage(args: ElasticPageArgs): Promise<{ hits: EsHit[]; total: number }> {
  const {from, size} = normalizeResultWindow(args.from, args.size);

  if (size === 0) {
    const counted = await runSearch({
      index: args.index,
      query: args.query,
      size: 0,
      track_total_hits: true,
      _source: false,
    } as estypes.SearchRequest);
    return { hits: [], total: totalHits(counted.hits?.total) };
  }

  if (!exceedsMaxResultWindow(from, size)) {
    const result = await runSearch({
      index: args.index,
      query: args.query,
      sort: args.sort,
      from,
      size,
      track_total_hits: true,
      ...(args.trackScores ? { track_scores: true } : {}),
      ...(args.source === undefined ? {} : { _source: args.source }),
    } as estypes.SearchRequest);
    return {
      hits: (result.hits?.hits ?? []) as EsHit[],
      total: totalHits(result.hits?.total),
    };
  }

  return fetchDeepSearchPage({
    label: args.label,
    index: args.index,
    query: queryForDeepPage(args.query),
    sort: args.sort,
    offset: from,
    limit: size,
    trackScores: args.trackScores,
    source: args.source,
  });
}
