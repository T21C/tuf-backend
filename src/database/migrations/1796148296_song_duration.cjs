'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn('songs', 'durationMs', {
        type: Sequelize.INTEGER,
        allowNull: true,
        defaultValue: null,
      }, { transaction });
      await queryInterface.addColumn('songs', 'durationSpreadMs', {
        type: Sequelize.INTEGER,
        allowNull: true,
        defaultValue: null,
      }, { transaction });
      await queryInterface.addColumn('songs', 'durationLocked', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      }, { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.removeColumn('songs', 'durationLocked', { transaction });
      await queryInterface.removeColumn('songs', 'durationSpreadMs', { transaction });
      await queryInterface.removeColumn('songs', 'durationMs', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
