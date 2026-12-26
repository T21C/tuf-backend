'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.sequelize.query(
        'ALTER TABLE level_requests MODIFY levelId INTEGER NULL',
        {transaction},
      );
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.sequelize.query(
        'DELETE FROM level_requests WHERE levelId IS NULL',
        {transaction},
      );
      await queryInterface.sequelize.query(
        'ALTER TABLE level_requests MODIFY levelId INTEGER NOT NULL',
        {transaction},
      );
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
