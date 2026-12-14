import type { FacetQueryV1 } from '@/misc/utils/search/facetQuery.js';
import { buildFacetDomainClause, combineFacetClauses } from '@/misc/utils/search/facetQuery.js';
import { parseCurationFlow } from '@/misc/utils/data/curationFlow.js';
import { cdnRecognitionPrefixes } from '@/misc/utils/Utility.js';
import {
  resolveCurationTypes,
  resolveDifficultyRange,
  resolveSpecialDifficulties,
  resolveTags,
} from '@/server/services/elasticsearch/search/tools/esQueryBuilder/filterResolvers.js';
import { buildAvailableDlHideClause, buildAvailableDlOnlyClause } from '@/server/services/elasticsearch/search/tools/esQueryBuilder/esQueryLevelFilters.js';
import {
  boolMust,
  boolMustNot,
  boolShould,
  boolShouldOnly,
  idsQuery,
  nestedQuery,
  rangeGt,
  termField,
  termsField,
} from '@/server/services/elasticsearch/search/tools/esQueryBuilder/esQueryPrimitives.js';
import { specLevelCreditsByCreatorId } from '@/server/services/elasticsearch/search/tools/esQueryBuilder/esQuerySpecs.js';

/**
 * Non-text clauses for public level search (deleted/hidden, clears, download,
 * tags, curation, difficulty). Rating queues pass `toRate` or `toCuration`.
 */
export async function buildLevelSearchFilters(
  filters: any = {},
  isSuperAdmin = false,
): Promise<{ must: any[]; should: any[] }> {
  const must: any[] = [];
  const should: any[] = [];

  if (!filters.deletedFilter || filters.deletedFilter === 'hide') {
    must.push(termField('isDeleted', false));
  } else if (filters.deletedFilter === 'only' && isSuperAdmin) {
    must.push(
      boolShouldOnly([termField('isDeleted', true), termField('isHidden', true)]),
    );
  } else if (!isSuperAdmin) {
    must.push(termField('isDeleted', false));
  }

  if (filters.clearedFilter === 'hide') {
    must.push(termField('clears', 0));
  } else if (filters.clearedFilter === 'only') {
    must.push(rangeGt('clears', 0));
  }

  if (filters.availableDlFilter === 'only') {
    must.push(buildAvailableDlOnlyClause(cdnRecognitionPrefixes()));
  } else if (filters.availableDlFilter === 'hide') {
    must.push(buildAvailableDlHideClause(cdnRecognitionPrefixes()));
  }

  const facetQueryV1 = filters.facetQueryV1 as FacetQueryV1 | undefined;
  const hasFacetQuery =
    facetQueryV1 && (facetQueryV1.tags !== undefined || facetQueryV1.curationTypes !== undefined);

  if (filters.curatedTypesFilter === 'only') {
    must.push(termField('isCurated', true));
  } else if (filters.curatedTypesFilter === 'hide') {
    must.push(termField('isCurated', false));
  } else if (
    !hasFacetQuery &&
    filters.curatedTypesFilter &&
    filters.curatedTypesFilter !== 'show'
  ) {
    const curationTypeNames = filters.curatedTypesFilter.split(',').map((name: string) => name.trim());
    if (curationTypeNames.length > 0) {
      const curationTypeIds = await resolveCurationTypes(curationTypeNames);
      if (curationTypeIds.length > 0) {
        must.push(
          nestedQuery(
            'curations',
            boolShould(1, curationTypeIds.map((typeId) => termField('curations.typeIds', typeId))),
          ),
        );
      }
    }
  }

  if (hasFacetQuery && facetQueryV1) {
    const tagClause = facetQueryV1.tags
      ? buildFacetDomainClause(facetQueryV1.tags, 'tags', 'tags.id')
      : null;
    const curationClause = facetQueryV1.curationTypes
      ? buildFacetDomainClause(facetQueryV1.curationTypes, 'curations', 'curations.typeIds')
      : null;
    const combined = combineFacetClauses(tagClause, curationClause, facetQueryV1.combine);
    if (combined) {
      must.push(combined);
    }
  } else if (filters.tagGroups && Object.keys(filters.tagGroups).length > 0) {
    const tagGroups = filters.tagGroups as { [groupKey: string]: number[] };
    const groupQueries = Object.values(tagGroups).map((tagIds: number[]) => {
      if (tagIds.length === 1) {
        return nestedQuery('tags', termField('tags.id', tagIds[0]));
      }

      return nestedQuery(
        'tags',
        boolShould(1, tagIds.map((tagId) => termField('tags.id', tagId))),
      );
    });

    must.push(boolMust(groupQueries));
  } else if (filters.tagsFilter && filters.tagsFilter !== 'show') {
    const tagNames = filters.tagsFilter.split(',').map((name: string) => name.trim());
    if (tagNames.length > 0) {
      const tagIds = await resolveTags(tagNames);
      if (tagIds.length > 0) {
        const tagQueries = tagIds.map((tagId) => nestedQuery('tags', termField('tags.id', tagId)));
        must.push(boolMust(tagQueries));
      }
    }
  }

  if (filters.songId) {
    const songIdValue = parseInt(filters.songId);
    if (!isNaN(songIdValue) && songIdValue > 0) {
      must.push(termField('songId', songIdValue));
    }
  }

  if (filters.byCreatorId) {
    const byCreatorIdValue = parseInt(filters.byCreatorId);
    if (!isNaN(byCreatorIdValue) && byCreatorIdValue > 0) {
      must.push(specLevelCreditsByCreatorId(byCreatorIdValue));
    }
  }

  if (filters.creatorId && !isSuperAdmin) {
    const creatorNested = specLevelCreditsByCreatorId(filters.creatorId);
    if (filters.deletedFilter === 'show') {
      should.push(boolShould(1, [creatorNested, termField('isHidden', false)]));
    } else if (filters.deletedFilter === 'only') {
      should.push(boolMust([creatorNested, termField('isHidden', true)]));
    } else {
      must.push(termField('isHidden', false));
    }
  } else if (isSuperAdmin) {
    if (filters.deletedFilter === 'hide') {
      must.push(termField('isHidden', false));
    }
  } else {
    must.push(termField('isHidden', false));
  }

  if (filters.likedLevelIds?.length > 0) {
    must.push(idsQuery(filters.likedLevelIds));
  }

  const toRateFilter = filters.toRateFilter;
  if (isSuperAdmin && toRateFilter === 'only') {
    must.push(termField('toRate', true));
  } else if (isSuperAdmin && toRateFilter === 'hide') {
    must.push(boolMustNot([termField('toRate', true)]));
  } else if (filters.toRate === true || filters.toRate === 'true') {
    must.push(termField('toRate', true));
  }

  if (filters.toCuration === true || filters.toCuration === 'true') {
    must.push(termField('toCuration', true));
  }
  const curationFlow = parseCurationFlow(filters.curationFlow);
  if (curationFlow) {
    must.push(termField('curationFlow', curationFlow));
  }

  if (filters.pguRange || filters.specialDifficulties?.length > 0) {
    const difficultyConditions = [];
    // Rating queue charts are still unranked. Match the live manager and community averages.
    const matchDifficultyIds = (ids: number[]) => (
      filters.ratingAverageDifficulty
        ? boolShould(1, [
            termsField('rating.averageDifficultyId', ids),
            termsField('rating.communityDifficultyId', ids),
          ])
        : termsField('diffId', ids)
    );

    if (filters.pguRange) {
      const { from, to } = filters.pguRange;
      const pguIds = await resolveDifficultyRange(from, to);
      if (pguIds.length > 0) {
        difficultyConditions.push(matchDifficultyIds(pguIds));
      }
    }

    if (filters.specialDifficulties?.length > 0) {
      const specialIds = await resolveSpecialDifficulties(filters.specialDifficulties);
      if (specialIds.length > 0) {
        difficultyConditions.push(matchDifficultyIds(specialIds));
      }
    }

    if (difficultyConditions.length > 0) {
      must.push(boolShould(1, difficultyConditions));
    }
  }

  return { must, should };
}
