export type DifficultyLevelKind = 'clear' | 'wf' | 'pp';
export type DifficultyPage = { kind: DifficultyLevelKind; offset: number; limit: number };
type Query = <T>(sql: string, replacements: Record<string, unknown>) => Promise<T[]>;
type Chart = { id: number; song: string; artist: string };

export function parseDifficultyPage(query: Record<string, unknown>): DifficultyPage | null {
  const { kind = 'clear', offset = '0', limit = '20' } = query;
  if (kind !== 'clear' && kind !== 'wf' && kind !== 'pp') return null;
  if (typeof offset !== 'string' || !/^\d+$/.test(offset) || !Number.isSafeInteger(Number(offset))) return null;
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) return null;
  return { kind, offset: Number(offset), limit: Number(limit) };
}

// Same priority as engine/difficultyAt: valid rerate at upload time, then snapshot, then current.
const validRerate = 'h.levelId = l.id AND h.previousDiffId IS NOT NULL AND h.newDiffId IS NOT NULL AND h.createdAt IS NOT NULL';
const historicalDifficulty = `COALESCE(
  (SELECT h.newDiffId FROM level_rerate_histories h
   WHERE ${validRerate} AND h.createdAt <= p.vidUploadTime ORDER BY h.createdAt DESC, h.id DESC LIMIT 1),
  (SELECT h.previousDiffId FROM level_rerate_histories h
   WHERE ${validRerate} AND p.vidUploadTime IS NOT NULL ORDER BY h.createdAt, h.id LIMIT 1),
  s.diffId, l.diffId)`;

const visiblePlayerPass = `p.playerId = :playerId AND IFNULL(p.isHidden, 0) = 0 AND IFNULL(p.isDeleted, 0) = 0
  AND IFNULL(l.isHidden, 0) = 0 AND IFNULL(l.isDeleted, 0) = 0`;

/** Summary and detail both accept a public clear at its current or historical special difficulty. */
export const specialDifficultyClearCountsSql = `
  WITH special AS (
    SELECT id FROM difficulties WHERE UPPER(TRIM(name)) IN ('QQ', 'CENSORED', 'IMPOSSIBLE')
      OR UPPER(TRIM(name)) LIKE 'QQ (%' OR UPPER(TRIM(name)) LIKE 'QQ(%'
  ), special_passes AS (
    SELECT l.id AS levelId, l.diffId, ${historicalDifficulty} AS atDiffId
    FROM passes p JOIN levels l ON l.id = p.levelId
    LEFT JOIN pass_badge_snapshots s ON s.passId = p.id
    WHERE ${visiblePlayerPass}
      AND (l.diffId IN (SELECT id FROM special) OR s.diffId IN (SELECT id FROM special)
        OR EXISTS (SELECT 1 FROM level_rerate_histories h WHERE ${validRerate}
          AND (h.previousDiffId IN (SELECT id FROM special) OR h.newDiffId IN (SELECT id FROM special))))
  ), memberships AS (
    SELECT levelId, diffId FROM special_passes WHERE diffId IN (SELECT id FROM special)
    UNION
    SELECT levelId, atDiffId AS diffId FROM special_passes WHERE atDiffId IN (SELECT id FROM special)
  ) SELECT diffId, COUNT(*) AS count FROM memberships GROUP BY diffId`;

// Mirrors judgement.isAncientPlaceholder. A missing sheet is not the legacy 5/40/5 placeholder.
const purePerfect = `p.accuracy >= :ppThreshold AND NOT (
  IFNULL(j.ePerfect, 0) = 5 AND IFNULL(j.perfect, 0) = 40 AND IFNULL(j.lPerfect, 0) = 5 AND
  IFNULL(j.earlySingle, 0) = 0 AND IFNULL(j.perfectMinus, 0) = 0 AND
  IFNULL(j.perfectPlus, 0) = 0 AND IFNULL(j.lateSingle, 0) = 0)`;

function proofIds(value: unknown): number[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.map(Number).filter(id => Number.isSafeInteger(id) && id > 0) : [];
}

export async function readDifficultyLevels(
  read: Query, playerId: number, difficultyId: number, page: DifficultyPage,
): Promise<{ levels: Chart[]; total: number }> {
  const [difficulty] = await read<{ name: string }>('SELECT name FROM difficulties WHERE id = :difficultyId', { difficultyId });
  if (!difficulty) return { levels: [], total: 0 };
  const token = difficulty.name.trim().split(/[\s(]/, 1)[0].toLowerCase();
  const quantum = /^([gu])q([0-4])$/.exec(token);
  const special = ['impossible', 'censored', 'qq'].includes(token);
  const { kind, offset, limit } = page;
  const historical = special || Boolean(quantum && kind !== 'clear');
  const replacements: Record<string, unknown> = { playerId, difficultyId, offset, limit, ppThreshold: 1 - 1e-9 };
  const joins: string[] = [];
  if (historical) joins.push('LEFT JOIN pass_badge_snapshots s ON s.passId = p.id');
  if (kind === 'pp') joins.push('LEFT JOIN judgements j ON j.id = p.id');

  const current = 'l.diffId = :difficultyId';
  const conditions: string[] = [];
  if (historical) conditions.push(`${historicalDifficulty} = :difficultyId`);
  if (!historical || kind === 'clear') conditions.push(current);
  if (quantum && kind !== 'pp') {
    const first = Number(quantum[2]) * 4 + 1;
    replacements.ratedNames = Array.from({ length: 4 }, (_, i) => quantum[1].toUpperCase() + (first + i));
    joins.push('JOIN difficulties d ON d.id = l.diffId');
    conditions.push('UPPER(d.name) IN (:ratedNames)');
    if (kind === 'wf') conditions.push(current);
  }
  if (historical && kind !== 'clear') {
    // A stored proof can still identify a qualifying public clear after the catalog changes.
    const states = await read<{ provingPassIds: unknown }>(`
      SELECT b.provingPassIds FROM badge_states b
      JOIN badge_definitions d ON d.id = b.definitionId AND d.audience = 'player' AND d.enabled = 1
      WHERE b.ownerType = 'player' AND b.ownerId = :playerId AND b.tier > 0 AND d.slug = :slug`,
    { playerId, slug: `${kind}-${token}` });
    const ids = proofIds(states[0]?.provingPassIds);
    if (ids.length) {
      replacements.proofIds = ids;
      conditions.push('p.id IN (:proofIds)');
    }
  }

  const quantumClear = quantum && kind === 'clear';
  const merit = kind === 'pp' ? purePerfect : kind === 'wf' ? 'p.isWorldsFirst = 1 AND p.speed = 1' : '1=1';
  // A quantum cell shows WFs on its four ranks and the still-unrated tier if any exist.
  // Without any WFs it retains ordinary clears on its own difficulty, just like the profile header.
  const scope = quantumClear ? `WHERE CASE WHEN EXISTS (SELECT 1 FROM candidates WHERE wf = 1)
    THEN wf = 1 ELSE diffId = :difficultyId END` : '';
  const rows = await read<Chart & { total: number }>(`
    WITH candidates AS (
      SELECT l.id, l.song, l.artist${quantumClear ? ', l.diffId, p.isWorldsFirst AS wf' : ''}
      FROM passes p JOIN levels l ON l.id = p.levelId
      ${joins.join('\n')}
      WHERE ${visiblePlayerPass} AND (${merit}) AND (${conditions.join(' OR ')})
    ), matching_levels AS (SELECT DISTINCT id, song, artist FROM candidates ${scope}),
    level_page AS (SELECT * FROM matching_levels ORDER BY id LIMIT :limit OFFSET :offset)
    SELECT level_page.id, level_page.song, level_page.artist, tally.total
    FROM (SELECT COUNT(*) AS total FROM matching_levels) tally LEFT JOIN level_page ON 1=1 ORDER BY level_page.id`, replacements);
  return {
    levels: rows.filter(row => row.id != null).map(row => ({ id: Number(row.id), song: row.song || '', artist: row.artist || '' })),
    total: Number(rows[0]?.total) || 0,
  };
}
