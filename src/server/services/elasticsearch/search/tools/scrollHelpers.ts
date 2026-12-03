/**
 * Deep pages (past `index.max_result_window`) rewrite a leading wildcard that
 * is not also a trailing wildcard into a match_phrase. Seeded random_score
 * sorts stay on the same search_after walk as every other sort.
 */
export function optimizeQueryForScroll(searchQuery: any): any {
  const optimizedQuery = JSON.parse(JSON.stringify(searchQuery));

  if (optimizedQuery.bool?.should) {
    optimizedQuery.bool.should = optimizedQuery.bool.should.map((should: any) => {
      if (should.wildcard) {
        Object.keys(should.wildcard).forEach(field => {
          const value = should.wildcard[field].value;
          if (value.startsWith('*') && !value.endsWith('*')) {
            should.match_phrase = {
              [field]: value.substring(1),
            };
            delete should.wildcard;
          }
        });
      }
      return should;
    });
  }

  // function_score wrapper (seeded random) — optimize the inner bool query
  if (optimizedQuery.function_score?.query?.bool?.should) {
    optimizedQuery.function_score.query = optimizeQueryForScroll(optimizedQuery.function_score.query);
  }

  return optimizedQuery;
}
