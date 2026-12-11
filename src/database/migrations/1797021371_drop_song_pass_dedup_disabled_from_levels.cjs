'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const levelsInfo = await queryInterface.describeTable('levels');
    if (!levelsInfo.songPassDedupDisabled) return;
    await queryInterface.removeColumn('levels', 'songPassDedupDisabled');
  },

  async down(queryInterface, Sequelize) {
    const levelsInfo = await queryInterface.describeTable('levels');
    if (levelsInfo.songPassDedupDisabled) return;
    await queryInterface.addColumn('levels', 'songPassDedupDisabled', {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'When true, this level is excluded from same-song pass dedupe',
    });
  },
};
