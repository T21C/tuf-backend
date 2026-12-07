const tierPattern = '(?:P0|[PGU](?:[1-9]|1[0-9]|20)|Impossible|Censored)';
const tier = new RegExp(`^${tierPattern}$`);
const average = new RegExp(`^(${tierPattern})(?: (low|mid|high))?$`);
const components = `${tierPattern}(?:, ${tierPattern}){2,3}`;
const display = new RegExp(`^(${tierPattern})(?: (?:low|mid|high))? \\((${components})\\)$`);

export interface AutoraterRatingResult {
  tufid: number;
  rating_result: string;
  avg: string;
  rr: string;
  v2: string;
  v21: string;
  v22?: string;
}

/** Reject mismatched charts or partial responses before replacing a saved rating. */
export function validateAutoraterResult(value: unknown, levelId: number): AutoraterRatingResult {
  if (!value || typeof value !== 'object') throw new Error('Invalid AutoRater result');
  const result = value as Record<string, unknown>;
  const labels = [result.rr, result.v2, result.v21];
  if (Object.hasOwn(result, 'v22')) labels.push(result.v22);
  if (result.tufid !== levelId || typeof result.avg !== 'string' || !average.test(result.avg)
    || !labels.every(label => typeof label === 'string' && tier.test(label))
    || typeof result.rating_result !== 'string' || result.rating_result.length > 255
    || result.rating_result !== `${result.avg} (${labels.join(', ')})`
    || !display.test(result.rating_result)) {
    throw new Error('Invalid AutoRater result');
  }
  return value as AutoraterRatingResult;
}

/** Count the machine's AVG as one vote, regardless of the number of components. */
export function ratingForAverage(rating: string, userId: string, autoraterId?: string): string {
  if (!autoraterId || userId !== autoraterId) return rating;
  return display.exec(rating)?.[1] ?? rating;
}

/** Stored model labels in display order, including V2.2 on historical votes. */
export function autoraterModelLabels(rating: string | null | undefined): string[] | null {
  const match = display.exec(String(rating ?? '').trim());
  return match?.[2]?.split(', ') ?? null;
}

/** low / mid / high from an AVG or V2 display string. */
export function autoraterLean(rating: string | null | undefined): 'low' | 'mid' | 'high' | null {
  const head = String(rating ?? '').trim().split(' (')[0];
  const value = average.exec(head)?.[2]?.toLowerCase();
  if (value === 'low' || value === 'mid' || value === 'high') return value;
  return null;
}
