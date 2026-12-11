'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('level_link_members', 'scoreSubgroup', {
      type: Sequelize.TINYINT.UNSIGNED,
      allowNull: true,
      defaultValue: null,
      comment:
        'Ranked-score reclear pool. Same non-null id among 2+ members shares; null = no share',
    });

    await queryInterface.sequelize.query(`
      UPDATE level_link_members AS m
      LEFT JOIN (
        SELECT groupId, chartSubgroup, COUNT(*) AS c
        FROM level_link_members
        WHERE chartSubgroup IS NOT NULL
        GROUP BY groupId, chartSubgroup
      ) AS s ON s.groupId = m.groupId AND s.chartSubgroup = m.chartSubgroup
      SET m.chartSubgroup = NULL
      WHERE m.chartSubgroup IS NOT NULL AND IFNULL(s.c, 0) < 2
    `);

    await queryInterface.sequelize.query(`
      UPDATE level_link_members AS m
      LEFT JOIN (
        SELECT groupId, vfxSubgroup, COUNT(*) AS c
        FROM level_link_members
        WHERE vfxSubgroup IS NOT NULL
        GROUP BY groupId, vfxSubgroup
      ) AS s ON s.groupId = m.groupId AND s.vfxSubgroup = m.vfxSubgroup
      SET m.vfxSubgroup = NULL
      WHERE m.vfxSubgroup IS NOT NULL AND IFNULL(s.c, 0) < 2
    `);

    await queryInterface.sequelize.query(`
      UPDATE level_link_members
      SET scoreSubgroup = chartSubgroup
      WHERE chartSubgroup IS NOT NULL
    `);
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('level_link_members', 'scoreSubgroup');
  },
};
