'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('songs', 'dedupeClears', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment:
        'When true, levels with no Ranked subgroup share a reclear pool for this song',
    });
    await queryInterface.addIndex('songs', ['dedupeClears']);
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('songs', ['dedupeClears']);
    await queryInterface.removeColumn('songs', 'dedupeClears');
  },
};
