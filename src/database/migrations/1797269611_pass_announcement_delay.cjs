'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn(
        'pass_submissions',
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
        'pass_submissions',
        'skipAnnouncement',
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
          comment: 'Submitter asked not to announce this clear',
        },
        { transaction },
      );

      await queryInterface.addColumn(
        'passes',
        'announceAt',
        {
          type: Sequelize.DATE,
          allowNull: true,
          defaultValue: null,
          comment: 'Requested Discord announcement time',
        },
        { transaction },
      );
      await queryInterface.addColumn(
        'passes',
        'announcementHold',
        {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
          comment: 'True while waiting in the delayed announcement list',
        },
        { transaction },
      );
      await queryInterface.addColumn(
        'passes',
        'announcementScheduledBy',
        {
          type: Sequelize.UUID,
          allowNull: true,
          defaultValue: null,
          references: { model: 'users', key: 'id' },
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
          comment: 'Admin who moved this pass onto the delayed announcement list',
        },
        { transaction },
      );

      await queryInterface.addIndex('passes', ['announcementHold', 'announceAt'], {
        name: 'passes_announcement_hold_announce_at',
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
      await queryInterface.removeIndex('passes', 'passes_announcement_hold_announce_at', { transaction });
      await queryInterface.removeColumn('passes', 'announcementScheduledBy', { transaction });
      await queryInterface.removeColumn('passes', 'announcementHold', { transaction });
      await queryInterface.removeColumn('passes', 'announceAt', { transaction });
      await queryInterface.removeColumn('pass_submissions', 'skipAnnouncement', { transaction });
      await queryInterface.removeColumn('pass_submissions', 'announceAt', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
