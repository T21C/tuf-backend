'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('artists', 'userId', {
      type: Sequelize.UUID,
      allowNull: true,
      defaultValue: null,
      references: {
        model: 'users',
        key: 'id',
      },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await queryInterface.addIndex('artists', ['userId'], {
      name: 'artists_userId',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('artists', 'artists_userId');
    await queryInterface.removeColumn('artists', 'userId');
  },
};
