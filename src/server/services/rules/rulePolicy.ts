export const RULE_SCOPES = ['pass', 'level'] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

export const PUNISHMENT_KINDS = ['none', 'decline_only', 'warnings', 'permanent'] as const;
export type PunishmentKind = (typeof PUNISHMENT_KINDS)[number];

export const INCIDENT_STATUSES = [
  'pending',
  'active',
  'recorded',
  'spent',
  'expired',
  'withdrawn',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export type PunishmentSource = {
  punishmentKind: string | null;
  warningPoints: number | null;
};

export type ResolvedPunishment = {
  kind: PunishmentKind;
  warningPoints: number;
};

export type PassPolicyShape = {
  warningCap: number;
  warningTtlMonths: number;
  graceHours: number;
  banLadderMonths: Array<number | null>;
};

export const DEFAULT_PASS_POLICY: PassPolicyShape = {
  warningCap: 5,
  warningTtlMonths: 2,
  graceHours: 24,
  banLadderMonths: [1, 3, 6, 12, null],
};

export type BanState = 'none' | 'timed' | 'permanent';

export type ThresholdDecision =
  | {type: 'clear'}
  | {type: 'hold'}
  | {type: 'start'; step: number; months: number | null}
  | {type: 'queue'; step: number; months: number | null};

/** Staff escape hatch so a decline can name a case the listed rules do not cover. */
export const BUILTIN_OTHER_SLUG = {
  pass: 'pass-other',
  level: 'level-other',
} as const;

export type BuiltinOtherScope = keyof typeof BUILTIN_OTHER_SLUG;

export const BUILTIN_OTHER_COPY: Record<BuiltinOtherScope, {
  role: 'offense' | 'prose';
  punishmentKind: PunishmentKind | null;
  title: string;
  summary: string;
  body: string;
}> = {
  pass: {
    role: 'offense',
    punishmentKind: 'decline_only',
    title: 'Other',
    summary: 'A reason that is not listed',
    body: 'Use this when the clear should be declined for a reason that is not listed. Explain that reason in the note.',
  },
  level: {
    role: 'prose',
    punishmentKind: null,
    title: 'Other',
    summary: 'A reason that is not listed',
    body: 'Use this when the chart should be declined for a reason that is not listed. Explain that reason in the note.',
  },
};

export function isBuiltinOtherSlug(slug: string): boolean {
  return slug === BUILTIN_OTHER_SLUG.pass || slug === BUILTIN_OTHER_SLUG.level;
}

export function otherReasonNeedsExplanation(slugs: readonly string[], note: string | null | undefined): boolean {
  if (!slugs.some((slug) => isBuiltinOtherSlug(slug))) return false;
  return !String(note ?? '').trim();
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isRuleScope(value: unknown): value is RuleScope {
  return value === 'pass' || value === 'level';
}

export function isPunishmentKind(value: unknown): value is PunishmentKind {
  return typeof value === 'string' && (PUNISHMENT_KINDS as readonly string[]).includes(value);
}

export function slugifyRuleName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'rule';
}

export function isRuleSlug(value: string): boolean {
  return SLUG_PATTERN.test(value) && value.length <= 64;
}

export function addMonths(from: Date, months: number): Date {
  const result = new Date(from.getTime());
  result.setMonth(result.getMonth() + months);
  return result;
}

export function warningWindow(now: Date, graceHours: number, ttlMonths: number): {
  activatesAt: Date;
  expiresAt: Date;
} {
  const activatesAt = new Date(now.getTime() + graceHours * 60 * 60 * 1000);
  return {activatesAt, expiresAt: addMonths(now, ttlMonths)};
}

export function hasWarningStackingLock(
  incidents: Array<{
    status: string;
    pointsApplied: number;
    activatesAt?: Date | string | null;
  }>,
  now = new Date(),
): boolean {
  const t = now.getTime();
  return incidents.some((row) => {
    if (row.status !== 'pending' && row.status !== 'active') return false;
    if (!(Number(row.pointsApplied) > 0)) return false;
    if (row.activatesAt == null || row.activatesAt === '') return false;
    const at = new Date(row.activatesAt).getTime();
    return Number.isFinite(at) && at > t;
  });
}

export function resolvePunishment(group: PunishmentSource, rule: PunishmentSource): ResolvedPunishment {
  const raw = rule.punishmentKind ?? group.punishmentKind ?? 'none';
  const kind: PunishmentKind = isPunishmentKind(raw) ? raw : 'none';
  if (kind !== 'warnings') return {kind, warningPoints: 0};
  const points = rule.warningPoints ?? group.warningPoints ?? 0;
  const warningPoints = Number.isFinite(points) ? Math.max(0, Math.floor(points)) : 0;
  return {kind, warningPoints};
}

export function punishmentNeedsPlayer(kind: PunishmentKind): boolean {
  return kind === 'warnings' || kind === 'permanent';
}

export function ladderStep(banCount: number, ladder: Array<number | null>): {
  step: number;
  months: number | null;
} {
  const safe = ladder.length > 0 ? ladder : [null];
  const step = Math.min(Math.max(0, Math.floor(banCount) || 0), safe.length - 1);
  const months = safe[step];
  return {step, months: months == null ? null : months};
}

export function decideThreshold(input: {
  activePoints: number;
  cap: number;
  banCount: number;
  ladder: Array<number | null>;
  banState: BanState;
  hasQueuedSanction: boolean;
}): ThresholdDecision {
  if (input.activePoints < input.cap) return {type: 'clear'};
  if (input.banState === 'permanent') return {type: 'hold'};
  const next = ladderStep(input.banCount, input.ladder);
  if (input.banState === 'timed') {
    if (input.hasQueuedSanction) return {type: 'hold'};
    return {type: 'queue', step: next.step, months: next.months};
  }
  return {type: 'start', step: next.step, months: next.months};
}

export function countActivePoints(incidents: Array<{status: string; pointsApplied: number}>): number {
  return incidents.reduce((sum, row) => (
    row.status === 'active' || row.status === 'pending'
      ? sum + (Number(row.pointsApplied) || 0)
      : sum
  ), 0);
}

export function incidentReasonLine(title: string, kind: PunishmentKind, points: number): string {
  if (kind === 'permanent') return `${title} (permanent ban)`;
  if (kind === 'warnings') {
    const label = points === 1 ? 'warning' : 'warnings';
    return `${title} (+${points} ${label})`;
  }
  if (kind === 'decline_only') return `${title} (pass declined)`;
  return title;
}

export function composeActionReason(lines: string[], note: string | null | undefined): string {
  const parts = [...lines];
  const extra = typeof note === 'string' ? note.trim() : '';
  if (extra) parts.push('', extra);
  return parts.join('\n').slice(0, 20000);
}

export function pickLocale<T extends {languageCode: string}>(
  rows: T[],
  requested: string | null | undefined,
): T | null {
  if (!rows.length) return null;
  const wanted = (requested || 'en').trim().toLowerCase() === 'us'
    ? 'en'
    : (requested || 'en').trim().toLowerCase();
  return rows.find((row) => row.languageCode === wanted)
    ?? rows.find((row) => row.languageCode === 'en')
    ?? rows[0];
}

export function parseBanLadder(value: unknown): Array<number | null> | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return null;
  const ladder: Array<number | null> = [];
  for (const entry of value) {
    if (entry == null || entry === 'permanent') {
      ladder.push(null);
      continue;
    }
    const months = typeof entry === 'number' ? entry : Number(entry);
    if (!Number.isInteger(months) || months < 1 || months > 120) return null;
    ladder.push(months);
  }
  return ladder;
}

export function banStateOf(player: {
  isBanned?: boolean;
  bannedUntil?: Date | string | null;
} | null, now = new Date()): BanState {
  if (!player?.isBanned) return 'none';
  if (player.bannedUntil == null || player.bannedUntil === '') return 'permanent';
  const until = new Date(player.bannedUntil).getTime();
  if (Number.isNaN(until) || until <= now.getTime()) return 'none';
  return 'timed';
}

/** Stable id for the current ban. New bans get a new key so a dismissed banner or used appeal does not carry over. */
export function currentBanKey(
  player: {
    isBanned?: boolean;
    bannedUntil?: Date | string | null;
  } | null,
  openSanctionId?: number | null,
  now = new Date(),
): string | null {
  if (banStateOf(player, now) === 'none') return null;
  const sanctionId = Number(openSanctionId);
  if (Number.isInteger(sanctionId) && sanctionId > 0) return `sanction:${sanctionId}`;
  if (player?.bannedUntil) {
    const until = new Date(player.bannedUntil);
    if (!Number.isNaN(until.getTime())) return `until:${until.toISOString()}`;
  }
  return 'permanent';
}
