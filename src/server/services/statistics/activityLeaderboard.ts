export type ActivityCountFields = {
  ratingCount?: number;
};

export type ActivityPage<T> = {
  rows: T[];
  totalUsers: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
};

/** Inclusive day count for a window whose start is 00:00:00.000 and whose end is 23:59:59.999. */
export function inclusiveActivityDays(start: Date, end: Date | null, now = new Date()): number {
  const endPoint = end ? end : endOfLocalDay(now);
  const millisecondsDiff = endPoint.getTime() - start.getTime();
  return Math.floor(millisecondsDiff / (1000 * 60 * 60 * 24)) + 1;
}

/** Active rows (count > 0) first, then by count descending. */
export function compareActivityByCount(a: ActivityCountFields, b: ActivityCountFields): number {
  const aActive = (a.ratingCount ?? 0) > 0;
  const bActive = (b.ratingCount ?? 0) > 0;
  if (aActive !== bActive) return aActive ? -1 : 1;
  return (b.ratingCount ?? 0) - (a.ratingCount ?? 0);
}

export function sliceActivityPage<T>(
  rows: readonly T[],
  page: number,
  offset: number,
  limit: number,
): ActivityPage<T> {
  const totalUsers = rows.length;
  const totalPages = Math.ceil(totalUsers / limit);
  return {
    rows: rows.slice(offset, offset + limit),
    totalUsers,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

function endOfLocalDay(now: Date): Date {
  const endPoint = new Date(now);
  endPoint.setHours(23, 59, 59, 999);
  return endPoint;
}
