import { maxTierCap, shownRequirement } from '../engine/curve.js';
import type { BadgeDraft } from '../engine/params.js';
import type { StoredBadge } from '../engine/grant.js';
import type { PassFact } from '../engine/evaluate.js';
import { parseValueExpr } from '../engine/valueExpr.js';

export type CreditUnit = 'days' | 'keys' | 'perfects' | 'id';

/** Unit of the credit when it is not a plain tally. */
export function creditUnit(expression: string | null | undefined): CreditUnit | null {
  if (!expression) return null;
  if (/\bgap\s*\(/.test(expression)) return 'days';
  if (/\bcurveDown\s*\(\s*min\s*\([\s\S]*\bkeyCount\b/.test(expression)) return 'keys';
  if (/\bcurveDown\s*\(\s*min\s*\([\s\S]*\bperfects\b/.test(expression)) return 'perfects';
  if (/\bresult\s*\([\s\S]*\bmin\s*\([\s\S]*\blevelId\b/.test(expression)) return 'id';
  return null;
}

export type PublicBadgeGroup = {
  groupId: number | null;
  groupName: string | null;
  groupSortOrder: number | null;
  sortOrder: number;
};

export type PublicBadgePendingRequest = {
  id: number;
  status: 'pending';
  createdAt: string;
};

export type PublicBadge = {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  purple: boolean;
  earned: boolean;
  secret: boolean;
  manual: boolean;
  requestable: boolean;
  pendingRequests: PublicBadgePendingRequest[];
  tier: number;
  maxTier: number | null;
  tierLabel: string | null;
  stat: BadgeDraft['display']['stat'];
  unit: CreditUnit | null;
  credit: number | null;
  bar: { from: number; to: number; value: number } | null;
  nextRequirement: number | null;
  groupId: number | null;
  groupName: string | null;
  groupSortOrder: number | null;
  sortOrder: number;
  confirm: {
    passId: number;
    clear: {
      id: number;
      accuracy: number | null;
      speed: number | null;
      isWorldsFirst: boolean;
      isWorldsFirstPP: boolean;
      isXPerfectMode: boolean;
      judgements: PassFact['judgements'];
      level: { id: number; song: string; artist: string; diffId: number } | null;
    };
  }[];
};

export type ProvingClear = PublicBadge['confirm'][number]['clear'];

function maxTierFromExpression(expression: string | null | undefined): number | null {
  const parsed = parseValueExpr(expression);
  if (!parsed.ok) return null;
  const ast = parsed.ast;
  if (ast.k !== 'call' || ast.callee.k !== 'name') return null;
  if (ast.callee.name !== 'curve' && ast.callee.name !== 'curveDown') return null;
  const end = ast.args[3];
  if (!end || end.k !== 'num') return null;
  const n = Math.floor(end.v);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

export function maxTierForDefinition(def: BadgeDraft): number | null {
  if (def.reducer === 'value') {
    return maxTierFromExpression(def.params.expression) ?? maxTierCap(def.curve);
  }
  return maxTierCap(def.curve);
}

export function toPublicBadge(
  def: BadgeDraft,
  state: StoredBadge | null,
  proving: ProvingClear[],
  placement?: PublicBadgeGroup,
  extra?: {
    matched?: boolean;
    requestable?: boolean;
    pendingRequests?: PublicBadgePendingRequest[];
  },
): PublicBadge | null {
  if (!def.id || !def.enabled) return null;
  const manual = def.grant === 'manualLock';
  const matched = extra?.matched === true;
  const storedTier = state?.tier ?? 0;
  const earned = storedTier > 0;
  if (manual && !earned && !matched) return null;
  if (def.secret && !earned && !matched) return null;
  const hideDetail = def.secret && !earned && !matched;
  const display = earned || matched ? state : null;
  const bar = display
    ? { from: display.barFrom, to: display.barTo, value: display.barValue }
    : null;
  const maxTier = maxTierForDefinition(def);
  const atMax = maxTier != null && storedTier >= maxTier;
  const confirm = earned && (def.confirm === 'accuracyFull' || def.confirm === 'judgementsFull')
    ? proving.map((clear) => ({ passId: clear.id, clear }))
    : [];
  return {
    id: def.id,
    slug: def.slug,
    name: def.name,
    description: def.display.description,
    icon: def.display.icon,
    color: def.display.color,
    purple: def.display.purple,
    earned,
    secret: def.secret,
    manual,
    requestable: extra?.requestable === true,
    pendingRequests: extra?.pendingRequests ?? [],
    tier: earned ? storedTier : 0,
    maxTier,
    tierLabel: earned ? state?.tierLabel ?? null : null,
    stat: def.display.stat,
    unit: creditUnit(def.params.expression),
    credit: hideDetail ? null : display?.credit ?? 0,
    bar: hideDetail ? null : bar,
    nextRequirement: hideDetail || atMax
      ? null
      : def.reducer === 'chase'
        ? null
        : def.reducer === 'pack' || def.reducer === 'percentOf' || def.reducer === 'coverage' || def.reducer === 'value'
          ? display?.barTo ?? null
          : shownRequirement(def.curve, earned ? storedTier + 1 : 1),
    groupId: placement?.groupId ?? null,
    groupName: placement?.groupName ?? null,
    groupSortOrder: placement?.groupSortOrder ?? null,
    sortOrder: placement?.sortOrder ?? 0,
    confirm,
  };
}
