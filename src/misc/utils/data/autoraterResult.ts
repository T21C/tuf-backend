const tierPattern = '(?:P0|[PGU](?:[1-9]|1[0-9]|20)|Impossible|Censored)';
const average = new RegExp(`^(${tierPattern})(?: (low|mid|high))?$`);
const components = `${tierPattern}(?:, ${tierPattern})*`;
const display = new RegExp(`^(${tierPattern})(?: (?:low|mid|high))? \\((${components})\\)$`);

export type AutoraterRatingResult = {
  tufid: number;
  rating_result: string;
  avg: string;
} & ({models: {id: string; tier: string}[]} | {rr: string; v2: string; v21: string; v22?: string});

const legacyModelFields = ['rr', 'v2', 'v21', 'v22'] as const;

export function hasLegacyAutoraterFields(result: Record<string, unknown>): boolean {
  return legacyModelFields.some(key => Object.hasOwn(result, key));
}

/** Read the ordered tiers from a compact result and verify them against its display string. */
export function parseCompactAutoraterResult(result: Record<string, unknown>) {
  if (typeof result.rating_result !== 'string' || result.rating_result.length > 255 || typeof result.avg !== 'string') {
    return null;
  }
  const match = display.exec(result.rating_result);
  const tier = match?.[1];
  const labels = match?.[2]?.split(', ');
  if (!tier || !labels || result.rating_result !== `${result.avg} (${labels.join(', ')})`) return null;

  if (Object.hasOwn(result, 'models')) {
    const models = result.models;
    if (!Array.isArray(models) || models.length !== labels.length) return null;
    const ids = new Set<string>();
    for (const [i, model] of models.entries()) {
      if (!model || typeof model !== 'object' || typeof model.id !== 'string' || model.tier !== labels[i]) return null;
      if (!model.id.trim() || ids.has(model.id)) return null;
      ids.add(model.id);
    }
  } else {
    // Before the ordered model list, the API exposed these tiers in a fixed display order.
    const fields = Object.hasOwn(result, 'v22') ? legacyModelFields : legacyModelFields.slice(0, -1);
    if (fields.length !== labels.length || !fields.every((key, i) => result[key] === labels[i])) return null;
  }
  return {tier, avg: result.avg, labels};
}

/** Reject mismatched charts or partial responses before replacing a saved rating. */
export function validateAutoraterResult(value: unknown, levelId: number): AutoraterRatingResult {
  if (!value || typeof value !== 'object') throw new Error('Invalid AutoRater result');
  const result = value as Record<string, unknown>;
  if (result.tufid !== levelId || !parseCompactAutoraterResult(result)) {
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
