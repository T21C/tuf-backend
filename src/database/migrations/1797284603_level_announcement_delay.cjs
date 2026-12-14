'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn(
        'level_submissions',
        'announceAt',
        {
          type: Sequelize.DATE,
          allowNull: true,
          defaultValue: null,
          comment: 'Submitter-requested Discord announcement time',
        },
        { transaction },
      );
      await queryInterface.addColumn(
        'level_submissions',
        'skipAnnouncement',
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
          comment: 'Submitter asked not to announce this chart',
        },
        { transaction },
      );

      await queryInterface.addColumn(
        'levels',
        'announceAt',
        {
          type: Sequelize.DATE,
          allowNull: true,
          defaultValue: null,
          comment: 'Requested Discord announcement time for the first NEW post',
        },
        { transaction },
      );

      await queryInterface.addIndex('levels', ['announceAt'], {
        name: 'levels_announce_at',
        transaction,
      });

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.removeIndex('levels', 'levels_announce_at', { transaction });
      await queryInterface.removeColumn('levels', 'announceAt', { transaction });
      await queryInterface.removeColumn('level_submissions', 'skipAnnouncement', { transaction });
      await queryInterface.removeColumn('level_submissions', 'announceAt', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
