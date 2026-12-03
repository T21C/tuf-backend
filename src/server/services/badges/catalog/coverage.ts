import type { ChartFact } from '../engine/evaluate.js';
import { emptyCatalog, loadScopedPasses, scopedChart, type PlayerRange, type ReadRows } from './scoped.js';
import type { BadgeCatalog } from './load.js';
import { sqlScriptLevel } from './scriptLevel.js';

export type CatalogCoverageFilter = { labels: string[]; maxDurationMs: number };

type CoverageLevel = {
  id: number; diffName: string; durationMs: number;
  groupId: number | null; chartSubgroup: number | null; vfxSubgroup: number | null;
};

const levelColumns = `l.id, d.name AS diffName, l.levelLengthInMs AS durationMs,
  m.groupId, m.chartSubgroup, m.vfxSubgroup`;
const eligible = `${sqlScriptLevel('l')} AND l.levelLengthInMs > 0 AND l.levelLengthInMs < :maxDurationMs`;
const coverageLevels = `
  WITH targets AS (
    SELECT ${levelColumns}
    FROM difficulties d
    JOIN levels l ON l.diffId = d.id
    LEFT JOIN level_link_members m ON m.levelId = l.id
    WHERE d.name IN (:labels) AND ${eligible}
  ), subgroups AS (
    SELECT DISTINCT groupId, chartSubgroup FROM targets WHERE chartSubgroup IS NOT NULL
  )
  SELECT * FROM targets
  UNION ALL
  SELECT ${levelColumns}
  FROM subgroups g
  JOIN level_link_members m ON m.groupId = g.groupId AND m.chartSubgroup = g.chartSubgroup
  JOIN levels l ON l.id = m.levelId
  JOIN difficulties d ON d.id = l.diffId
  WHERE d.name NOT IN (:labels) AND ${eligible}
  ORDER BY id
`;

/** Only the current level, owner and latest clear date can affect a pure difficulty-coverage expression. */
export async function loadCoverageCatalog(
  read: ReadRows,
  coverage: CatalogCoverageFilter,
  playerIds?: number[],
  range?: PlayerRange,
): Promise<BadgeCatalog> {
  const catalog = emptyCatalog();
  if (!coverage.labels.length) return catalog;
  const levels = await read<CoverageLevel>(coverageLevels, coverage);
  const charts = new Map<number, ChartFact>();
  for (const level of levels) {
    const id = Number(level.id);
    const chart = scopedChart(id, level.diffName, Number(level.durationMs));
    catalog.charts.push(chart);
    charts.set(id, chart);
    if (level.groupId != null) {
      catalog.links[id] = {
        groupId: Number(level.groupId),
        chartSubgroup: level.chartSubgroup == null ? null : Number(level.chartSubgroup),
        vfxSubgroup: level.vfxSubgroup == null ? null : Number(level.vfxSubgroup),
      };
    }
  }

  catalog.passes = await loadScopedPasses(read, charts, 'latestPerLevel', playerIds, range);
  return catalog;
}
