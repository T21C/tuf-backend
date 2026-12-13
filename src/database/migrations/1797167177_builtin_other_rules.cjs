'use strict';

const SPECS = [
  {
    scope: 'pass',
    slug: 'pass-other',
    role: 'offense',
    punishmentKind: 'decline_only',
    title: 'Other',
    summary: 'A reason that is not listed',
    body: 'Use this when the clear should be declined for a reason that is not listed. Explain that reason in the note.',
  },
  {
    scope: 'level',
    slug: 'level-other',
    role: 'prose',
    punishmentKind: null,
    title: 'Other',
    summary: 'A reason that is not listed',
    body: 'Use this when the chart should be declined for a reason that is not listed. Explain that reason in the note.',
  },
];

async function scalarId(queryInterface, sql, replacements, transaction) {
  const [rows] = await queryInterface.sequelize.query(sql, {replacements, transaction});
  const id = Number(rows[0]?.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      for (const spec of SPECS) {
        let groupId = await scalarId(
          queryInterface,
          'SELECT id FROM rule_groups WHERE scope = ? AND slug = ? LIMIT 1',
          [spec.scope, spec.slug],
          transaction,
        );
        if (!groupId) {
          await queryInterface.bulkInsert('rule_groups', [{
            scope: spec.scope,
            slug: spec.slug,
            sortOrder: 100,
            enabled: true,
            role: spec.role,
            punishmentKind: spec.punishmentKind,
            warningPoints: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
          groupId = await scalarId(
            queryInterface,
            'SELECT id FROM rule_groups WHERE scope = ? AND slug = ? LIMIT 1',
            [spec.scope, spec.slug],
            transaction,
          );
        } else {
          await queryInterface.bulkUpdate('rule_groups', {
            enabled: true,
            role: spec.role,
            punishmentKind: spec.punishmentKind,
            warningPoints: null,
            updatedAt: new Date(),
          }, {id: groupId}, {transaction});
        }

        const groupLocaleId = await scalarId(
          queryInterface,
          'SELECT id FROM rule_group_locales WHERE groupId = ? AND languageCode = ? LIMIT 1',
          [groupId, 'en'],
          transaction,
        );
        if (!groupLocaleId) {
          await queryInterface.bulkInsert('rule_group_locales', [{
            groupId,
            languageCode: 'en',
            title: spec.title,
            summary: spec.summary,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
        }

        let ruleId = await scalarId(
          queryInterface,
          'SELECT id FROM rules WHERE slug = ? LIMIT 1',
          [spec.slug],
          transaction,
        );
        if (!ruleId) {
          await queryInterface.bulkInsert('rules', [{
            groupId,
            slug: spec.slug,
            sortOrder: 0,
            enabled: true,
            punishmentKind: null,
            warningPoints: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
          ruleId = await scalarId(
            queryInterface,
            'SELECT id FROM rules WHERE slug = ? LIMIT 1',
            [spec.slug],
            transaction,
          );
        } else {
          await queryInterface.bulkUpdate('rules', {
            groupId,
            enabled: true,
            punishmentKind: null,
            warningPoints: null,
            updatedAt: new Date(),
          }, {id: ruleId}, {transaction});
        }

        const ruleLocaleId = await scalarId(
          queryInterface,
          'SELECT id FROM rule_locales WHERE ruleId = ? AND languageCode = ? LIMIT 1',
          [ruleId, 'en'],
          transaction,
        );
        if (!ruleLocaleId) {
          await queryInterface.bulkInsert('rule_locales', [{
            ruleId,
            languageCode: 'en',
            title: spec.title,
            body: spec.body,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
        }
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const [rules] = await queryInterface.sequelize.query(
        `SELECT id, groupId FROM rules WHERE slug IN ('pass-other', 'level-other')`,
        {transaction},
      );
      const ruleIds = rules.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
      const groupIds = [...new Set(rules.map((row) => Number(row.groupId)).filter((id) => Number.isInteger(id) && id > 0))];
      if (ruleIds.length) {
        await queryInterface.bulkDelete('rule_locales', {ruleId: ruleIds}, {transaction});
        await queryInterface.bulkDelete('rules', {id: ruleIds}, {transaction});
      }
      if (groupIds.length) {
        await queryInterface.bulkDelete('rule_group_locales', {groupId: groupIds}, {transaction});
        await queryInterface.bulkDelete('rule_groups', {id: groupIds}, {transaction});
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
