import { CronJob } from 'cron';
import { logger } from '@/server/services/core/LoggerService.js';
import {
  WeeklyScheduleFillService,
  getWeekStartMonday,
} from '@/server/services/curations/WeeklyScheduleFillService.js';
import { addUtcDays } from '@/server/services/curations/weeklyScheduleFillLogic.js';

/** Sunday 06:00 UTC — auto-fill empty halls for the upcoming week. */
const NEXT_WEEK_CRON_SCHEDULE = '0 6 * * 0';
/** Hourly — refill any empty hall on the current week so weeklies stay populated. */
const CURRENT_WEEK_CRON_SCHEDULE = '0 * * * *';

export class WeeklyScheduleFillCronService {
  private static nextWeekCron: CronJob | null = null;
  private static currentWeekCron: CronJob | null = null;
  private static fillChain: Promise<void> = Promise.resolve();

  static startScheduledFill(): void {
    if (process.env.WEEKLY_CURATION_SCHEDULE_CRON_DISABLED === '1') {
      logger.info('Weekly curation schedule cron disabled (WEEKLY_CURATION_SCHEDULE_CRON_DISABLED=1)');
      return;
    }
    if (WeeklyScheduleFillCronService.nextWeekCron || WeeklyScheduleFillCronService.currentWeekCron) {
      return;
    }

    WeeklyScheduleFillCronService.nextWeekCron = new CronJob(
      NEXT_WEEK_CRON_SCHEDULE,
      async () => {
        try {
          await WeeklyScheduleFillCronService.runNextWeekFill();
        } catch (error) {
          logger.error('Weekly curation schedule cron failed', error);
        }
      },
      null,
      false,
      'UTC',
    );

    WeeklyScheduleFillCronService.currentWeekCron = new CronJob(
      CURRENT_WEEK_CRON_SCHEDULE,
      async () => {
        try {
          await WeeklyScheduleFillCronService.runCurrentWeekFill();
        } catch (error) {
          logger.error('Weekly curation current-week fill cron failed', error);
        }
      },
      null,
      false,
      'UTC',
    );

    WeeklyScheduleFillCronService.nextWeekCron.start();
    WeeklyScheduleFillCronService.currentWeekCron.start();
    logger.info('Weekly curation schedule cron started');

    void WeeklyScheduleFillCronService.runCatchUpFill().catch((error) => {
      logger.error('Weekly curation schedule catch-up fill failed', error);
    });
  }

  /** Fill empty halls for the current week and the upcoming week. */
  static async runCatchUpFill(): Promise<void> {
    await WeeklyScheduleFillCronService.runCurrentWeekFill();
    await WeeklyScheduleFillCronService.runNextWeekFill();
  }

  /** Fill empty halls on the current week (no-op when both halls already have public levels). */
  static async runCurrentWeekFill(): Promise<void> {
    const weekStart = getWeekStartMonday(new Date());
    await WeeklyScheduleFillCronService.fillEmptyHalls(weekStart, 'current');
  }

  /** Fill empty halls on the week starting next Monday. */
  static async runNextWeekFill(): Promise<void> {
    const nextMonday = addUtcDays(getWeekStartMonday(new Date()), 7);
    await WeeklyScheduleFillCronService.fillEmptyHalls(nextMonday, 'next');
  }

  private static fillEmptyHalls(weekStart: Date, label: 'current' | 'next'): Promise<void> {
    const run = WeeklyScheduleFillCronService.fillChain.then(
      () => WeeklyScheduleFillCronService.fillEmptyHallsNow(weekStart, label),
      () => WeeklyScheduleFillCronService.fillEmptyHallsNow(weekStart, label),
    );
    WeeklyScheduleFillCronService.fillChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private static async fillEmptyHallsNow(
    weekStart: Date,
    label: 'current' | 'next',
  ): Promise<void> {
    const result = await WeeklyScheduleFillService.fillWeek({
      weekStart,
      halls: 'both',
      scheduledBy: 'system',
      mode: 'cron',
    });

    const weekStartLabel = weekStart.toISOString().split('T')[0];
    if (result.skipped) {
      logger.info('[curation-schedule] Cron skipped (halls already populated)', {
        week: label,
        weekStart: weekStartLabel,
      });
      return;
    }

    logger.info('[curation-schedule] Cron filled empty halls', {
      week: label,
      weekStart: weekStartLabel,
      created: result.created,
      perHall: result.perHall,
    });
  }
}

export default WeeklyScheduleFillCronService;
