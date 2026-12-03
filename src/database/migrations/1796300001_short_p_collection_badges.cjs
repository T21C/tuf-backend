'use strict';

const migration = 'short-p-collection-badges';

// Drain the previous badge worker before migrating. Start the upgraded worker
// afterwards so only a worker that understands bounded difficulty claims this batch.

const targetTiers = new Map();
for (let tier = 0; tier <= 20; tier += 1) {
  for (const series of ['p75', 'pall']) targetTiers.set(`${series}-p${tier}`, `P${tier}`);
}

// Narrowly recognize a single-tier coverage rule; all numeric policy comes from the stored definition.
// The marker is only for validating structure. The edit itself preserves the original expression's text.
const coverageRule = /^\s*result\s*\(\s*@\s*\.\s*total\s*>=\s*(\d+)\s*&&\s*@\s*\.\s*ratio\s*>=\s*(\d+(?:\.\d+)?)\s*\?\s*1\s*:\s*0\s*,\s*@\s*\.\s*cleared\s*,\s*0\s*,\s*@\s*\.\s*total\s*\)\s*$/;

function boundCoverage(source, tier) {
  if (typeof source !== 'string' || source.includes('@')) return null;
  const call = new RegExp(`\\bdifficulty\\s*\\(\\s*"${tier}"\\s*\\)`, 'g');
  const match = coverageRule.exec(source.replace(call, '@'));
  if (!match) return null;
  const reopenBelow = Number(match[1]);
  if (!Number.isSafeInteger(reopenBelow) || reopenBelow < 1 || Number(match[2]) > 1) return null;
  return {
    previousExpression: source,
    expression: source.replace(call, (text) => text.slice(0, -1) + ', 1200000)'),
    reopenBelow,
  };
}

async function change(queryInterface, Sequelize, direction) {
  const db = queryInterface.sequelize;
  const upgrading = direction === 'up';
  await db.transaction(async (transaction) => {
    // Restrict undo to the latest upgrade, including installations that already had custom rules.
    let upgraded;
    if (!upgrading) {
      const [job] = await db.query(
        `SELECT id, dirt FROM badge_jobs WHERE scope = 'definitions'
         AND JSON_UNQUOTE(JSON_EXTRACT(dirt, '$.migration')) = :migration
         ORDER BY id DESC LIMIT 1`,
        { transaction, type: Sequelize.QueryTypes.SELECT, replacements: { migration } },
      );
      const batch = typeof job?.dirt === 'string' ? JSON.parse(job.dirt) : job?.dirt;
      if (batch?.direction !== 'up' || batch.rolledBack) return;
      upgraded = new Map(batch.definitions.map((item) => [item.id, item]));
      // Close this run even when all its definitions were edited and there is no inverse job to enqueue.
      await db.query(`UPDATE badge_jobs SET dirt = JSON_SET(dirt, '$.rolledBack', 1) WHERE id = :id`, {
        transaction, replacements: { id: job.id },
      });
    }
    const rows = await db.query(
      `SELECT id, slug, JSON_UNQUOTE(JSON_EXTRACT(params, '$.expression')) AS expression
       FROM badge_definitions
       WHERE audience = 'player' AND reducer = 'value' AND slug IN (:slugs)
       ORDER BY id FOR UPDATE`,
      { transaction, type: Sequelize.QueryTypes.SELECT, replacements: { slugs: [...targetTiers.keys()] } },
    );
    const definitions = [];
    for (const row of rows) {
      let edit;
      if (upgrading) {
        edit = boundCoverage(row.expression, targetTiers.get(row.slug));
      } else {
        const applied = upgraded.get(row.id);
        if (applied?.expression === row.expression && typeof applied?.previousExpression === 'string') {
          edit = { expression: applied.previousExpression };
        }
      }
      if (!edit) continue;
      await db.query(
        `UPDATE badge_definitions SET params = JSON_SET(params, '$.expression', :expression), updatedAt = NOW()
         WHERE id = :id`,
        { transaction, replacements: { expression: edit.expression, id: row.id } },
      );
      definitions.push({ id: row.id, ...edit });
    }
    if (!definitions.length) return;
    // The batch shares catalog and owner work for all 42 definitions. Preserve grant history.
    const dirt = JSON.stringify({ migration, direction, definitions });
    await db.query(
      `INSERT INTO badge_jobs (scope, definitionId, ownerKind, replaceState, status, dirt, createdAt)
       VALUES ('definitions', :anchor, 'player', 0, 'pending', CAST(:dirt AS JSON), NOW())`,
      { transaction, replacements: { anchor: definitions[0].id, dirt } },
    );
  });
}

module.exports = {
  up: (queryInterface, Sequelize) => change(queryInterface, Sequelize, 'up'),
  down: (queryInterface, Sequelize) => change(queryInterface, Sequelize, 'down'),
};
