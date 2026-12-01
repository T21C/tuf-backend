'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const table = await queryInterface.describeTable('rules');
    if (table.presentation) {
      await queryInterface.removeColumn('rules', 'presentation');
    }
  },

  async down(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('rules');
    if (!table.presentation) {
      await queryInterface.addColumn('rules', 'presentation', {
        type: Sequelize.STRING(32),
        allowNull: true,
      });
    }
  },
};
