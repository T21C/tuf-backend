'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.createTable('levelzip_audio_files', {
        fileId: {
          type: Sequelize.UUID,
          allowNull: false,
          primaryKey: true,
          references: { model: 'cdn_files', key: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'CASCADE',
        },
        relativePath: {
          type: Sequelize.STRING(512),
          allowNull: false,
          primaryKey: true,
        },
        byteSize: {
          type: Sequelize.INTEGER,
          allowNull: false,
        },
        sha256: {
          type: Sequelize.CHAR(64),
          allowNull: false,
        },
        durationMs: {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        sampleRate: {
          type: Sequelize.INTEGER,
          allowNull: true,
        },
        channels: {
          type: Sequelize.TINYINT,
          allowNull: true,
        },
        codec: {
          type: Sequelize.STRING(32),
          allowNull: true,
        },
        isChosen: {
          type: Sequelize.BOOLEAN,
          allowNull: false,
          defaultValue: false,
        },
      }, { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.dropTable('levelzip_audio_files', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
