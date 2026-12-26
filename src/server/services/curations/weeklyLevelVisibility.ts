type WeeklyLevelVisibility = {
  isDeleted?: boolean | null;
  isHidden?: boolean | null;
  difficulty?: { name?: string | null } | null;
};

export function isCensoredWeeklyLevel(
  level: { difficulty?: { name?: string | null } | null } | null | undefined,
): boolean {
  return /^censored$/i.test(level?.difficulty?.name ?? '');
}

/** A weekly slot is only public when its level still exists, is not deleted or hidden, and is not Censored. */
export function isWeeklyLevelPublic(
  level: WeeklyLevelVisibility | null | undefined,
): boolean {
  if (!level) return false;
  if (level.isDeleted || level.isHidden) return false;
  return !isCensoredWeeklyLevel(level);
}
