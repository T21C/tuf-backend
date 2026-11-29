import {clientUrlEnv} from '@/config/app.config.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {clipDiscordDescription} from '@/misc/utils/textLimits.js';
import {createdByLine} from '@/server/services/discord/ratingThread.js';
import {executeWebhook} from '@/server/services/discord/discordWebhook.js';
import type {BadgeAwardRequest} from '@/models/badges/index.js';

function adminReviewsUrl(): string {
  const base = String(clientUrlEnv || 'http://localhost:5173').replace(/\/$/, '');
  return `${base}/admin/badges`;
}

export async function echoBadgeAwardRequest(input: {
  request: BadgeAwardRequest;
  badgeName: string;
  ownerLabel: string;
  videoUrl: string;
}): Promise<void> {
  const webhookUrl = (process.env.BADGE_REQ_ECHO_WEBHOOK || '').trim();
  if (!webhookUrl) {
    logger.warn('[badges] Award request echo webhook is not configured', {
      requestId: input.request.id,
    });
    return;
  }
  try {
    const mention = await createdByLine(input.request.requesterUserId, 'TUF user');
    const video = input.videoUrl.trim();
    await executeWebhook(
      webhookUrl,
      {
        content: mention.content,
        allowed_mentions: mention.allowed_mentions,
        embeds: [
          {
            title: input.badgeName.slice(0, 256),
            url: adminReviewsUrl(),
            description: clipDiscordDescription([
              `[Request #${input.request.id}](${adminReviewsUrl()})`,
              `Owner: ${input.ownerLabel}`,
              video ? `Video: ${video}` : null,
              input.request.passId ? `Pass: #${input.request.passId}` : null,
              '',
              'Reason:',
              input.request.reason || '',
            ].filter((part): part is string => part != null).join('\n')),
          },
        ],
      },
      { wait: 'true' },
    );
  } catch (error) {
    logger.warn('[badges] Award request echo webhook failed', {
      requestId: input.request.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
