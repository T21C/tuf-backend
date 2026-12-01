'use strict';

function rule(slug, title, body, extra = {}) {
  return {
    slug,
    title,
    body,
    sortOrder: extra.sortOrder ?? 0,
    punishmentKind: extra.punishmentKind ?? null,
    warningPoints: extra.warningPoints ?? null,
  };
}

function detail(lead, items) {
  return [lead, '', ...items.map((item) => `- ${item}`)].join('\n');
}

function group(scope, slug, title, role, rules, extra = {}) {
  return {
    scope,
    slug,
    title,
    summary: extra.summary ?? null,
    role,
    sortOrder: extra.sortOrder ?? 0,
    punishmentKind: extra.punishmentKind ?? null,
    warningPoints: extra.warningPoints ?? null,
    rules: rules.map((entry, index) => ({...entry, sortOrder: entry.sortOrder ?? index})),
  };
}

const passDisclaimers = [
  rule(
    'strict-clears-only',
    'Only strict clears are accepted',
    'If you are playing a workshop level, use the level editor to switch to Strict.',
  ),
  rule(
    'mobile-clears-prohibited',
    'Mobile clears are prohibited',
    'Clears recorded on the mobile version are not accepted.',
  ),
  rule(
    'detailed-results',
    'Show the results',
    'All clears must include either the Detailed Results screen (highly recommended) or a judgement displayer such as Overlayer, JipperResourcePack, or CheryTools.',
  ),
  rule(
    'verification-input',
    'Show or hear the inputs',
    'All clears must contain either a keyviewer, a handcam, or audible keyboard sounds. The more of these, the better.',
  ),
  rule(
    'cinematic-edits',
    'Cinematic edits need an unedited copy',
    'If the clear is edited for cinematic purposes, it must include an unedited version somewhere easy to find. Prefer the description on YouTube or a collection on Bilibili.',
  ),
  rule(
    'pure-perfects',
    'Pure perfects are accepted on every judgement window',
    'Lenient, Normal, and Strict share the same Perfect! timing window, so pure perfects are accepted regardless of which window you use.',
  ),
];

const passNotes = [
  rule(
    'chart-modification',
    'Chart modification',
    [
      '**Allowed:** VFX removal and visual aids, such as a countdown timer during a pause or numbers that show key presses.',
      '',
      '**Disallowed:** Any change that modifies the chart\'s gameplay, such as switching a snail for a pause tile or removing tiles.',
      '',
      '**Special case:** If you modified a chart to fix an overlooked offsync or mischart, submit an Info Change request before submitting the clear.',
    ].join('\n'),
  ),
];

const passAppeal = [
  rule(
    'ban-appeal',
    'Ban appeal',
    [
      'If you have been permanently banned and want to be reinstated on the leaderboards, you can appeal to the data managers and acknowledge the mistake. A second chance depends on how sincere the appeal is.',
      '',
      'If you are reinstated, warning rules start again from a 1 month ban. Another immediate-ban offense is a permanent ban, and that ban cannot be appealed.',
    ].join('\n'),
  ),
];

const seed = {
  policy: {
    scope: 'pass',
    warningCap: 5,
    warningTtlMonths: 2,
    graceHours: 24,
    banLadderMonths: [1, 3, 6, 12, null],
  },
  groups: [
    group('pass', 'disclaimers', 'Disclaimers', 'prose', passDisclaimers, {sortOrder: 0}),
    group('pass', 'warning-system', 'Warning and ban system', 'prose', [
      rule(
        'warning-explanation',
        'How warnings and bans work',
        [
          '- A warning is visible as soon as it is applied.',
          '- It does not count during the grace period. Staff can withdraw it in that window if you correct the mistake.',
          '- After the grace period, it counts for the warning lifetime.',
          '- Reaching the cap starts one step of the ban ladder. Points above the cap are discarded.',
          '- The warnings that caused a ban are cleared. Warnings given after a ban starts are a new count.',
          '- When a timed ban ends, only the warnings that caused that ban are gone.',
        ].join('\n'),
      ),
    ], {sortOrder: 1}),
    group('pass', 'pass-no-punishment', 'No punishment', 'offense', [
      rule('cut-off-too-early', 'Clear is cut off too early', 'The clear video ends before the result can be checked.'),
      rule('too-laggy', 'Clear is too laggy', 'The recording is too laggy to verify the clear.'),
      rule('no-keyviewer', 'No keyviewer, handcam, or keyboard sounds', 'The clear has no keyviewer, handcam, or audible keyboard sounds.'),
      rule('incorrect-judgement-video', 'Incorrect judgement count on the video', 'The submitted judgements do not match the attached video.'),
      rule('incorrect-judgement-level', 'Incorrect judgement count for the level', 'The submitted judgements do not add up to the tile count of the level.'),
      rule('invalid-clear-video', 'Invalid clear video', 'The attached video does not contain a valid clear.'),
      rule('private-deleted-video', 'Private or deleted video', 'The attached video is private, inaccessible, or deleted.'),
    ], {sortOrder: 2, punishmentKind: 'decline_only', summary: 'Pass decline only'}),
    group('pass', 'pass-low', 'Low severity', 'offense', [
      rule('non-strict', 'Non-strict clear', 'The clear was not played on Strict.'),
      rule('modified-chart', 'Modified chart clear', 'The clear uses a chart change that affects gameplay.'),
      rule('pausing', 'Pausing', 'The clear pauses outside what the chart allows.'),
    ], {sortOrder: 3, punishmentKind: 'warnings', warningPoints: 1, summary: '+1 warning'}),
    group('pass', 'pass-medium', 'Medium severity', 'offense', [
      rule('weirdly-cropped', 'Weirdly cropped clear', 'The clear is cropped in a way that hides how it was played.'),
      rule('hiding-judgement-window', 'Hiding judgement window', 'The judgement window is hidden.'),
      rule('lower-speed', 'Lower speed', 'The clear was played at a lower speed than submitted.'),
      rule('mobile-clear', 'Mobile clear', 'The clear was played on mobile.'),
    ], {sortOrder: 4, punishmentKind: 'warnings', warningPoints: 2, summary: '+2 warnings'}),
    group('pass', 'pass-high', 'High severity', 'offense', [
      rule('joke-clear', 'Joke clear', 'The clear is a joke submission rather than a legitimate clear.'),
    ], {sortOrder: 5, punishmentKind: 'warnings', warningPoints: 3, summary: '+3 warnings'}),
    group('pass', 'pass-immediate', 'Immediate ban', 'offense', [
      rule('masking-judgement-window', 'Masking judgement window', 'The judgement window is masked to hide the result.'),
      rule('macro', 'Macro', 'The clear was produced with a macro.'),
      rule('ban-evasion', 'Ban evasion', 'The clear was submitted to evade an active ban.'),
      rule('splicing', 'Splicing', 'Separate attempts were spliced into one clear.'),
      rule('timing-scale-abuse', 'Timing scale abuse', 'Timing scale was abused to make the clear easier.'),
      rule('incorrect-replay-file', 'Incorrect replay file', 'The replay file does not match the submitted clear.'),
    ], {sortOrder: 6, punishmentKind: 'permanent', summary: 'Permanent ban'}),
    group('pass', 'chart-modification', 'Chart modification', 'prose', passNotes, {sortOrder: 7}),
    group('pass', 'ban-duration', 'Ban duration', 'prose', [
      rule(
        'ban-duration',
        'Ban lengths',
        'The first time warnings reach the cap, the ban is the first step of the ladder above. Each later time the cap is reached, the next step is used. The last step is permanent.',
      ),
    ], {sortOrder: 8}),
    group('pass', 'ban-appeal', 'Ban appeal', 'prose', passAppeal, {sortOrder: 9}),
    group('level', 'charting-sync', 'Charting and syncing', 'prose', [
      rule('wrong-offset', 'Wrong offset', detail('The chart starts with an incorrect offset.', ['Tolerance: ±30ms'])),
      rule('offsync', 'Offsync', detail('The offsync is noticeable to the majority of managers.', ['Tolerance: ±30ms', 'Provide timestamps for the affected sections'])),
      rule('mischarted', 'Mischarted', detail('The chart is charted to offsync, or to beats that are not in the song.', ['Example: https://youtu.be/oZImXeLVizE?si=jcszFBvSe1KVyEij&t=59', 'Provide timestamps for the affected sections', 'If the chart is cleared and not heavily mischarted, the submission can be censored and the score is kept'])),
      rule('overcharting', 'Unnecessary charting / overcharting', detail('Sections do not fit the song, or are unnecessarily overcharted.', ['Example: https://tuforums.com/levels/1595', 'Provide timestamps for the affected sections', 'If the chart is cleared, the submission can be censored and the score is kept'])),
      rule('inconsistent', 'Inconsistent', 'Patterns change in a way that does not follow the chart\'s established style.'),
    ], {sortOrder: 0}),
    group('level', 'gameplay-gimmicks', 'Gameplay and gimmicks', 'prose', [
      rule('bad-holds', 'Bad holds / hold abuse', detail('Excessive holds, mischarted holds, or holds that make the level impossible to clear.', ['Example: https://tuforums.com/levels/978', 'Provide timestamps for the affected sections'])),
      rule('angle-perfect', 'Angle perfect', detail('The chart contains ultra-perfect tiles created with angle manipulation.', ['Example: https://www.youtube.com/watch?v=9EEVzI11uVU', 'Provide timestamps for the affected sections', 'An HP gimmick is treated less strictly. If the player is not dying immediately, it is generally acceptable'])),
      rule('non-perfect-gimmick', 'Non-perfect gimmick', detail('The chart contains gimmicks that force non-perfect judgements.', ['Forced extra input: https://tuforums.com/levels/6446', 'No-perfect gimmick: https://tuforums.com/levels/6974', 'Provide timestamps for the affected sections'])),
      rule('grande-gimmick', 'Grande gimmick', detail('25% timing scale plus a PP limit for the whole chart.', ['Applies from id 7681 up. Earlier charts are exempt. 7681 is the first chart after Grande was removed on 2025-01-26', 'Exceptions: https://tuforums.com/levels/2009, https://tuforums.com/levels/2177, https://tuforums.com/levels/2370', 'Example: https://tuforums.com/levels/11259'])),
      rule('poor-judgement-gimmick', 'Poor judgement gimmick', detail('Judgement limits are abused to make the chart effectively impossible.', ['Example: https://tuforums.com/levels/1595', 'Provide timestamps for the affected sections', 'If the chart is cleared, the submission can be censored and the score is kept'])),
      rule('poor-multitap', 'Poor multitap', detail('Poor usage of multitaps.', ['Example: https://tuforums.com/levels/7387', 'Provide timestamps for the affected sections', 'If the chart is cleared, the submission can be censored and the score is kept'])),
      rule('poor-key-limit', 'Poor key limit', detail('Poor usage of key limits.', ['Example: https://tuforums.com/levels/9439', 'Provide timestamps for the affected sections'])),
      rule('auto-abuse', 'Auto abuse', detail('Sections of the chart are fully automatic.', ['Example: https://tuforums.com/levels/13478', 'Provide timestamps for the affected sections'])),
      rule('hidden-speed-change', 'Hidden speed change', detail('The chart contains hidden speed changes.', ['Example: https://tuforums.com/levels/14886', 'Provide timestamps for the affected sections'])),
      rule('hidden-twirl', 'Hidden twirl', detail('A hidden twirl is a censor reason when it is not an obvious pattern.', ['P14 and below: https://tuforums.com/levels/13340', 'P15 and above, non-obvious pattern: https://tuforums.com/levels/15843'])),
      rule('one-key-only', '1k only (no overlap)', detail('The chart, or a portion of it, requires 1k with no overlap that the average player cannot play.', ['Example: https://tuforums.com/levels/12726'])),
      rule('feet-only', 'Feet only', detail('The chart requires playing with only your feet.', ['Example: https://tuforums.com/levels/11845'])),
    ], {sortOrder: 1}),
    group('level', 'readability', 'Readability', 'prose', [
      rule('readability', 'Readability', detail('Effects or gimmicks hide unstable patterns in the submitted chart video.', ['Examples: https://tuforums.com/levels/7541 and https://youtu.be/w86Nj1fhzac?si=mg_Sb-4ORiZx1iL_&t=672', 'An intentional memorization gimmick can overrule this: https://youtu.be/k6WNt8Q4VLo?si=ZrciytXDrb8EL9jr&t=290', 'Provide timestamps for the affected sections', 'If the chart is cleared, a Censored submission for this reason will most likely be denied'])),
      rule('unreadable-multitaps', 'Unreadable multitaps', detail('Multitaps change key count without a clear indication.', ['Example: https://tuforums.com/levels/12594', 'Provide timestamps for the affected sections'])),
      rule('unreadable-pause', 'Unreadable pause', detail('Pause tiles are not indicated in a way that makes them easy to see.', ['Example: https://tuforums.com/levels/15933', 'Provide timestamps for the affected sections'])),
    ], {sortOrder: 2}),
    group('level', 'submission-availability', 'Submission and availability', 'prose', [
      rule('poor-recording', 'No video / poor recording', detail('For new charts only. The video is recorded poorly, on a phone, at extremely low FPS, or is incomplete.', ['Example: https://tuforums.com/levels/8150'])),
      rule('no-video-download-clears', 'No video, download, and clears', 'The chart video does not work, the download is missing or broken, and there are no clears.'),
      rule('no-song', 'No song', detail('The chart is charted without a song.', ['Does not apply when the download accidentally omitted the .ogg file: https://tuforums.com/levels/2468'])),
      rule('incomplete', 'Incomplete', detail('The chart is unfinished.', ['Example: https://tuforums.com/levels/2964'])),
    ], {sortOrder: 3}),
    group('level', 'copyright-permissions', 'Copyright and permissions', 'prose', [
      rule('ai-music', 'AI assisted music / AI music', 'The chart uses a song that is partially or fully AI-generated.'),
      rule('converted-charts', 'Converted charts', detail('Fully converted charts from other rhythm games are not allowed.', ['“You are playing ADOFAI, not mania.”', 'Example: https://tuforums.com/levels/6787'])),
      rule('copyright-issues', 'Copyright issues', detail('The song or artist is not cleared for use.', ['Unverified: https://7thbe.at/verified-artists/adofai', 'Unverified in the 7BG Cafe Discord or in TUF\'s artist database', 'Not allowed under YSMod: https://adof.ai/ys-guideline', 'Rhythm game exclusives are declined', 'Permission from the artist overrides these restrictions'])),
      rule('no-ysmod', 'No YSMod', detail('The chart is allowed under the YSMod guidelines but does not use YSMod.', ['Guidelines: https://adof.ai/ys-guideline'])),
      rule('no-permissions', 'No permissions', detail('Sections, decorations, backgrounds, or assets are copied without permission.', ['Example: any Hello BPM 2025 chart using Alpha\'s section', 'Provide timestamps for the affected sections'])),
    ], {sortOrder: 4}),
    group('level', 'difficulty-structure', 'Difficulty and chart structure', 'prose', [
      rule('impossible', 'Impossible', detail('The chart exceeds 12,000 real BPM or uses 32+ tiles.', ['A cleared chart may be settled into the PGU range instead', 'As caps rise, this judgement becomes more vibe-based than strictly technical'])),
      rule('unbalanced', 'Unbalanced (difficulty spike)', detail('Sections are unnecessarily harder, or intentionally undercharted.', ['A spike that matches the song can be allowed', 'Exception: https://tuforums.com/levels/2000', 'Song nature: https://tuforums.com/levels/1865', 'Provide timestamps for the affected sections', 'If the chart is cleared, the submission can be censored and the score is kept'])),
      rule('basic', 'Basic', detail('The chart is mostly common patterns and adds nothing beyond charts that already exist.', ['Being simple or easy is not, by itself, a reason', 'Example: https://www.youtube.com/watch?v=66GHq-SrJMg'])),
      rule('short', 'Short', detail('A Galactic or Universal-style chart that is only around 30 seconds long.', ['Example: https://tuforums.com/levels/1307'])),
      rule('too-similar', 'Too similar', detail('The chart layout is too similar to another chart.', ['Example: https://tuforums.com/levels/5034'])),
      rule('meme', 'Meme', detail('The chart itself is a meme, or it is charted to memes. Meme music is excluded.', ['Meme chart: https://tuforums.com/levels/15670', 'Charted to memes: https://tuforums.com/levels/12621'])),
    ], {sortOrder: 5}),
    group('level', 'creator-request', 'Creator request', 'prose', [
      rule('requested-censored', 'Requested to be censored', detail('The creator requested the chart to be set to Censored.', ['Example: https://tuforums.com/levels/2230'])),
    ], {sortOrder: 6}),
  ],
};

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.createTable('rule_groups', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false},
        slug: {type: Sequelize.STRING(64), allowNull: false},
        sortOrder: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        enabled: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true},
        role: {type: Sequelize.STRING(16), allowNull: false, defaultValue: 'prose'},
        punishmentKind: {type: Sequelize.STRING(32), allowNull: true},
        warningPoints: {type: Sequelize.INTEGER, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_groups', ['scope', 'slug'], {
        unique: true,
        name: 'uq_rule_groups_scope_slug',
        transaction,
      });

      await queryInterface.createTable('rule_group_locales', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        groupId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_groups', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        languageCode: {type: Sequelize.STRING(8), allowNull: false},
        title: {type: Sequelize.STRING(255), allowNull: false},
        summary: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_group_locales', ['groupId', 'languageCode'], {
        unique: true,
        name: 'uq_rule_group_locales',
        transaction,
      });

      await queryInterface.createTable('rules', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        groupId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_groups', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        slug: {type: Sequelize.STRING(64), allowNull: false, unique: true},
        sortOrder: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        enabled: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true},
        presentation: {type: Sequelize.STRING(32), allowNull: true},
        punishmentKind: {type: Sequelize.STRING(32), allowNull: true},
        warningPoints: {type: Sequelize.INTEGER, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});

      await queryInterface.createTable('rule_locales', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        languageCode: {type: Sequelize.STRING(8), allowNull: false},
        title: {type: Sequelize.STRING(255), allowNull: false},
        body: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_locales', ['ruleId', 'languageCode'], {
        unique: true,
        name: 'uq_rule_locales',
        transaction,
      });

      await queryInterface.createTable('rule_policies', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false, unique: true},
        warningCap: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 5},
        warningTtlMonths: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 2},
        graceHours: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 24},
        banLadderMonths: {type: Sequelize.JSON, allowNull: false},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});

      await queryInterface.createTable('rule_actions', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        scope: {type: Sequelize.STRING(16), allowNull: false},
        playerId: {type: Sequelize.INTEGER, allowNull: true},
        submissionId: {type: Sequelize.INTEGER, allowNull: true},
        passId: {type: Sequelize.INTEGER, allowNull: true},
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        note: {type: Sequelize.TEXT, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_actions', ['playerId', 'createdAt'], {
        name: 'idx_rule_actions_player',
        transaction,
      });

      await queryInterface.createTable('player_sanctions', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        playerId: {type: Sequelize.INTEGER, allowNull: false},
        kind: {type: Sequelize.STRING(16), allowNull: false},
        startsAt: {type: Sequelize.DATE, allowNull: false},
        endsAt: {type: Sequelize.DATE, allowNull: true},
        ladderStep: {type: Sequelize.INTEGER, allowNull: true},
        sourceActionId: {type: Sequelize.INTEGER, allowNull: true},
        appealEligible: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false},
        createdBy: {type: Sequelize.UUID, allowNull: true},
        closedAt: {type: Sequelize.DATE, allowNull: true},
        closeReason: {type: Sequelize.STRING(32), allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('player_sanctions', ['playerId', 'closedAt'], {
        name: 'idx_player_sanctions_open',
        transaction,
      });

      await queryInterface.createTable('rule_incidents', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        actionId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rule_actions', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'CASCADE',
        },
        playerId: {type: Sequelize.INTEGER, allowNull: true},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        submissionId: {type: Sequelize.INTEGER, allowNull: true},
        passId: {type: Sequelize.INTEGER, allowNull: true},
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        snapshot: {type: Sequelize.JSON, allowNull: true},
        pointsApplied: {type: Sequelize.INTEGER, allowNull: false, defaultValue: 0},
        status: {type: Sequelize.STRING(16), allowNull: false},
        activatesAt: {type: Sequelize.DATE, allowNull: true},
        expiresAt: {type: Sequelize.DATE, allowNull: true},
        withdrawnAt: {type: Sequelize.DATE, allowNull: true},
        withdrawnBy: {type: Sequelize.UUID, allowNull: true},
        withdrawReason: {type: Sequelize.TEXT, allowNull: true},
        sanctionId: {
          type: Sequelize.INTEGER,
          allowNull: true,
          references: {model: 'player_sanctions', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'SET NULL',
        },
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('rule_incidents', ['playerId', 'status'], {
        name: 'idx_rule_incidents_player_status',
        transaction,
      });
      await queryInterface.addIndex('rule_incidents', ['status', 'activatesAt'], {
        name: 'idx_rule_incidents_activate',
        transaction,
      });
      await queryInterface.addIndex('rule_incidents', ['status', 'expiresAt'], {
        name: 'idx_rule_incidents_expire',
        transaction,
      });

      await queryInterface.createTable('level_rule_assignments', {
        id: {type: Sequelize.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false},
        levelId: {type: Sequelize.INTEGER, allowNull: false},
        ruleId: {
          type: Sequelize.INTEGER,
          allowNull: false,
          references: {model: 'rules', key: 'id'},
          onUpdate: 'CASCADE',
          onDelete: 'RESTRICT',
        },
        actorUserId: {type: Sequelize.UUID, allowNull: true},
        snapshot: {type: Sequelize.JSON, allowNull: true},
        removedAt: {type: Sequelize.DATE, allowNull: true},
        removedBy: {type: Sequelize.UUID, allowNull: true},
        createdAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
        updatedAt: {type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')},
      }, {transaction});
      await queryInterface.addIndex('level_rule_assignments', ['levelId', 'ruleId'], {
        unique: true,
        name: 'uq_level_rule_assignments',
        transaction,
      });

      await queryInterface.addColumn('players', 'passWarningBanCount', {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 0,
      }, {transaction});
      await queryInterface.addColumn('players', 'passPermanentAppealUsed', {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      }, {transaction});

      await queryInterface.sequelize.query(
        `INSERT INTO rule_policies (scope, warningCap, warningTtlMonths, graceHours, banLadderMonths, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, CAST(? AS JSON), NOW(), NOW())`,
        {
          replacements: [
            seed.policy.scope,
            seed.policy.warningCap,
            seed.policy.warningTtlMonths,
            seed.policy.graceHours,
            JSON.stringify(seed.policy.banLadderMonths),
          ],
          transaction,
        },
      );

      for (const group of seed.groups) {
        await queryInterface.bulkInsert('rule_groups', [{
          scope: group.scope,
          slug: group.slug,
          sortOrder: group.sortOrder,
          enabled: true,
          role: group.role,
          punishmentKind: group.punishmentKind,
          warningPoints: group.warningPoints,
          createdAt: new Date(),
          updatedAt: new Date(),
        }], {transaction});
        const [groupRows] = await queryInterface.sequelize.query(
          'SELECT id FROM rule_groups WHERE scope = ? AND slug = ? LIMIT 1',
          {replacements: [group.scope, group.slug], transaction},
        );
        const groupId = Number(groupRows[0].id);
        await queryInterface.bulkInsert('rule_group_locales', [{
          groupId,
          languageCode: 'en',
          title: group.title,
          summary: group.summary,
          createdAt: new Date(),
          updatedAt: new Date(),
        }], {transaction});

        for (const entry of group.rules) {
          await queryInterface.bulkInsert('rules', [{
            groupId,
            slug: entry.slug,
            sortOrder: entry.sortOrder,
            enabled: true,
            presentation: entry.presentation,
            punishmentKind: entry.punishmentKind,
            warningPoints: entry.warningPoints,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
          const [ruleRows] = await queryInterface.sequelize.query(
            'SELECT id FROM rules WHERE slug = ? LIMIT 1',
            {replacements: [entry.slug], transaction},
          );
          await queryInterface.bulkInsert('rule_locales', [{
            ruleId: Number(ruleRows[0].id),
            languageCode: 'en',
            title: entry.title,
            body: entry.body,
            createdAt: new Date(),
            updatedAt: new Date(),
          }], {transaction});
        }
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
      await queryInterface.removeColumn('players', 'passPermanentAppealUsed', {transaction});
      await queryInterface.removeColumn('players', 'passWarningBanCount', {transaction});
      await queryInterface.dropTable('level_rule_assignments', {transaction});
      await queryInterface.dropTable('rule_incidents', {transaction});
      await queryInterface.dropTable('player_sanctions', {transaction});
      await queryInterface.dropTable('rule_actions', {transaction});
      await queryInterface.dropTable('rule_policies', {transaction});
      await queryInterface.dropTable('rule_locales', {transaction});
      await queryInterface.dropTable('rules', {transaction});
      await queryInterface.dropTable('rule_group_locales', {transaction});
      await queryInterface.dropTable('rule_groups', {transaction});
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
