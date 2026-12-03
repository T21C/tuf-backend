import {tournamentIndexName} from '@/config/elasticsearch.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {searchElasticPage} from '@/server/services/elasticsearch/search/tools/deepSearchPage.js';
import {
  buildTournamentSearchQuery,
  buildTournamentSearchSort,
  parseTournamentLimit,
  parseTournamentOffset,
  type TournamentSearchOptions,
} from './tournamentSearchQuery.js';

export type {TournamentSearchOptions};

export type TournamentSearchResult = {
  total: number;
  ids: number[];
  offset: number;
  limit: number;
};

export async function searchTournaments(
  options: TournamentSearchOptions = {},
): Promise<TournamentSearchResult> {
  const offset = parseTournamentOffset(options.offset);
  const limit = parseTournamentLimit(options.limit);
  const query = buildTournamentSearchQuery({
    q: options.q?.trim() || undefined,
    status: options.status,
    includeHidden: options.includeHidden,
    includeDraft: options.includeDraft,
  });
  const sort = buildTournamentSearchSort();

  try {
    const page = await searchElasticPage({
      label: 'tournaments',
      index: tournamentIndexName,
      query,
      sort,
      from: offset,
      size: limit,
      source: false,
    });
    const total = page.total;
    const ids = page.hits
      .map(hit => Number(hit._id))
      .filter(id => Number.isFinite(id) && id > 0);
    return {total, ids, offset, limit};
  } catch (error) {
    logger.error('Tournament search failed:', error);
    throw error;
  }
}
