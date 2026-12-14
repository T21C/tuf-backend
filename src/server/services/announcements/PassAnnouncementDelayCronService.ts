import { CronJob } from 'cron';
import { Op } from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import User from '@/models/auth/User.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { DiscordWebhookGate } from '@/server/services/discord/DiscordWebhookGate.js';
import { enqueueImmediatePassAnnouncements } from '@/server/services/announcements/passAnnouncementEnqueue.js';
import { enqueueDueDelayedLevelAnnouncements } from '@/server/services/announcements/levelAnnouncementQueue.js';

const CRON_SCHEDULE = '* * * * *';
const BATCH_SIZE = 100;

export class PassAnnouncementDelayCronService {
  private static instance: PassAnnouncementDelayCronService;
  private cronJob: CronJob | null = null;
  private running = false;

  private constructor() {
    this.cronJob = new CronJob(CRON_SCHEDULE, () => {
      void this.runDueAnnouncements();
    });
    this.cronJob.start();
    logger.info('[PassAnnouncementDelay] Scheduled job started (every minute)');
  }

  public static getInstance(): PassAnnouncementDelayCronService {
    if (!PassAnnouncementDelayCronService.instance) {
      PassAnnouncementDelayCronService.instance = new PassAnnouncementDelayCronService();
    }
    return PassAnnouncementDelayCronService.instance;
  }

  public async runDueAnnouncements(): Promise<{ processed: number }> {
    if (this.running) return { processed: 0 };
    this.running = true;
    try {
      let dueLevels = 0;
      try {
        dueLevels = await enqueueDueDelayedLevelAnnouncements();
      } catch (err) {
        logger.error('[PassAnnouncementDelay] Failed to enqueue due levels', err);
      }

      if (await DiscordWebhookGate.isBlocked()) {
        return { processed: dueLevels };
      }

      const duePasses = await Pass.findAll({
        where: {
          announcementHold: true,
          isAnnounced: false,
          isDeleted: false,
          announceAt: { [Op.ne]: null, [Op.lte]: new Date() },
        },
        attributes: ['id', 'announcementScheduledBy'],
        limit: BATCH_SIZE,
      });

      if (duePasses.length === 0) return { processed: dueLevels };

      const idsByUser = new Map<string, number[]>();
      for (const pass of duePasses) {
        const key = pass.announcementScheduledBy || '';
        const list = idsByUser.get(key) || [];
        list.push(pass.id);
        idsByUser.set(key, list);
      }

      const userIds = [...idsByUser.keys()].filter(Boolean);
      const users = userIds.length
        ? await User.findAll({
            where: { id: { [Op.in]: userIds } },
            attributes: ['id', 'username', 'nickname'],
          })
        : [];
      const userById = new Map(users.map((user) => [user.id, user]));

      let processed = 0;
      for (const [userId, passIds] of idsByUser) {
        const user = userById.get(userId);
        try {
          await enqueueImmediatePassAnnouncements(passIds, {
            id: user?.id || userId,
            username: user?.username || 'announcement-delay',
            nickname: user?.nickname,
          });
          processed += passIds.length;
        } catch (err) {
          logger.error('[PassAnnouncementDelay] Failed to enqueue due passes', {
            userId,
            passIds,
            err,
          });
        }
      }

      return { processed: processed + dueLevels };
    } catch (err) {
      logger.error('[PassAnnouncementDelay] Due announcement run failed', err);
      return { processed: 0 };
    } finally {
      this.running = false;
    }
  }
}
