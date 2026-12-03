import { playerCollectionPlan } from '../engine/collectionExpr.js';
import type { ChartFact } from '../engine/evaluate.js';
import type { BadgeDraft } from '../engine/params.js';
import { throwIfBadgeCancelled } from '../jobs/cancelSignal.js';
import type { BadgeCatalog } from './load.js';
import { emptyCatalog, loadScopedPasses, scopedChart, type PlayerRange, type ReadRows } from './scoped.js';
import { sqlScriptLevel } from './scriptLevel.js';

export type CollectionScope = { references: boolean; curations: string[]; packs: number[]; readsClearRows: boolean };

/** Narrow a job only when the recognized collections supply every fact its definitions read. */
export function collectionScope(definitions: BadgeDraft[]): CollectionScope | undefined {
  if (!definitions.length) return undefined;
  let references = false;
  let readsClearRows = false;
  const curations = new Set<string>();
  const packs = new Set<number>();
  for (const def of definitions) {
    const plan = playerCollectionPlan(def);
    if (!plan) return;
    readsClearRows ||= plan.readsClearRows;
    switch (plan.target.kind) {
      case 'reference': references = true; break;
      case 'curation': curations.add(plan.target.name); break;
      case 'pack': packs.add(def.params.packId ?? 0); break;
    }
  }
  return { references, curations: [...curations], packs: [...packs], readsClearRows };
}

type Membership = {
  levelId: number; diffName: string; durationMs: number | null;
  source: 'reference' | 'curation' | 'pack'; name: string | null; countsForLevel: number | null; packId: number | null;
};

export async function loadCollectionCatalog(
  read: ReadRows, scope: CollectionScope, playerIds?: number[], range?: PlayerRange,
): Promise<BadgeCatalog> {
  const catalog = emptyCatalog();
  const sources: string[] = [];
  if (scope.references) sources.push(
    "SELECT DISTINCT levelId, 'reference' AS source, NULL AS name, NULL AS countsForLevel, NULL AS packId FROM `references`",
  );
  if (scope.curations.length) sources.push(`
    SELECT c.levelId, 'curation' AS source, ct.name,
      EXISTS (SELECT 1 FROM curations counted
              JOIN curation_curation_types typed ON typed.curationId = counted.id
              WHERE counted.levelId = c.levelId AND IFNULL(counted.isDuplicate, 0) = 0) AS countsForLevel,
      NULL AS packId
    FROM curation_types ct
    JOIN curation_curation_types j ON j.typeId = ct.id
    JOIN curations c ON c.id = j.curationId
    WHERE ct.name IN (:curations)`);
  if (scope.packs.length) sources.push(`
    SELECT levelId, 'pack' AS source, NULL AS name, NULL AS countsForLevel, packId
    FROM level_pack_items WHERE packId IN (:packs) AND type = 'level' AND levelId IS NOT NULL`);
  if (!sources.length) return catalog;
  const members = await read<Membership>(`
    SELECT m.*, d.name AS diffName, l.levelLengthInMs AS durationMs
    FROM (${sources.join('\nUNION ALL\n')}) m
    JOIN levels l ON l.id = m.levelId AND ${sqlScriptLevel('l')}
    JOIN difficulties d ON d.id = l.diffId`, { curations: scope.curations, packs: scope.packs });
  const charts = new Map<number, ChartFact>();
  for (const member of members) {
    throwIfBadgeCancelled();
    const id = Number(member.levelId);
    let chart = charts.get(id);
    if (!chart) {
      chart = scopedChart(id, member.diffName, member.durationMs == null ? null : Number(member.durationMs));
      charts.set(id, chart);
    }
    if (member.source === 'reference') chart.isReference = true;
    if (member.source === 'curation') {
      // Duplicate-only curations still count on clear rows but are excluded from the required levels.
      chart.curationNames.push(member.name!);
      chart.curationCounts = Boolean(Number(member.countsForLevel));
    }
    if (member.source === 'pack') (catalog.packLevels[Number(member.packId)] ??= []).push(id);
  }
  catalog.charts = [...charts.values()];
  // Counting clear rows needs all repeats and proof IDs. Membership only needs the latest clear for forward rules.
  catalog.passes = await loadScopedPasses(read, charts, scope.readsClearRows ? 'all' : 'latestPerLevel', playerIds, range);
  return catalog;
}
