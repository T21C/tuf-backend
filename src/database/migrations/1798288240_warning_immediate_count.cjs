'use strict';

const EXPLANATION = {
  en: [
    '- A warning counts as soon as it is applied.',
    '- Reaching the cap starts one step of the ban ladder. Points above the cap are discarded.',
    '- The warnings that caused a ban are cleared. Warnings given after a ban starts are a new count.',
    '- When a timed ban ends, only the warnings that caused that ban are gone.',
  ].join('\n'),
  cn: [
    '- 警告在施加后立即计入。',
    '- 达到上限后进入封禁阶梯的下一档。超出上限的点数将被丢弃。',
    '- 导致封禁的警告会被清零。封禁开始后施加的警告重新计数。',
    '- 限期封禁结束后，只有导致该次封禁的警告会消失。',
  ].join('\n'),
  jp: [
    '- 警告は適用された時点で加算されます。',
    '- 上限に達するとBANの段階が1つ進みます。上限を超えた点数は切り捨てられます。',
    '- BANの原因となった警告はクリアされます。BAN開始後の警告は新たに数えられます。',
    '- 期限付きBANが終わると、そのBANの原因となった警告だけが消えます。',
  ].join('\n'),
};

const LEGACY_EN = [
  '- A warning is visible as soon as it is applied.',
  '- It does not count during the grace period. Staff can withdraw it in that window if you correct the mistake.',
  '- After the grace period, it counts for the warning lifetime.',
  '- Reaching the cap starts one step of the ban ladder. Points above the cap are discarded.',
  '- The warnings that caused a ban are cleared. Warnings given after a ban starts are a new count.',
  '- When a timed ban ends, only the warnings that caused that ban are gone.',
].join('\n');

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.sequelize.query(
        `UPDATE rule_incidents SET status = 'active', updatedAt = NOW() WHERE status = 'pending'`,
        {transaction},
      );

      const [rows] = await queryInterface.sequelize.query(
        `SELECT id FROM rules WHERE slug = 'warning-explanation' LIMIT 1`,
        {transaction},
      );
      const ruleId = Number(rows[0]?.id);
      if (Number.isInteger(ruleId) && ruleId > 0) {
        for (const [languageCode, body] of Object.entries(EXPLANATION)) {
          await queryInterface.sequelize.query(
            `UPDATE rule_locales SET body = :body, updatedAt = NOW()
             WHERE ruleId = :ruleId AND languageCode = :languageCode`,
            {replacements: {body, ruleId, languageCode}, transaction},
          );
        }
        await queryInterface.sequelize.query(
          `UPDATE rule_locales SET body = :body, updatedAt = NOW()
           WHERE ruleId = :ruleId AND languageCode NOT IN ('en', 'cn', 'jp')`,
          {replacements: {body: EXPLANATION.en, ruleId}, transaction},
        );
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const [rows] = await queryInterface.sequelize.query(
        `SELECT id FROM rules WHERE slug = 'warning-explanation' LIMIT 1`,
        {transaction},
      );
      const ruleId = Number(rows[0]?.id);
      if (Number.isInteger(ruleId) && ruleId > 0) {
        await queryInterface.sequelize.query(
          `UPDATE rule_locales SET body = :body, updatedAt = NOW() WHERE ruleId = :ruleId`,
          {replacements: {body: LEGACY_EN, ruleId}, transaction},
        );
      }
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
