/** Normalize any date to that week's Monday at 00:00:00 UTC. */
export function getWeekStartMonday(date: Date | string): Date {
  const input = new Date(date);
  const dayOfWeek = input.getUTCDay();
  const daysToSubtract = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const monday = new Date(input);
  monday.setUTCDate(input.getUTCDate() - daysToSubtract);
  monday.setUTCHours(0, 0, 0, 0);
  return monday;
}

/** Cron fills a hall only when it has no publicly visible active levels. */
export function cronHallNeedsFill(publicActiveCount: number): boolean {
  return publicActiveCount <= 0;
}

export function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}
