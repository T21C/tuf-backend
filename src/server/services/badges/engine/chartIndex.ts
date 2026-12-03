import { throwIfBadgeCancelled } from '../jobs/cancelSignal.js';
import type { ChartFact } from './evaluate.js';

const byCatalog = new WeakMap<ChartFact[], ReadonlyMap<number, ChartFact>>();

/** Each catalog load creates a new chart array, shared by every owner in that job. */
export function chartsById(charts: ChartFact[]): ReadonlyMap<number, ChartFact> {
  const cached = byCatalog.get(charts);
  if (cached) return cached;
  const index = new Map<number, ChartFact>();
  for (const chart of charts) {
    throwIfBadgeCancelled();
    index.set(chart.id, chart);
  }
  byCatalog.set(charts, index);
  return index;
}
