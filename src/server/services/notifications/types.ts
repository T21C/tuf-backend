import {z} from 'zod';
import {LARGE_TEXT_MAX} from '@/misc/utils/textLimits.js';

export const NOTIFICATION_TYPES = {
  PassSubmissionSubmitted: 'pass.submission.submitted',
  PassSubmissionApproved: 'pass.submission.approved',
  PassSubmissionDeclined: 'pass.submission.declined',
  PassModified: 'pass.modified',
  PassDeleted: 'pass.deleted',
  PassRestored: 'pass.restored',
  PassLevelRerated: 'pass.level.rerated',
  ChartSubmissionSubmitted: 'chart.submission.submitted',
  ChartSubmissionApproved: 'chart.submission.approved',
  ChartSubmissionDeclined: 'chart.submission.declined',
  ChartDeleted: 'chart.deleted',
  ChartRestored: 'chart.restored',
  ChartVisibilityChanged: 'chart.visibility.changed',
  ChartModified: 'chart.modified',
  ChartSwapped: 'chart.swapped',
  ChartRated: 'chart.rated',
  ChartRerated: 'chart.rerated',
  ChartCurated: 'chart.curated',
  ChartCurationRemoved: 'chart.curation.removed',
  ChartWeeklySelected: 'chart.weekly.selected',
  ChartCleared: 'chart.cleared',
  FollowingPlayerPass: 'following.player.pass',
  FollowingCreatorLevel: 'following.creator.level',
  RequestUpdated: 'request.updated',
  AdminNotice: 'admin.notice',
  ReferenceChanged: 'reference.changed',
} as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

export const NOTIFICATION_CATEGORIES = [
  'submissions',
  'chart',
  'clears',
  'following',
  'notices',
  'references',
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export type NotificationChannel = 'inApp' | 'email' | 'discord' | 'push';

export const chartSnapshotPayloadSchema = z.object({
  levelId: z.number().int().positive(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  reason: z.string().max(LARGE_TEXT_MAX).nullable().optional(),
});

export type ChartSnapshotPayload = z.infer<typeof chartSnapshotPayloadSchema>;

export const passSubmissionPayloadSchema = chartSnapshotPayloadSchema.extend({
  submissionId: z.number().int().positive(),
  passId: z.number().int().positive().nullable(),
});

export type PassSubmissionPayload = z.infer<typeof passSubmissionPayloadSchema>;

export const passLifecyclePayloadSchema = chartSnapshotPayloadSchema.extend({
  passId: z.number().int().positive(),
});

export type PassLifecyclePayload = z.infer<typeof passLifecyclePayloadSchema>;

export const chartSubmissionPayloadSchema = z.object({
  submissionId: z.number().int().positive(),
  levelId: z.number().int().positive().nullable(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  reason: z.string().max(LARGE_TEXT_MAX).nullable().optional(),
});

export type ChartSubmissionPayload = z.infer<typeof chartSubmissionPayloadSchema>;

export const chartVisibilityPayloadSchema = chartSnapshotPayloadSchema.extend({
  isHidden: z.boolean(),
});

export type ChartVisibilityPayload = z.infer<typeof chartVisibilityPayloadSchema>;

export const chartRatedPayloadSchema = chartSnapshotPayloadSchema.extend({
  difficultyName: z.string().nullable().optional(),
});

export type ChartRatedPayload = z.infer<typeof chartRatedPayloadSchema>;

export const chartReratedPayloadSchema = chartSnapshotPayloadSchema.extend({
  previousDifficultyName: z.string().nullable(),
  difficultyName: z.string().nullable(),
});

export type ChartReratedPayload = z.infer<typeof chartReratedPayloadSchema>;

export const requestUpdatedPayloadSchema = z.object({
  requestId: z.number().int().positive(),
  requestType: z.string(),
  status: z.string(),
  levelId: z.number().int().positive().nullable(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  suffix: z.string().nullable().optional(),
  event: z.enum(['status', 'note']).optional(),
  publicNote: z.string().max(LARGE_TEXT_MAX).nullable().optional(),
  actorName: z.string().nullable().optional(),
  requestedRating: z.string().nullable().optional(),
  previousDifficulty: z.string().nullable().optional(),
  settledDifficulty: z.string().nullable().optional(),
  reportItem: z.enum(['pass', 'level']).optional(),
  ruleTitle: z.string().nullable().optional(),
});

export type RequestUpdatedPayload = z.infer<typeof requestUpdatedPayloadSchema>;

export const chartWeeklyPayloadSchema = chartSnapshotPayloadSchema.extend({
  weekStart: z.string(),
});

export const chartSwappedPayloadSchema = chartSnapshotPayloadSchema.extend({
  swappedWithLevelId: z.number().int().positive(),
  swappedWithSong: z.string().nullable(),
  swappedWithArtist: z.string().nullable(),
});

export type ChartSwappedPayload = z.infer<typeof chartSwappedPayloadSchema>;

export type ChartWeeklyPayload = z.infer<typeof chartWeeklyPayloadSchema>;

export const followingPlayerPassPayloadSchema = z.object({
  passId: z.number().int().positive(),
  levelId: z.number().int().positive(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  playerId: z.number().int().positive(),
  playerName: z.string().nullable(),
});

export type FollowingPlayerPassPayload = z.infer<typeof followingPlayerPassPayloadSchema>;

export const followingCreatorLevelPayloadSchema = z.object({
  levelId: z.number().int().positive(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  creatorId: z.number().int().positive(),
  creatorName: z.string().nullable(),
});

export type FollowingCreatorLevelPayload = z.infer<typeof followingCreatorLevelPayloadSchema>;

export const adminNoticePayloadSchema = z.object({
  message: z.string().trim().min(1).max(LARGE_TEXT_MAX),
  actorName: z.string().nullable().optional(),
});

export type AdminNoticePayload = z.infer<typeof adminNoticePayloadSchema>;

export const referenceChangedPayloadSchema = z.object({
  kind: z.enum(['added', 'removed', 'type', 'file', 'rerated', 'hidden', 'deleted']),
  levelId: z.number().int().positive(),
  song: z.string().nullable(),
  artist: z.string().nullable(),
  difficultyNames: z.string(),
  type: z.string().nullable().optional(),
  previousType: z.string().nullable().optional(),
  previousDifficultyName: z.string().nullable().optional(),
});

export type ReferenceChangedNotificationPayload = z.infer<typeof referenceChangedPayloadSchema>;

export type NotificationPayloadByType = {
  [NOTIFICATION_TYPES.PassSubmissionSubmitted]: PassSubmissionPayload;
  [NOTIFICATION_TYPES.PassSubmissionApproved]: PassSubmissionPayload;
  [NOTIFICATION_TYPES.PassSubmissionDeclined]: PassSubmissionPayload;
  [NOTIFICATION_TYPES.PassModified]: PassLifecyclePayload;
  [NOTIFICATION_TYPES.PassDeleted]: PassLifecyclePayload;
  [NOTIFICATION_TYPES.PassRestored]: PassLifecyclePayload;
  [NOTIFICATION_TYPES.PassLevelRerated]: ChartReratedPayload;
  [NOTIFICATION_TYPES.ChartSubmissionSubmitted]: ChartSubmissionPayload;
  [NOTIFICATION_TYPES.ChartSubmissionApproved]: ChartSubmissionPayload;
  [NOTIFICATION_TYPES.ChartSubmissionDeclined]: ChartSubmissionPayload;
  [NOTIFICATION_TYPES.ChartDeleted]: ChartSnapshotPayload;
  [NOTIFICATION_TYPES.ChartRestored]: ChartSnapshotPayload;
  [NOTIFICATION_TYPES.ChartVisibilityChanged]: ChartVisibilityPayload;
  [NOTIFICATION_TYPES.ChartModified]: ChartSnapshotPayload;
  [NOTIFICATION_TYPES.ChartSwapped]: ChartSwappedPayload;
  [NOTIFICATION_TYPES.ChartRated]: ChartRatedPayload;
  [NOTIFICATION_TYPES.ChartRerated]: ChartReratedPayload;
  [NOTIFICATION_TYPES.RequestUpdated]: RequestUpdatedPayload;
  [NOTIFICATION_TYPES.ChartCurated]: ChartSnapshotPayload;
  [NOTIFICATION_TYPES.ChartCurationRemoved]: ChartSnapshotPayload;
  [NOTIFICATION_TYPES.ChartWeeklySelected]: ChartWeeklyPayload;
  [NOTIFICATION_TYPES.ChartCleared]: FollowingPlayerPassPayload;
  [NOTIFICATION_TYPES.FollowingPlayerPass]: FollowingPlayerPassPayload;
  [NOTIFICATION_TYPES.FollowingCreatorLevel]: FollowingCreatorLevelPayload;
  [NOTIFICATION_TYPES.AdminNotice]: AdminNoticePayload;
  [NOTIFICATION_TYPES.ReferenceChanged]: ReferenceChangedNotificationPayload;
};

export type NotificationChannelDefaults = Record<NotificationChannel, boolean>;

export type NotificationLockedChannels = Partial<Record<NotificationChannel, boolean>>;

export interface NotificationTypeDefinition<K extends NotificationType = NotificationType> {
  id: K;
  category: NotificationCategory;
  payload: z.ZodType<NotificationPayloadByType[K]>;
  defaults: NotificationChannelDefaults;
  lockedChannels: NotificationLockedChannels;
  i18nKey: string;
  href: (payload: NotificationPayloadByType[K]) => string | null;
}

const DEFAULT_CHANNELS: NotificationChannelDefaults = {
  inApp: true,
  email: false,
  discord: false,
  push: false,
};

function chartSubmissionHref(payload: ChartSubmissionPayload): string | null {
  if (payload.levelId) return `/levels/${payload.levelId}`;
  return null;
}

function levelHref(payload: {levelId: number}): string {
  return `/levels/${payload.levelId}`;
}

function passOrLevelHref(payload: {passId?: number | null; levelId: number}): string {
  if (payload.passId) return `/passes/${payload.passId}`;
  return levelHref(payload);
}

function def<K extends NotificationType>(
  id: K,
  category: NotificationCategory,
  payload: z.ZodType<NotificationPayloadByType[K]>,
  href: (payload: NotificationPayloadByType[K]) => string | null,
  extras?: {
    defaults?: Partial<NotificationChannelDefaults>;
    lockedChannels?: NotificationLockedChannels;
  },
): NotificationTypeDefinition<K> {
  return {
    id,
    category,
    payload,
    defaults: extras?.defaults ? {...DEFAULT_CHANNELS, ...extras.defaults} : DEFAULT_CHANNELS,
    lockedChannels: extras?.lockedChannels ?? {},
    i18nKey: `notifications.types.${id}`,
    href,
  };
}

const notificationTypeRegistry: {
  [K in NotificationType]: NotificationTypeDefinition<K>;
} = {
  [NOTIFICATION_TYPES.PassSubmissionSubmitted]: def(
    NOTIFICATION_TYPES.PassSubmissionSubmitted,
    'submissions',
    passSubmissionPayloadSchema,
    passOrLevelHref,
  ),
  [NOTIFICATION_TYPES.PassSubmissionApproved]: def(
    NOTIFICATION_TYPES.PassSubmissionApproved,
    'submissions',
    passSubmissionPayloadSchema,
    passOrLevelHref,
  ),
  [NOTIFICATION_TYPES.PassSubmissionDeclined]: def(
    NOTIFICATION_TYPES.PassSubmissionDeclined,
    'submissions',
    passSubmissionPayloadSchema,
    passOrLevelHref,
  ),
  [NOTIFICATION_TYPES.PassModified]: def(
    NOTIFICATION_TYPES.PassModified,
    'clears',
    passLifecyclePayloadSchema,
    (payload) => `/passes/${payload.passId}`,
  ),
  [NOTIFICATION_TYPES.PassDeleted]: def(
    NOTIFICATION_TYPES.PassDeleted,
    'clears',
    passLifecyclePayloadSchema,
    (payload) => `/passes/${payload.passId}`,
  ),
  [NOTIFICATION_TYPES.PassRestored]: def(
    NOTIFICATION_TYPES.PassRestored,
    'clears',
    passLifecyclePayloadSchema,
    (payload) => `/passes/${payload.passId}`,
  ),
  [NOTIFICATION_TYPES.PassLevelRerated]: def(
    NOTIFICATION_TYPES.PassLevelRerated,
    'clears',
    chartReratedPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartSubmissionSubmitted]: def(
    NOTIFICATION_TYPES.ChartSubmissionSubmitted,
    'submissions',
    chartSubmissionPayloadSchema,
    chartSubmissionHref,
  ),
  [NOTIFICATION_TYPES.ChartSubmissionApproved]: def(
    NOTIFICATION_TYPES.ChartSubmissionApproved,
    'submissions',
    chartSubmissionPayloadSchema,
    chartSubmissionHref,
  ),
  [NOTIFICATION_TYPES.ChartSubmissionDeclined]: def(
    NOTIFICATION_TYPES.ChartSubmissionDeclined,
    'submissions',
    chartSubmissionPayloadSchema,
    chartSubmissionHref,
  ),
  [NOTIFICATION_TYPES.ChartDeleted]: def(
    NOTIFICATION_TYPES.ChartDeleted,
    'chart',
    chartSnapshotPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartRestored]: def(
    NOTIFICATION_TYPES.ChartRestored,
    'chart',
    chartSnapshotPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartVisibilityChanged]: def(
    NOTIFICATION_TYPES.ChartVisibilityChanged,
    'chart',
    chartVisibilityPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartModified]: def(
    NOTIFICATION_TYPES.ChartModified,
    'chart',
    chartSnapshotPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartSwapped]: def(
    NOTIFICATION_TYPES.ChartSwapped,
    'chart',
    chartSwappedPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartRated]: def(
    NOTIFICATION_TYPES.ChartRated,
    'chart',
    chartRatedPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartRerated]: def(
    NOTIFICATION_TYPES.ChartRerated,
    'chart',
    chartReratedPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartCurated]: def(
    NOTIFICATION_TYPES.ChartCurated,
    'chart',
    chartSnapshotPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartCurationRemoved]: def(
    NOTIFICATION_TYPES.ChartCurationRemoved,
    'chart',
    chartSnapshotPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartWeeklySelected]: def(
    NOTIFICATION_TYPES.ChartWeeklySelected,
    'chart',
    chartWeeklyPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.ChartCleared]: def(
    NOTIFICATION_TYPES.ChartCleared,
    'chart',
    followingPlayerPassPayloadSchema,
    (payload) => `/passes/${payload.passId}`,
    {defaults: {inApp: false}},
  ),
  [NOTIFICATION_TYPES.FollowingPlayerPass]: def(
    NOTIFICATION_TYPES.FollowingPlayerPass,
    'following',
    followingPlayerPassPayloadSchema,
    (payload) => `/passes/${payload.passId}`,
  ),
  [NOTIFICATION_TYPES.FollowingCreatorLevel]: def(
    NOTIFICATION_TYPES.FollowingCreatorLevel,
    'following',
    followingCreatorLevelPayloadSchema,
    levelHref,
  ),
  [NOTIFICATION_TYPES.RequestUpdated]: def(
    NOTIFICATION_TYPES.RequestUpdated,
    'submissions',
    requestUpdatedPayloadSchema,
    (payload) => `/submissions?tab=requests&request=${payload.requestId}`,
  ),
  [NOTIFICATION_TYPES.AdminNotice]: def(
    NOTIFICATION_TYPES.AdminNotice,
    'notices',
    adminNoticePayloadSchema,
    () => null,
    {lockedChannels: {inApp: true}},
  ),
  [NOTIFICATION_TYPES.ReferenceChanged]: def(
    NOTIFICATION_TYPES.ReferenceChanged,
    'references',
    referenceChangedPayloadSchema,
    levelHref,
  ),
};

export function isNotificationType(value: string): value is NotificationType {
  return Object.values(NOTIFICATION_TYPES).includes(value as NotificationType);
}

export function isNotificationCategory(value: string): value is NotificationCategory {
  return (NOTIFICATION_CATEGORIES as readonly string[]).includes(value);
}

export function getNotificationTypeDefinition<K extends NotificationType>(
  type: K,
): NotificationTypeDefinition<K> {
  return notificationTypeRegistry[type];
}

export function listNotificationTypeDefinitions(): NotificationTypeDefinition[] {
  return Object.values(NOTIFICATION_TYPES).map(
    (type) => notificationTypeRegistry[type] as NotificationTypeDefinition,
  );
}

export function listNotificationCategories(): NotificationCategory[] {
  return [...NOTIFICATION_CATEGORIES];
}

export function resolveNotificationHref(type: string, payload: unknown): string | null {
  if (!isNotificationType(type)) return null;
  const definition = getNotificationTypeDefinition(type);
  const parsed = definition.payload.safeParse(payload);
  if (!parsed.success) return null;
  return definition.href(parsed.data);
}

export function channelEnabled(
  definition: {
    defaults: NotificationChannelDefaults;
    lockedChannels: NotificationLockedChannels;
  },
  channel: NotificationChannel,
  override: boolean | undefined,
): boolean {
  if (definition.lockedChannels[channel]) {
    return definition.defaults[channel];
  }
  if (typeof override === 'boolean') return override;
  return definition.defaults[channel];
}
