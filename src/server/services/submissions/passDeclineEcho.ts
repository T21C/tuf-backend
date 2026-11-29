import {clientUrlEnv} from '@/config/app.config.js';
import User from '@/models/auth/User.js';
import {appendSongSuffix} from '@/misc/utils/data/levelHelpers.js';
import {getPrimaryVideoLink} from '@/misc/utils/data/videoLinkParts.js';
import {clipDiscordDescription} from '@/misc/utils/textLimits.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {actorCredit} from '@/server/services/discord/ratingThread.js';
import {executeWebhook, levelUrl} from '@/server/services/discord/discordWebhook.js';

const DECLINE_EMBED_COLOR = 0xbb2222;

export type PassDeclineEchoInput = {
  submissionId: number;
  levelId: number | null;
  song: string | null;
  artist: string | null;
  suffix: string | null;
  speed: number | null;
  passer: string | null;
  videoLink: string | null;
  submitterUserId: string | null;
  actorId: string | null;
  reason: string | null;
};

function siteBase(): string {
  return String(clientUrlEnv || 'http://localhost:5173').replace(/\/$/, '');
}

function profileUrl(playerId: number): string {
  return `${siteBase()}/profile/${playerId}`;
}

function declineTitle(input: PassDeclineEchoInput): string {
  const songBase = String(input.song || 'Unknown Song').trim() || 'Unknown Song';
  const song = appendSongSuffix(songBase, input.suffix) || songBase;
  const artist = String(input.artist || 'Unknown Artist').trim() || 'Unknown Artist';
  const speed = input.speed;
  const speedMark =
    typeof speed === 'number' && Number.isFinite(speed) && speed !== 1
      ? ` (${speed}x)`
      : '';
  return `${song}${speedMark} - ${artist}`.slice(0, 256);
}

async function declinedByLine(
  actorId: string | null,
): Promise<{content: string; allowed_mentions: {parse: string[]; users: string[]}}> {
  if (!actorId) {
    return {
      content: 'declined by (TUF staff)',
      allowed_mentions: {parse: [], users: []},
    };
  }
  const actor = await actorCredit(actorId, 'TUF staff');
  return {
    content: `declined by ${actor.who}`,
    allowed_mentions: {parse: [], users: actor.userIds},
  };
}

async function submitterAuthor(
  submitterUserId: string | null,
): Promise<{name: string; url?: string; icon_url?: string} | undefined> {
  if (!submitterUserId) return undefined;
  const user = await User.findByPk(submitterUserId, {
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

export async function echoPassDecline(input: PassDeclineEchoInput): Promise<void> {
  const webhookUrl = (process.env.PASS_SUBMISSION_RADAR_WEBHOOK_URL || '').trim();
  if (!webhookUrl) {
    logger.warn('[submissions] Pass decline echo webhook is not configured', {
      submissionId: input.submissionId,
    });
    return;
  }
  try {
    const [mention, author] = await Promise.all([
      declinedByLine(input.actorId),
      submitterAuthor(input.submitterUserId),
    ]);
    const video = getPrimaryVideoLink(input.videoLink);
    const passer = String(input.passer || '').trim() || '—';
    const reason = String(input.reason || '').trim() || '—';
    const embed: Record<string, unknown> = {
      title: declineTitle(input),
      color: DECLINE_EMBED_COLOR,
      description: clipDiscordDescription(
        [`Passer: ${passer}`, '', `Video: ${video || '—'}`, '', 'Reason:', reason].join('\n'),
      ),
    };
    if (author) embed.author = author;
    if (typeof input.levelId === 'number' && input.levelId > 0) {
      embed.url = levelUrl(input.levelId);
    }
    await executeWebhook(
      webhookUrl,
      {
        content: mention.content,
        allowed_mentions: mention.allowed_mentions,
        embeds: [embed],
      },
      {wait: 'true'},
    );
  } catch (error) {
    logger.warn('[submissions] Pass decline echo webhook failed', {
      submissionId: input.submissionId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
