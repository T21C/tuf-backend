'use strict';

/**
 * Player/creator requests for a manual badge award. Separate from
 * badge_reviews: the worker never writes these rows.
 */

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const tables = await queryInterface.showAllTables();
      const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName || t.name));
      if (!names.includes('badge_award_requests')) {
        await queryInterface.createTable(
          'badge_award_requests',
          {
            id: { type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
            definitionId: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: { model: 'badge_definitions', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            requesterUserId: {
              type: Sequelize.UUID,
              allowNull: false,
              references: { model: 'users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            ownerType: { type: Sequelize.STRING(16), allowNull: false },
            ownerId: { type: Sequelize.INTEGER, allowNull: false },
            passId: {
              type: Sequelize.INTEGER,
              allowNull: true,
              references: { model: 'passes', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            videoUrl: { type: Sequelize.TEXT, allowNull: true },
            reason: { type: Sequelize.TEXT, allowNull: false },
            status: { type: Sequelize.STRING(16), allowNull: false, defaultValue: 'pending' },
            publicNote: { type: Sequelize.TEXT, allowNull: true },
            internalNote: { type: Sequelize.TEXT, allowNull: true },
            discordMessageUrl: { type: Sequelize.STRING(512), allowNull: true },
            discordPostError: { type: Sequelize.STRING(500), allowNull: true },
            lastActorUserId: {
              type: Sequelize.UUID,
              allowNull: true,
              references: { model: 'users', key: 'id' },
              onUpdate: 'CASCADE',
              onDelete: 'SET NULL',
            },
            resolvedAt: { type: Sequelize.DATE, allowNull: true },
            createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
            updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
          },
          { transaction },
        );
        await queryInterface.addIndex('badge_award_requests', ['status', 'id'], {
          name: 'badge_award_requests_status_id',
          transaction,
        });
        await queryInterface.addIndex('badge_award_requests', ['definitionId', 'ownerType', 'ownerId'], {
          name: 'badge_award_requests_owner',
          transaction,
        });
        await queryInterface.addIndex('badge_award_requests', ['requesterUserId', 'createdAt'], {
          name: 'badge_award_requests_requester_created',
          transaction,
        });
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
      const tables = await queryInterface.showAllTables();
      const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName || t.name));
      if (names.includes('badge_award_requests')) {
        await queryInterface.dropTable('badge_award_requests', { transaction });
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
