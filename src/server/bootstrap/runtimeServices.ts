import { logger } from '@/server/services/core/LoggerService.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import { redis } from '@/server/services/core/RedisService.js';
import { registerShutdownStep } from '@/server/bootstrap/shutdownCoordinator.js';
import { sweepWorkspaceRootOnBoot } from '@/server/services/core/WorkspaceService.js';

/**
 * Starts background integrations/services that are not part of Express wiring.
 */
export async function initializeRuntimeServices(): Promise<void> {
  // Wipe any orphan workspace dirs left behind by a prior SIGKILL before anything else
  // starts writing to disk.
  await sweepWorkspaceRootOnBoot();

  try {
    logger.info('Connecting to Redis...');
    await redis.connect();
  } catch (error) {
    logger.error('Error connecting to Redis:', error);
    logger.warn('Application will continue without Redis caching');
  }

  registerShutdownStep({
    name: 'redis',
    priority: 90,
    fn: () => redis.disconnect(),
  });

  if (redis.isConnected()) {
    const { startOutboxRelay, stopOutboxRelay } = await import('@/server/services/outbox/outboxRelay.js');
    const { startDiscordOutboxDispatcher } = await import('@/server/services/outbox/discordOutboxDispatcher.js');
    const { startNotificationOutboxDispatcher } = await import(
      '@/server/services/outbox/notificationOutboxDispatcher.js'
    );
    const { startNotificationPushDispatcher } = await import(
      '@/server/services/outbox/notificationPushDispatcher.js'
    );
    const { startFollowFanoutDispatcher } = await import(
      '@/server/services/outbox/followFanoutDispatcher.js'
    );
    const { startReferenceChangedDispatcher } = await import(
      '@/server/services/outbox/referenceChangedDispatcher.js'
    );
    const { startLevelReratedDispatcher } = await import(
      '@/server/services/outbox/levelReratedDispatcher.js'
    );
    const { OutboxRetentionService } = await import('@/server/services/outbox/OutboxRetentionService.js');
    const { sseManager } = await import('@/misc/utils/server/sse.js');
    const { startSubmissionQueueWorker } = await import(
      '@/server/services/submissions/submissionQueueWorker.js'
    );
    const { startAutoSubmissionLevelChanges } = await import(
      '@/server/services/autoSubmission/levelChangeDispatcher.js'
    );
    const stopAutoSubmissionChanges = startAutoSubmissionLevelChanges();
    if (stopAutoSubmissionChanges) {
      registerShutdownStep({
        name: 'auto-submission-changes',
        priority: 43,
        fn: stopAutoSubmissionChanges,
      });
    }
    startOutboxRelay();
    startDiscordOutboxDispatcher();
    startNotificationOutboxDispatcher();
    startNotificationPushDispatcher();
    startFollowFanoutDispatcher();
    startReferenceChangedDispatcher();
    startLevelReratedDispatcher();
    const { startReferenceLevelChangeDispatcher } = await import(
      '@/server/services/references/referenceLevelChangeDispatcher.js'
    );
    startReferenceLevelChangeDispatcher();
    await sseManager.startRedisFanout();
    OutboxRetentionService.startScheduledRetention();
    startSubmissionQueueWorker();
    registerShutdownStep({
      name: 'outbox-relay',
      priority: 44,
      fn: async () => {
        stopOutboxRelay();
      },
    });
    registerShutdownStep({
      name: 'sse-fanout',
      priority: 45,
      fn: async () => {
        await sseManager.stopRedisFanout();
      },
    });
  }

  try {
    logger.info('Starting Elasticsearch + CDC projectors...');
    const elasticsearchService = ElasticsearchService.getInstance();
    await elasticsearchService.initialize();
    const { startCdcProjectors } = await import('@/server/services/elasticsearch/projectors/startCdcProjectors.js');
    startCdcProjectors();
    const { ElasticsearchReconcileCronService } = await import(
      '@/server/services/elasticsearch/ElasticsearchReconcileCronService.js'
    );
    ElasticsearchReconcileCronService.startScheduledReconciliation();
  } catch (error) {
    logger.error('Error initializing Elasticsearch / CDC projectors:', error);
    logger.warn('Application will continue without Elasticsearch / CDC projector functionality');
  }

  const { RefreshTokenCleanupService } = await import('@/server/services/accounts/RefreshTokenCleanupService.js');
  RefreshTokenCleanupService.getInstance();

  const { AccountDeletionCleanupService } = await import('@/server/services/accounts/AccountDeletionCleanupService.js');
  AccountDeletionCleanupService.getInstance();

  const { PlayerBanExpiryService } = await import('@/server/services/accounts/PlayerBanExpiryService.js');
  PlayerBanExpiryService.getInstance();

  const { PassAnnouncementDelayCronService } = await import(
    '@/server/services/announcements/PassAnnouncementDelayCronService.js'
  );
  PassAnnouncementDelayCronService.getInstance();

  const { AuditLogService } = await import('@/server/services/core/AuditLogService.js');
  AuditLogService.startScheduledRetention();

  const { LeaderboardRankSnapshotCronService } = await import(
    '@/server/services/leaderboard/LeaderboardRankSnapshotCronService.js'
  );
  LeaderboardRankSnapshotCronService.startScheduledSnapshots();

  const { WeeklyScheduleFillCronService } = await import(
    '@/server/services/curations/WeeklyScheduleFillCronService.js'
  );
  WeeklyScheduleFillCronService.startScheduledFill();

  const { BotModsSyncCronService } = await import(
    '@/server/services/mods/BotModsSyncCronService.js'
  );
  BotModsSyncCronService.startScheduledSync();

  const { ArtistVerificationSyncCronService } = await import(
    '@/server/services/artists/ArtistVerificationSyncCronService.js'
  );
  ArtistVerificationSyncCronService.startScheduledSync();

  const { initUploadKinds } = await import('@/server/services/upload/registerKinds.js');
  initUploadKinds();

  const { registerBadgeHooks } = await import('@/server/services/badges/index.js');
  registerBadgeHooks();
}

/**
 * @deprecated Shutdown now runs through the coordinator; each service registers its own step.
 * Kept for back-compat with {@link registerGlobalProcessHandlers}' optional `onShutdown`.
 */
export async function shutdownRuntimeServices(): Promise<void> {
  // Intentional no-op — Redis is registered as a coordinator step above.
}
