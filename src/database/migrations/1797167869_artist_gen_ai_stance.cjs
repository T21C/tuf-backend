'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn(
        'artists',
        'genAiStance',
        {
          type: Sequelize.ENUM('none', 'conditional', 'declined'),
          allowNull: false,
          defaultValue: 'none',
        },
        {transaction},
      );

      await queryInterface.addColumn(
        'level_submissions',
        'genAiAcknowledged',
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
        },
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
      await queryInterface.removeColumn('level_submissions', 'genAiAcknowledged', {transaction});
      await queryInterface.removeColumn('artists', 'genAiStance', {transaction});
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
