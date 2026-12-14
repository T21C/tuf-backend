'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.changeColumn('artists', 'genAiStance', {
      type: Sequelize.ENUM('none', 'conditional', 'declined', 'allowed'),
      allowNull: false,
      defaultValue: 'none',
    });
  },

  async down(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.sequelize.query(
        `UPDATE artists SET genAiStance = 'none' WHERE genAiStance = 'allowed'`,
        {transaction},
      );
      await queryInterface.changeColumn(
        'artists',
        'genAiStance',
        {
          type: Sequelize.ENUM('none', 'conditional', 'declined'),
          allowNull: false,
          defaultValue: 'none',
        },
        {transaction},
      );
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
