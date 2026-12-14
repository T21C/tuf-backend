export const ANNOUNCEMENT_DELAY_MAX_MS = 365 * 24 * 60 * 60 * 1000;

export const PASS_ANNOUNCED_CLEAR = {
  isAnnounced: true,
  announcementHold: false,
  announceAt: null as Date | null,
  announcementScheduledBy: null as string | null,
};

export class AnnouncementDelayError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'AnnouncementDelayError';
    this.status = status;
  }
}

export function parseAnnounceAt(
  input: unknown,
  now = new Date(),
  options: { allowPast?: boolean } = {},
): Date | null {
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(String(input ?? ''));
  if (Number.isNaN(date.getTime())) {
    throw new AnnouncementDelayError('Invalid announcement time');
  }
  if (date.getTime() > now.getTime() + ANNOUNCEMENT_DELAY_MAX_MS) {
    throw new AnnouncementDelayError('Announcement time cannot be more than 365 days from now');
  }
  if (date.getTime() <= now.getTime()) {
    if (options.allowPast) return null;
    throw new AnnouncementDelayError('Announcement time must be in the future');
  }
  return date;
}

export function isFutureAnnounceAt(value: Date | string | null | undefined, now = new Date()): boolean {
  if (!value) return false;
  const date = value instanceof Date ? value : new Date(value);
  return !Number.isNaN(date.getTime()) && date.getTime() > now.getTime();
}

export function readAnnouncementRequestFromBody(
  body: Record<string, unknown>,
  now = new Date(),
): {
  skipAnnouncement: boolean;
  announceAt: Date | null;
  hasAnnouncementRequest: boolean;
} {
  const skipProvided = body.skipAnnouncement !== undefined;
  const atProvided = body.announceAt !== undefined;
  const hasAnnouncementRequest = skipProvided || atProvided;
  if (!hasAnnouncementRequest) {
    return { skipAnnouncement: false, announceAt: null, hasAnnouncementRequest: false };
  }
  const skipAnnouncement = body.skipAnnouncement === true || body.skipAnnouncement === 'true';
  if (skipAnnouncement || body.announceAt == null || body.announceAt === '') {
    return { skipAnnouncement, announceAt: null, hasAnnouncementRequest: true };
  }
  return {
    skipAnnouncement: false,
    announceAt: parseAnnounceAt(body.announceAt, now, { allowPast: true }),
    hasAnnouncementRequest: true,
  };
}

export function resolveAnnouncementOnCreate(
  submission: { skipAnnouncement?: boolean | null; announceAt?: Date | string | null },
  now = new Date(),
): { isAnnounced: boolean; announceAt: Date | null } {
  if (submission.skipAnnouncement) {
    return { isAnnounced: true, announceAt: null };
  }
  if (isFutureAnnounceAt(submission.announceAt, now)) {
    return {
      isAnnounced: false,
      announceAt: new Date(submission.announceAt as Date | string),
    };
  }
  return { isAnnounced: false, announceAt: null };
}

export function resolvePassAnnouncementOnCreate(
  submission: { skipAnnouncement?: boolean | null; announceAt?: Date | string | null },
  now = new Date(),
): {
  isAnnounced: boolean;
  announceAt: Date | null;
  announcementHold: boolean;
  announcementScheduledBy: null;
} {
  const resolved = resolveAnnouncementOnCreate(submission, now);
  return {
    ...resolved,
    announcementHold: false,
    announcementScheduledBy: null,
  };
}

export function resolveLevelAnnouncementOnCreate(
  submission: { skipAnnouncement?: boolean | null; announceAt?: Date | string | null },
  now = new Date(),
): { isAnnounced: boolean; announceAt: Date | null } {
  return resolveAnnouncementOnCreate(submission, now);
}
