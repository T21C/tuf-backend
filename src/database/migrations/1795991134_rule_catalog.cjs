'use strict';

const seed = require('../seeds/ruleCatalogSeed.cjs');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.createTable('rule_groups', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false},
        slug: {type: Sequelize.STRING(64), allowNull: false},
        sortOrder: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        enabled: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true},
        role: {type: Sequelize.STRING(16), allowNull: false, defaultValue: 'prose'},
        punishmentKind: {type: Sequelize.STRING(32), allowNull: true},
        warningPoints: {type: Sequelize.INTEGER, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_groups', ['scope', 'slug'], {
        unique: true,
        name: 'uq_rule_groups_scope_slug',
        transaction,
      });

      await queryInterface.createTable('rule_group_locales', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        groupId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_groups', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        languageCode: {type: Sequelize.STRING(8), allowNull: false},
        title: {type: Sequelize.STRING(255), allowNull: false},
        summary: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_group_locales', ['groupId', 'languageCode'], {
        unique: true,
        name: 'uq_rule_group_locales',
        transaction,
      });

      await queryInterface.createTable('rules', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        groupId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_groups', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        slug: {type: Sequelize.STRING(64), allowNull: false, unique: true},
        sortOrder: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        enabled: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true},
        presentation: {type: Sequelize.STRING(32), allowNull: true},
        punishmentKind: {type: Sequelize.STRING(32), allowNull: true},
        warningPoints: {type: Sequelize.INTEGER, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});

      await queryInterface.createTable('rule_locales', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        languageCode: {type: Sequelize.STRING(8), allowNull: false},
        title: {type: Sequelize.STRING(255), allowNull: false},
        body: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_locales', ['ruleId', 'languageCode'], {
        unique: true,
        name: 'uq_rule_locales',
        transaction,
      });

      await queryInterface.createTable('rule_policies', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false, unique: true},
        warningCap: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 5},
        warningTtlMonths: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 2},
        graceHours: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 24},
        banLadderMonths: {type: Sequelize.JSON, allowNull: false},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});

      await queryInterface.createTable('rule_actions', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false},
        playerId: {type: Sequelize.INTEGER, allowNull: true},
        submissionId: {type: Sequelize.INTEGER, allowNull: true},
        passId: {type: Sequelize.INTEGER, allowNull: true},
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        note: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_actions', ['playerId', 'createdAt'], {
        name: 'idx_rule_actions_player',
        transaction,
      });

      await queryInterface.createTable('player_sanctions', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        playerId: {type: Sequelize.INTEGER, allowNull: false},
        kind: {type: Sequelize.STRING(16), allowNull: false},
        startsAt: {type: Sequelize.DATE, allowNull: false},
        endsAt: {type: Sequelize.DATE, allowNull: true},
        ladderStep: {type: Sequelize.INTEGER, allowNull: true},
        sourceActionId: {type: Sequelize.INTEGER, allowNull: true},
        appealEligible: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false},
        createdBy: {type: Sequelize.UUID, allowNull: true},
        closedAt: {type: Sequelize.DATE, allowNull: true},
        closeReason: {type: Sequelize.STRING(32), allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('player_sanctions', ['playerId', 'closedAt'], {
        name: 'idx_player_sanctions_open',
        transaction,
      });

      await queryInterface.createTable('rule_incidents', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        actionId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_actions', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        playerId: {type: Sequelize.INTEGER, allowNull: true},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        submissionId: {type: Sequelize.INTEGER, allowNull: true},
        passId: {type: Sequelize.INTEGER, allowNull: true},
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        snapshot: {type: Sequelize.JSON, allowNull: true},
        pointsApplied: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        status: {type: Sequelize.STRING(16), allowNull: false},
        activatesAt: {type: Sequelize.DATE, allowNull: true},
        expiresAt: {type: Sequelize.DATE, allowNull: true},
        withdrawnAt: {type: Sequelize.DATE, allowNull: true},
        withdrawnBy: {type: Sequelize.UUID, allowNull: true},
        withdrawReason: {type: Sequelize.TEXT, allowNull: true},
        sanctionId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: {model: 'player_sanctions', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_incidents', ['playerId', 'status'], {
        name: 'idx_rule_incidents_player_status',
        transaction,
      });
      await queryInterface.addIndex('rule_incidents', ['status', 'activatesAt'], {
        name: 'idx_rule_incidents_activate',
        transaction,
      });
      await queryInterface.addIndex('rule_incidents', ['status', 'expiresAt'], {
        name: 'idx_rule_incidents_expire',
        transaction,
      });

      await queryInterface.createTable('level_rule_assignments', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        levelId: {type: Sequelize.INTEGER, allowNull: false},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        snapshot: {type: Sequelize.JSON, allowNull: true},
        removedAt: {type: Sequelize.DATE, allowNull: true},
        removedBy: {type: Sequelize.UUID, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('level_rule_assignments', ['levelId', 'ruleId'], {
        unique: true,
        name: 'uq_level_rule_assignments',
        transaction,
      });

      await queryInterface.addColumn('players', 'passWarningBanCount', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      }, {transaction});
      await queryInterface.addColumn('players', 'passPermanentAppealUsed', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      }, {transaction});

      await queryInterface.sequelize.query(
        `INSERT INTO rule_policies (scope, warningCap, warningTtlMonths, graceHours, banLadderMonths, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, CAST(? AS JSON), NOW(), NOW())`,
        {
          replacements: [
            seed.policy.scope,
            seed.policy.warningCap,
            seed.policy.warningTtlMonths,
            seed.policy.graceHours,
            JSON.stringify(seed.policy.banLadderMonths),
          ],
          transaction,
        },
      );

      for (const group of seed.groups) {
        await queryInterface.bulkInsert('rule_groups', [{
          scope: group.scope,
          slug: group.slug,
          sortOrder: group.sortOrder,
          enabled: true,
          role: group.role,
          punishmentKind: group.punishmentKind,
          warningPoints: group.warningPoints,
          createdAt: new Date(),
          updatedAt: new Date(),
        }], {transaction});
        const [groupRows] = await queryInterface.sequelize.query(
          'SELECT id FROM rule_groups WHERE scope = ? AND slug = ? LIMIT 1',
          {replacements: [group.scope, group.slug], transaction},
        );
        const groupId = Number(groupRows[0].id);
        await queryInterface.bulkInsert('rule_group_locales', [{
          groupId,
          languageCode: 'en',
          title: group.title,
          summary: group.summary,
          createdAt: new Date(),
          updatedAt: new Date(),
        }], {transaction});

        for (const entry of group.rules) {
          await queryInterface.bulkInsert('rules', [{
            groupId,
            slug: entry.slug,
            sortOrder: entry.sortOrder,
            enabled: true,
            presentation: entry.presentation,
            punishmentKind: entry.punishmentKind,
            warningPoints: entry.warningPoints,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
          const [ruleRows] = await queryInterface.sequelize.query(
            'SELECT id FROM rules WHERE slug = ? LIMIT 1',
            {replacements: [entry.slug], transaction},
          );
          await queryInterface.bulkInsert('rule_locales', [{
            ruleId: Number(ruleRows[0].id),
            languageCode: 'en',
            title: entry.title,
            body: entry.body,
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
      await queryInterface.removeColumn('players', 'passPermanentAppealUsed', {transaction});
      await queryInterface.removeColumn('players', 'passWarningBanCount', {transaction});
      await queryInterface.dropTable('level_rule_assignments', {transaction});
      await queryInterface.dropTable('rule_incidents', {transaction});
      await queryInterface.dropTable('player_sanctions', {transaction});
      await queryInterface.dropTable('rule_actions', {transaction});
      await queryInterface.dropTable('rule_policies', {transaction});
      await queryInterface.dropTable('rule_locales', {transaction});
      await queryInterface.dropTable('rules', {transaction});
      await queryInterface.dropTable('rule_group_locales', {transaction});
      await queryInterface.dropTable('rule_groups', {transaction});
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
