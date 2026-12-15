'use strict';

/**
 * Editable curation reference levels, grouped by curation type (C0, V2, …)
 * with a free-form type label (Planetary, Balancing issues, …).
 */

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const tables = await queryInterface.showAllTables();
      const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName || t.name));

      if (!names.includes('curation_references')) {
        await queryInterface.createTable(
          'curation_references',
          {
            id: {
              type: Sequelize.INTEGER,
              autoIncrement: true,
              primaryKey: true,
              allowNull: false,
            },
            curationTypeId: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: {model: 'curation_types', key: 'id'},
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            levelId: {
              type: Sequelize.INTEGER,
              allowNull: false,
              references: {model: 'levels', key: 'id'},
              onUpdate: 'CASCADE',
              onDelete: 'CASCADE',
            },
            type: {
              type: Sequelize.STRING,
              allowNull: true,
            },
            createdAt: {
              type: Sequelize.DATE,
              allowNull: false,
              defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
            updatedAt: {
              type: Sequelize.DATE,
              allowNull: false,
              defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
          },
          {transaction},
        );

        await queryInterface.addIndex('curation_references', ['curationTypeId', 'levelId'], {
          name: 'curation_references_type_id_level_id',
          unique: true,
          transaction,
        });
        await queryInterface.addIndex('curation_references', ['levelId'], {
          name: 'curation_references_level_id',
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
      if (names.includes('curation_references')) {
        await queryInterface.dropTable('curation_references', {transaction});
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
