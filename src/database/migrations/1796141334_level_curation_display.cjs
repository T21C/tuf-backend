'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('levels', 'curationBlockedByCreator', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Creator blocked adding this level to the curation queue',
    });
    await queryInterface.addColumn('curation_curation_types', 'hiddenOnLevel', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Creator hid this curation type on the public level page',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('curation_curation_types', 'hiddenOnLevel');
    await queryInterface.removeColumn('levels', 'curationBlockedByCreator');
  },
};
