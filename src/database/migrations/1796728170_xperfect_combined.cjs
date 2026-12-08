'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const column = {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'X-Perfect results showed one Perfect count (Perfect− + Perfect+), stored in perfectMinus',
    };
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn('passes', 'isXPerfectCombined', column, { transaction });
      await queryInterface.addColumn('pass_submission_flags', 'isXPerfectCombined', column, { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.removeColumn('pass_submission_flags', 'isXPerfectCombined', { transaction });
      await queryInterface.removeColumn('passes', 'isXPerfectCombined', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
