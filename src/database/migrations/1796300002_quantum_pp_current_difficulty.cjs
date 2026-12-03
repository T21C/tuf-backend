'use strict';

const migration = 'quantum-pp-current-difficulty';
const rules = new Map();

function countDistinctClears(condition) {
  return `curve(count(distinct(clears.filter(clear => (${condition})), clear => clear.identity)), 1, 100000)`;
}

for (const family of ['G', 'U']) {
  for (let band = 0; band < 5; band += 1) {
    const quantum = `${family}Q${band}`;
    const ranks = Array.from({ length: 4 }, (_, index) => `${family}${band * 4 + index + 1}`);
    const inBand = ranks.map(rank => `clear.difficulty == "${rank}"`).join(' || ');
    rules.set(`pp-${quantum.toLowerCase()}`, {
      legacy: countDistinctClears(`clear.purePerfect == true && clear.difficultyAt == "${quantum}"`),
      expression: countDistinctClears(`clear.purePerfect == true && clear.worldsFirst == true && (${inBand})`),
      legacyDescription: `Pure perfect a ${quantum} chart.`,
      description: `Get a pure perfect on the world's first clear of a chart currently rated ${ranks[0]} through ${ranks[3]}.`,
    });
  }
}

// Allow formatting differences in the catalog formula without changing quoted difficulty names.
function compact(expression) {
  return expression?.replace(/"[^"]*"|\s+/g, token => token.startsWith('"') ? token : '');
}

async function change(queryInterface, Sequelize, direction) {
  const db = queryInterface.sequelize;
  await db.transaction(async transaction => {
    const select = { transaction, type: Sequelize.QueryTypes.SELECT };
    let originals;
    if (direction === 'down') {
      const [job] = await db.query(`SELECT id, dirt FROM badge_jobs WHERE scope = 'definitions'
        AND JSON_UNQUOTE(JSON_EXTRACT(dirt, '$.migration')) = :migration ORDER BY id DESC LIMIT 1`,
      { ...select, replacements: { migration } });
      const batch = typeof job?.dirt === 'string' ? JSON.parse(job.dirt) : job?.dirt;
      if (batch?.direction !== 'up' || batch.rolledBack) return;
      originals = new Map(batch.definitions.map(item => [item.id, item]));
      await db.query(`UPDATE badge_jobs SET dirt = JSON_SET(dirt, '$.rolledBack', 1) WHERE id = :id`,
        { transaction, replacements: { id: job.id } });
    }

    const rows = await db.query(`SELECT id, slug, JSON_UNQUOTE(JSON_EXTRACT(params, '$.expression')) AS expression,
        JSON_UNQUOTE(JSON_EXTRACT(display, '$.description')) AS description FROM badge_definitions
      WHERE audience = 'player' AND reducer = 'value' AND slug IN (:slugs) ORDER BY id FOR UPDATE`,
    { ...select, replacements: { slugs: [...rules.keys()] } });
    const definitions = [];
    for (const row of rows) {
      const rule = rules.get(row.slug);
      if (!rule) continue;
      let expression;
      let description;
      if (direction === 'up') {
        if (compact(row.expression) !== compact(rule.legacy)) continue;
        expression = rule.expression;
        if (row.description === rule.legacyDescription) description = rule.description;
        definitions.push({ id: row.id, expression, previousExpression: row.expression, changedDescription: description !== undefined });
      } else {
        const prior = originals.get(row.id);
        if (!prior || row.expression !== prior.expression) continue;
        expression = prior.previousExpression;
        if (prior.changedDescription && row.description === rule.description) description = rule.legacyDescription;
        definitions.push({ id: row.id, expression });
      }

      const displayUpdate = description === undefined ? '' : ", display = JSON_SET(display, '$.description', :description)";
      await db.query(`UPDATE badge_definitions SET params = JSON_SET(params, '$.expression', :expression)${displayUpdate},
        updatedAt = NOW() WHERE id = :id`, { transaction, replacements: { expression, description: description ?? null, id: row.id } });
    }

    if (!definitions.length) return;
    await db.query(`INSERT INTO badge_jobs (scope, definitionId, ownerKind, replaceState, status, dirt, createdAt)
      VALUES ('definitions', :anchor, 'player', 0, 'pending', CAST(:dirt AS JSON), NOW())`,
    { transaction, replacements: { anchor: definitions[0].id, dirt: JSON.stringify({ migration, direction, definitions }) } });
  });
}

module.exports = {
  up: (queryInterface, Sequelize) => change(queryInterface, Sequelize, 'up'),
  down: (queryInterface, Sequelize) => change(queryInterface, Sequelize, 'down'),
};
