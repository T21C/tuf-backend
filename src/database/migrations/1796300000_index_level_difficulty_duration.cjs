'use strict';

const indexName = 'idx_levels_diff_visibility_duration';

module.exports = {
  async up(queryInterface) {
    const indexes = await queryInterface.showIndex('levels');
    if (indexes.some((index) => index.name === indexName)) return;
    await queryInterface.addIndex('levels', ['diffId', 'isDeleted', 'isHidden', 'levelLengthInMs'], { name: indexName });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('levels', indexName);
  },
};
