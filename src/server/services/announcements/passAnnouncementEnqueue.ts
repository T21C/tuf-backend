import crypto from 'crypto';
import { Op } from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import Player from '@/models/players/Player.js';
import Level from '@/models/levels/Level.js';
import { appendSongSuffix } from '@/misc/utils/data/levelHelpers.js';
import { AnnouncementJobService } from '@/server/services/announcements/AnnouncementJobService.js';
import { OutboxService } from '@/server/services/outbox/OutboxService.js';
import { OUTBOX_EVENT_TYPES } from '@/server/services/outbox/events.js';
import { isFutureAnnounceAt } from '@/misc/utils/pass/announcementDelay.js';

export type AnnouncementActor = {
  id: string;
  username?: string | null;
  nickname?: string | null;
};

export async function buildPassLabels(passIds: number[]): Promise<Map<number, string>> {
  const labels = new Map<number, string>();
  if (passIds.length === 0) return labels;
  const passes = await Pass.findAll({
    where: { id: { [Op.in]: passIds } },
    include: [
      { model: Level, as: 'level', attributes: ['song', 'artist', 'suffix'] },
      { model: Player, as: 'player', attributes: ['name'] },
    ],
  });
  for (const pass of passes) {
    const song = appendSongSuffix(pass.level?.song, pass.level?.suffix) || 'Unknown';
    const player = pass.player?.name || 'Unknown';
    labels.set(pass.id, `${song} — ${player}`);
  }
  return labels;
}

export async function enqueueImmediatePassAnnouncements(
  passIds: number[],
  user: AnnouncementActor,
) {
  const sorted = [...new Set(passIds.filter((id) => Number.isFinite(id) && id > 0))].sort(
    (a, b) => a - b,
  );
  if (sorted.length === 0) return null;

  const labelsByItemId = await buildPassLabels(sorted);
  const job = await AnnouncementJobService.createOrMergeRequest({
    kind: 'pass',
    itemIds: sorted,
    labelsByItemId,
    user,
  });

  if (job.addedItemIds.length > 0) {
    const nonce = crypto.randomUUID();
    await OutboxService.emit(OUTBOX_EVENT_TYPES.DiscordPassBatchAnnouncement, {
      aggregate: 'pass_webhook',
      aggregateId: nonce,
      dedupKey: null,
      payload: { passIds: job.addedItemIds },
    });
  }

  return job;
}

export async function enqueuePassAnnouncementsWithDelay(
  passIds: number[],
  user: AnnouncementActor,
) {
  const sorted = [...new Set(passIds.filter((id) => Number.isFinite(id) && id > 0))].sort(
    (a, b) => a - b,
  );
  if (sorted.length === 0) {
    return { job: null, scheduledPassIds: [] as number[] };
  }

  const passes = await Pass.findAll({
    where: { id: { [Op.in]: sorted }, isAnnounced: false, isDeleted: false },
    attributes: ['id', 'announceAt'],
  });

  const delayedIds: number[] = [];
  const immediateIds: number[] = [];
  for (const pass of passes) {
    if (isFutureAnnounceAt(pass.announceAt)) delayedIds.push(pass.id);
    else immediateIds.push(pass.id);
  }

  if (delayedIds.length > 0) {
    await Pass.update(
      {
        announcementHold: true,
        announcementScheduledBy: user.id || null,
      },
      { where: { id: { [Op.in]: delayedIds }, isAnnounced: false } },
    );
  }

  const job =
    immediateIds.length > 0 ? await enqueueImmediatePassAnnouncements(immediateIds, user) : null;

  return { job, scheduledPassIds: delayedIds };
}
