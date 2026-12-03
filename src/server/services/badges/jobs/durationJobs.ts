import { QueryTypes } from 'sequelize';
import { getSequelizeForModelGroup } from '@/config/db.js';
import { parseDefinitionBatch } from './definitionBatch.js';
import { affectsDifficulty, changedBounds, durationChange, sparseDurationChange, type CoverageSibling, type DurationDefinition } from './durationChange.js';
import type { SparseLevelColumns } from '@/externalServices/cdcService/levelCoverageColumns.js';
import { sqlScriptLevel } from '../catalog/scriptLevel.js';

/** CDC also sees chart-file syncs and bulk updates that bypass Sequelize hooks. */
export async function enqueueDurationChange(
  levelId: number, before: Record<string, unknown> | null, after: Record<string, unknown> | null,
  sparse?: SparseLevelColumns,
): Promise<void> {
  if (sparse && after && !sparse.after.length) return;
  const db = getSequelizeForModelGroup('badges');
  const [current] = sparse && after && !sparse.after.includes('diffId')
    ? await db.query<{ diffId: number }>('SELECT diffId FROM levels WHERE id = :levelId', {
      replacements: { levelId }, type: QueryTypes.SELECT,
    }) : [];
  const change = sparse ? sparseDurationChange(sparse, before, after, current?.diffId) : durationChange(before, after);
  if (!change) return;
  const definitions = await db.query<DurationDefinition>(
    `SELECT id, identityMode, JSON_UNQUOTE(JSON_EXTRACT(params, '$.expression')) AS expression
     FROM badge_definitions
     WHERE enabled = 1 AND audience = 'player' AND reducer = 'value'
       AND backfill <> 'queue' AND grantMode <> 'manualLock'
       AND JSON_UNQUOTE(JSON_EXTRACT(params, '$.expression')) LIKE '%difficulty%'`,
    { type: QueryTypes.SELECT },
  );
  const candidates = definitions.map(def => ({ def, bounds: changedBounds(def, change) }))
    .filter(candidate => candidate.bounds.length > 0);
  if (!candidates.length) return;
  const ids = [change.before?.difficultyId, change.after?.difficultyId].filter(id => id != null);
  const [difficulties, siblings] = await Promise.all([
    ids.length ? db.query<{ id: number; name: string }>('SELECT id, name FROM difficulties WHERE id IN (:ids)', {
      replacements: { ids }, type: QueryTypes.SELECT,
    }) : [],
    db.query<CoverageSibling>(
      `SELECT d.name, l.levelLengthInMs AS durationMs,
              peer.chartSubgroup = subject.chartSubgroup AS sameChart,
              peer.vfxSubgroup = subject.vfxSubgroup AS sameVfx
       FROM level_link_members subject
       JOIN level_link_members peer ON peer.groupId = subject.groupId AND peer.levelId <> subject.levelId
       JOIN levels l ON l.id = peer.levelId AND ${sqlScriptLevel('l')}
       JOIN difficulties d ON d.id = l.diffId
       WHERE subject.levelId = :levelId`,
      { replacements: { levelId }, type: QueryTypes.SELECT },
    ),
  ]);
  const names = new Map(difficulties.map(d => [d.id, d.name]));
  const affected = candidates.filter(({ bounds }) => affectsDifficulty(bounds, names, siblings));
  if (!affected.length) return;
  await db.transaction(async transaction => {
    // Serialize the first insert as well as merges when multiple level events arrive together.
    await db.query('SELECT id FROM badge_definitions ORDER BY id LIMIT 1 FOR UPDATE', { transaction });
    const [pending] = await db.query<{ id: number; dirt: unknown }>(
      `SELECT id, dirt FROM badge_jobs WHERE scope = 'definitions' AND status = 'pending'
       AND JSON_UNQUOTE(JSON_EXTRACT(dirt, '$.source')) = 'duration'
       ORDER BY id LIMIT 1 FOR UPDATE`, { transaction, type: QueryTypes.SELECT },
    );
    const merged = pending ? parseDefinitionBatch(pending.dirt).expressions : new Map<number, string | undefined>();
    for (const { def } of affected) merged.set(def.id, def.expression);
    const items = [...merged].map(([id, expression]) => ({ id, expression }));
    const dirt = JSON.stringify({ source: 'duration', definitions: items });
    if (pending) {
      await db.query('UPDATE badge_jobs SET dirt = :dirt WHERE id = :id', {
        replacements: { id: pending.id, dirt }, transaction,
      });
    } else {
      await db.query(
        `INSERT INTO badge_jobs (scope, definitionId, ownerKind, replaceState, startFrom, status, dirt, createdAt)
         VALUES ('definitions', :id, 'player', 0, 0, 'pending', :dirt, NOW())`,
        { replacements: { id: items[0].id, dirt }, transaction },
      );
    }
  });
}
