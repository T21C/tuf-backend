import {Op} from 'sequelize';
import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import LevelTag from '@/models/levels/LevelTag.js';
import CurationType from '@/models/curations/CurationType.js';
import User from '@/models/auth/User.js';
import Pass from '@/models/passes/Pass.js';
import Player from '@/models/players/Player.js';
import {clientUrlEnv} from '@/config/app.config.js';
import {logger} from '@/server/services/core/LoggerService.js';
import type LevelRequest from '@/models/levels/LevelRequest.js';
import {
  activeGuildId,
  deleteWebhookMessage,
  discordJumpTarget,
  executeWebhook,
  jumpUrl,
  levelUrl,
  passUrl,
  logRatingThreadFailure,
} from '@/server/services/discord/discordWebhook.js';
import {
  closeRatingThread,
  createdByLine,
  createRatingThread,
  reopenRatingThread,
} from '@/server/services/discord/ratingThread.js';
import {clipDiscordDescription} from '@/misc/utils/textLimits.js';
import {selectIconSize} from '@/misc/utils/Utility.js';
import {appendSongSuffix} from '@/misc/utils/data/levelHelpers.js';
import {getPrimaryVideoLink} from '@/misc/utils/data/videoLinkParts.js';
import {
  appendRerateScoreTargetLines,
  formatRerateScoreTargetLines,
  isReportRequestType,
  normalizePositiveIdList,
} from '@/misc/utils/data/levelRequestValidation.js';
import {formatDifficultyRangeMarks} from '@/misc/utils/data/ratingThread.js';
import {excludeAutomaticTagIds, isRequestableLevelTag, loadSerializedAssignedTags} from '@/server/services/data/levelTagGroupService.js';
import {curationTypeEmojiMarkup} from '@/misc/utils/data/curationTypeEmojis.js';

export {discordJumpTarget, logRatingThreadFailure as logRequestDiscordFailure};

async function requestedCurationEmojis(typeIds: unknown): Promise<string> {
  const ids = Array.isArray(typeIds)
    ? [...new Set(typeIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!ids.length) return '';
  const types = await CurationType.findAll({
    where: {id: {[Op.in]: ids}},
    attributes: ['id', 'name'],
  });
  const byId = new Map(types.map((type) => [type.id, type]));
  return ids
    .map((id) => {
      const type = byId.get(id);
      if (!type) return '';
      return curationTypeEmojiMarkup(type.name) || type.name || `#${id}`;
    })
    .filter(Boolean)
    .join(' ');
}

const ECHO_WEBHOOK_ENV: Record<string, string> = {
  rerate: 'RERATE_REQ_ECHO_WEBHOOK',
  info_change: 'INFO_REQ_ECHO_WEBHOOK',
  tag: 'TAG_REQ_ECHO_WEBHOOK',
  level_report: 'LEVEL_REPORT_WEBHOOK_URL',
  pass_report: 'PASS_REPORT_WEBHOOK_URL',
};

const REPORT_EMBED_COLOR = 0xbb2222;

const INFO_KIND_LABELS: Record<string, string> = {
  song: 'Song',
  artist: 'Artist',
  credits: 'Credits',
  video: 'Video',
  download: 'Download',
  description: 'Description',
  multiple: 'Multiple',
};

const CREDIT_ROLE_LABELS: Record<string, string> = {
  charter: 'Charter',
  vfxer: 'VFXer',
  specialThanks: 'Special thanks',
};

function songArtistTitle(level: Level): string {
  const songBase = String(level.song || 'Unknown Song').trim() || 'Unknown Song';
  // level.song is the joined display name, so appending suffix again repeats it.
  const song = appendSongSuffix(songBase, level.suffix) || songBase;
  const artist = String(level.artist || 'Unknown Artist').trim() || 'Unknown Artist';
  return `${song} - ${artist}`.slice(0, 256);
}

function adminRequestUrl(type: string): string {
  const hash = type === 'info_change'
    ? 'info'
    : type === 'tag'
      ? 'tag'
      : type === 'curation'
        ? 'curation'
        : type === 'curation_rerate'
          ? 'curation-rerate'
          : type === 'level_report'
            ? 'level-report'
            : type === 'pass_report'
              ? 'pass-report'
              : 'rerate';
  const base = String(clientUrlEnv || 'http://localhost:5173').replace(/\/$/, '');
  return `${base}/admin/requests#${hash}`;
}

function profileUrl(playerId: number): string {
  const base = String(clientUrlEnv || 'http://localhost:5173').replace(/\/$/, '');
  return `${base}/profile/${playerId}`;
}

async function reporterAuthor(
  userId: string,
): Promise<{name: string; url?: string; icon_url?: string} | undefined> {
  const user = await User.findByPk(userId, {
    attributes: ['id', 'username', 'nickname', 'avatarUrl', 'playerId'],
  });
  if (!user) return undefined;
  const author: {name: string; url?: string; icon_url?: string} = {
    name: (user.nickname?.trim() || user.username?.trim() || 'Unknown').slice(0, 256),
  };
  if (typeof user.playerId === 'number' && user.playerId > 0) {
    author.url = profileUrl(user.playerId);
  }
  const avatar = user.avatarUrl?.trim();
  if (avatar) author.icon_url = avatar;
  return author;
}

function reportTitle(level: Level, speed: number | null | undefined): string {
  const songBase = String(level.song || 'Unknown Song').trim() || 'Unknown Song';
  const song = appendSongSuffix(songBase, level.suffix) || songBase;
  const artist = String(level.artist || 'Unknown Artist').trim() || 'Unknown Artist';
  const speedMark =
    typeof speed === 'number' && Number.isFinite(speed) && speed !== 1
      ? ` (${speed}x)`
      : '';
  return `${song}${speedMark} - ${artist}`.slice(0, 256);
}

function requestLinkLine(request: LevelRequest): string {
  return `[Request #${request.id}](${adminRequestUrl(request.type)})`;
}

function requestItemFooter(request: LevelRequest): {text: string} {
  if (request.type === 'pass_report') {
    const passId = Number(request.payload?.passId);
    if (Number.isInteger(passId) && passId > 0) return {text: `#${passId}`};
  }
  if (request.levelId == null) return {text: `Request #${request.id}`};
  return {text: `#${request.levelId}`};
}

async function difficultyEmbedThumbnail(level: Level): Promise<{url: string} | undefined> {
  let icon = typeof level.difficulty?.icon === 'string' ? level.difficulty.icon.trim() : '';
  if (!icon && level.diffId) {
    const row = await Difficulty.findByPk(level.diffId, {attributes: ['icon']});
    icon = row?.icon?.trim() || '';
  }
  if (!icon) return undefined;
  return {url: selectIconSize(icon, 'large') || icon};
}

function joinDescription(parts: Array<string | null | undefined>): string {
  return clipDiscordDescription(
    parts.filter((part): part is string => part != null).join('\n'),
  );
}

async function difficultyMarksByName(): Promise<Map<string, {name: string; emoji: string}>> {
  const rows = await Difficulty.findAll({attributes: ['name', 'emoji']});
  return new Map(
    rows.map((row) => {
      const name = String(row.name || '');
      return [name.toLowerCase(), {name, emoji: String(row.emoji || '').trim()}];
    }),
  );
}

function ratingMark(raw: string, byName: Map<string, {name: string; emoji: string}>): string {
  return formatDifficultyRangeMarks(raw, byName).emojis;
}

async function comparisonEchoLines(payload: Record<string, unknown>): Promise<string> {
  const ids = Array.isArray(payload.comparisons)
    ? payload.comparisons
      .map((row) => Number((row as {levelId?: number}).levelId))
      .filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (!ids.length) return '—';
  const levels = await Level.findAll({
    where: {id: {[Op.in]: ids}},
    attributes: ['id', 'song', 'artist', 'suffix'],
    include: [{model: Difficulty, as: 'difficulty', attributes: ['emoji'], required: false}],
  });
  const byId = new Map(levels.map((level) => [level.id, level]));
  return ids
    .map((id) => {
      const level = byId.get(id);
      if (!level) return `[#${id}](${levelUrl(id)})`;
      const emoji = String(level.difficulty?.emoji || '').trim();
      const label = `${emoji} ${songArtistTitle(level)}`.replace(/\s+/g, ' ').trim();
      return `[${label}](${levelUrl(id)})`;
    })
    .join('\n');
}

function creditEchoLines(payload: Record<string, unknown>): string[] {
  const team = payload.team && typeof payload.team === 'object' && !Array.isArray(payload.team)
    ? String((payload.team as {name?: unknown}).name || '').trim()
    : '';
  const credits = Array.isArray(payload.credits) ? payload.credits : [];
  const creditLines = credits.map((row) => {
    if (!row || typeof row !== 'object') return '';
    const credit = row as {name?: unknown; role?: unknown; isOwner?: unknown};
    const name = String(credit.name || '').trim() || 'Unknown';
    const roleKey = String(credit.role || '');
    const role = CREDIT_ROLE_LABELS[roleKey] || roleKey;
    const owner = credit.isOwner === true ? ' · owner' : '';
    return `${name} · ${role}${owner}`;
  }).filter(Boolean);
  return [
    `Team: ${team || '—'}`,
    'Credits:',
    creditLines.join('\n') || '—',
  ];
}

function infoChangeValueLines(payload: Record<string, unknown>): string[] {
  const kind = String(payload.kind || '');
  if (kind === 'song') {
    const label = appendSongSuffix(payload.songName, payload.suffix) || String(payload.songName || '').trim();
    return [`Change to: ${label || '—'}`];
  }
  if (kind === 'artist') {
    return [`Change to: ${String(payload.artistName || '').trim() || '—'}`];
  }
  if (kind === 'credits') return creditEchoLines(payload);
  if (kind === 'download') {
    const name = String(payload.originalName || '').trim();
    const value = String(payload.value || '').trim();
    if (name && value && name !== value) return [name, value];
    return [`Change to: ${name || value || '—'}`];
  }
  return [`Change to: ${String(payload.value || '').trim() || '—'}`];
}

async function tagNameLine(ids: number[]): Promise<string> {
  if (!ids.length) return '—';
  const tags = await LevelTag.findAll({
    where: {id: {[Op.in]: ids}},
    attributes: ['id', 'name'],
  });
  const byId = new Map(tags.map((tag) => [tag.id, tag.name]));
  return ids.map((id) => byId.get(id) || `#${id}`).join(', ');
}

async function currentAssignableTagIds(levelId: number): Promise<number[]> {
  const tags = await loadSerializedAssignedTags(levelId);
  return tags
    .filter((tag) => isRequestableLevelTag(tag))
    .map((tag) => Number(tag.id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

async function echoDescription(request: LevelRequest, level: Level): Promise<string> {
  const payload = request.payload || {};
  const link = requestLinkLine(request);
  const reason = ['Reason:', request.reason || ''];
  if (request.type === 'rerate') {
    const byName = await difficultyMarksByName();
    const frozen = ratingMark(String(payload.frozenDiffName || ''), byName) || '—';
    const requested = ratingMark(String(payload.requestedRating || ''), byName) || '—';
    return joinDescription([
      link,
      `Current: ${frozen}`,
      `Requested: ${requested}`,
      ...formatRerateScoreTargetLines(payload),
      '',
      'Comparisons:',
      await comparisonEchoLines(payload),
      ...reason,
    ]);
  }
  if (request.type === 'info_change') {
    const kind = String(payload.kind || '');
    return joinDescription([
      link,
      `Kind: ${INFO_KIND_LABELS[kind] || kind || '—'}`,
      ...infoChangeValueLines(payload),
      ...reason,
    ]);
  }
  if (isReportRequestType(request.type)) {
    return joinDescription([
      link,
      `Rule: ${String(payload.ruleTitle || payload.ruleSlug || 'Other')}`,
      request.type === 'pass_report' && payload.passId ? `Pass: #${payload.passId}` : null,
      ...reason,
    ]);
  }
  const targetIds = await excludeAutomaticTagIds(normalizePositiveIdList(payload.targetTagIds));
  const currentIds = await currentAssignableTagIds(level.id);
  const currentSet = new Set(currentIds);
  const targetSet = new Set(targetIds);
  return joinDescription([
    link,
    'Add:',
    await tagNameLine(targetIds.filter((id) => !currentSet.has(id))),
    'Remove:',
    await tagNameLine(currentIds.filter((id) => !targetSet.has(id))),
    ...reason,
  ]);
}

async function echoReportRequest(request: LevelRequest, level: Level, webhookUrl: string): Promise<void> {
  const payload = request.payload || {};
  const passId = Number(payload.passId);
  const pass = request.type === 'pass_report' && passId > 0
    ? await Pass.findByPk(passId, {
      attributes: ['id', 'videoLink', 'speed', 'playerId'],
      include: [{model: Player, as: 'player', attributes: ['id', 'name'], required: false}],
    })
    : null;
  const [mention, author] = await Promise.all([
    createdByLine(request.requesterUserId, 'TUF user'),
    reporterAuthor(request.requesterUserId),
  ]);
  const video = getPrimaryVideoLink(
    request.type === 'pass_report' ? pass?.videoLink : level.videoLink,
  );
  const rule = String(payload.ruleTitle || payload.ruleSlug || 'Other').trim() || 'Other';
  const reason = String(request.reason || '').trim() || '—';
  const passer = pass?.player?.name?.trim() || '—';
  const embed: Record<string, unknown> = {
    title: reportTitle(level, pass?.speed ?? null),
    color: REPORT_EMBED_COLOR,
    description: clipDiscordDescription([
      requestLinkLine(request),
      `Rule: ${rule}`,
      request.type === 'pass_report' ? `Passer: ${passer}` : null,
      '',
      `Video: ${video || '—'}`,
      '',
      'Reason:',
      reason,
    ].filter((part): part is string => part != null).join('\n')),
  };
  if (author) embed.author = author;
  embed.footer = requestItemFooter(request);
  const thumbnail = await difficultyEmbedThumbnail(level);
  if (thumbnail) embed.thumbnail = thumbnail;
  if (request.type === 'pass_report' && pass?.id) embed.url = passUrl(pass.id);
  else embed.url = levelUrl(level.id);
  await executeWebhook(
    webhookUrl,
    {
      content: mention.content,
      allowed_mentions: mention.allowed_mentions,
      embeds: [embed],
    },
    {wait: 'true'},
  );
}

/** Staff-channel copy of a new rerate, info-change, or tag request. Never stores a Discord URL. */
export async function echoNewLevelRequest(request: LevelRequest, level: Level): Promise<void> {
  if (request.type === 'ban_appeal' || !level) return;
  const envName = ECHO_WEBHOOK_ENV[request.type];
  if (!envName) return;
  const webhookUrl = (process.env[envName] || '').trim();
  if (!webhookUrl) {
    logger.warn('[level-request] Echo webhook is not configured', {
      requestId: request.id,
      type: request.type,
      envName,
    });
    return;
  }
  try {
    if (isReportRequestType(request.type)) {
      await echoReportRequest(request, level, webhookUrl);
      return;
    }
    const mention = await createdByLine(request.requesterUserId, 'TUF user');
    const thumbnail = await difficultyEmbedThumbnail(level);
    await executeWebhook(
      webhookUrl,
      {
        content: mention.content,
        allowed_mentions: mention.allowed_mentions,
        embeds: [
          {
            title: songArtistTitle(level),
            url: levelUrl(level.id),
            description: await echoDescription(request, level),
            footer: requestItemFooter(request),
            ...(thumbnail ? {thumbnail} : {}),
          },
        ],
      },
      {wait: 'true'},
    );
  } catch (error) {
    logger.warn('[level-request] Echo webhook failed', {
      requestId: request.id,
      type: request.type,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

function webhookEnvFor(type: string): string {
  if (type === 'curation_rerate') return 'CURATION_RERATE_WEBHOOK';
  if (type === 'curation') return 'CURATION_REQUEST_WEBHOOK';
  return 'RERATE_REQUEST_WEBHOOK';
}

/** Rerate threads go through the shared rating-thread module. Other posts are deleted. */
export async function deleteLevelRequestDiscordPost(
  request: LevelRequest,
  options: {actorUserId?: string; ping?: boolean} = {},
): Promise<'closed' | 'removed'> {
  const jump = discordJumpTarget(request.discordMessageUrl || '');
  if (!jump) {
    throw new Error('Stored Discord post URL is not a channel message link');
  }
  if (request.type === 'rerate') {
    if (!options.actorUserId) throw new Error('Closing a rating thread requires the acting user');
    const outcome = await closeRatingThread({
      threadUrl: request.discordMessageUrl || '',
      actorUserId: options.actorUserId,
      ping: options.ping === true,
    });
    return outcome === 'missing' ? 'removed' : 'closed';
  }
  const envName = webhookEnvFor(request.type);
  const webhookUrl = (process.env[envName] || '').trim();
  if (!webhookUrl) {
    throw new Error(`${envName} is not configured`);
  }
  await deleteWebhookMessage(webhookUrl, jump.messageId, null);
  return 'removed';
}

export async function reopenLevelRequestDiscordThread(
  request: LevelRequest,
  options: {actorUserId: string; ping?: boolean},
): Promise<'reopened' | 'missing'> {
  return reopenRatingThread({
    threadUrl: request.discordMessageUrl || '',
    actorUserId: options.actorUserId,
    ping: options.ping === true,
  });
}

export async function postRerateRequestThread(
  request: LevelRequest,
  level: Level,
  actorUserId: string,
  ping = false,
): Promise<{url: string | null}> {
  const payload = request.payload || {};
  const comparisonLevelIds = Array.isArray(payload.comparisons)
    ? payload.comparisons.map((row) => Number((row as {levelId?: number}).levelId)).filter((id) => id > 0)
    : [];
  return createRatingThread({
    levelId: level.id,
    requestedRating: String(payload.requestedRating || ''),
    reason: appendRerateScoreTargetLines(request.reason || '', payload),
    comparisonLevelIds,
    actorUserId,
    embedTitle: `Request #${request.id}`,
    ping,
  });
}

export async function postCurationRequestEmbed(request: LevelRequest, level: Level): Promise<{url: string | null}> {
  const envName = request.type === 'curation_rerate' ? 'CURATION_RERATE_WEBHOOK' : 'CURATION_REQUEST_WEBHOOK';
  const webhookUrl = (process.env[envName] || '').trim();
  if (!webhookUrl) {
    throw new Error(`${envName} is not configured`);
  }
  const addIds = request.payload?.addCurationTypeIds;
  const removeIds = request.payload?.removeCurationTypeIds;
  const hasDiff = request.type === 'curation_rerate' && (Array.isArray(addIds) || Array.isArray(removeIds));
  const mention = await createdByLine(request.requesterUserId, 'TUF user');
  const description = clipDiscordDescription(
    hasDiff
      ? [
          'Add:',
          (await requestedCurationEmojis(addIds)) || '—',
          'Remove:',
          (await requestedCurationEmojis(removeIds)) || '—',
          'Reason:',
          request.reason || '',
        ].join('\n')
      : [
          'Requested curations:',
          await requestedCurationEmojis(request.payload?.curationTypeIds),
          'Reason:',
          request.reason || '',
        ].join('\n'),
  );
  const thumbnail = await difficultyEmbedThumbnail(level);
  const message = await executeWebhook(
    webhookUrl,
    {
      content: mention.content,
      allowed_mentions: mention.allowed_mentions,
      embeds: [
        {
          title: songArtistTitle(level),
          url: levelUrl(level.id),
          description,
          footer: requestItemFooter(request),
          ...(thumbnail ? {thumbnail} : {}),
        },
      ],
    },
    {wait: 'true'},
  );
  const guildId = await activeGuildId();
  return {url: jumpUrl(guildId, message)};
}
