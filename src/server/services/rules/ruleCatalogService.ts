import {Op} from 'sequelize';
import {listConfiguredSiteLanguageCodes, SITE_LANGUAGE_CONFIGS} from '@/config/siteLanguages.js';
import RuleGroup from '@/models/rules/RuleGroup.js';
import RuleGroupLocale from '@/models/rules/RuleGroupLocale.js';
import Rule from '@/models/rules/Rule.js';
import RuleLocale from '@/models/rules/RuleLocale.js';
import RulePolicy from '@/models/rules/RulePolicy.js';
import {CacheInvalidation} from '@/server/middleware/cache.js';
import {
  BUILTIN_OTHER_COPY,
  BUILTIN_OTHER_SLUG,
  DEFAULT_PASS_POLICY,
  isBuiltinOtherSlug,
  isPunishmentKind,
  isRuleScope,
  isRuleSlug,
  parseBanLadder,
  pickLocale,
  resolvePunishment,
  slugifyRuleName,
  type BuiltinOtherScope,
  type PassPolicyShape,
  type PunishmentKind,
  type ResolvedPunishment,
  type RuleScope,
} from '@/server/services/rules/rulePolicy.js';

export const RULES_CACHE_TAG = 'rules:public';

export class RuleCatalogError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'RuleCatalogError';
    this.status = status;
  }
}

type GroupRow = RuleGroup & {locales?: RuleGroupLocale[]; rules?: RuleRow[]};
type RuleRow = Rule & {locales?: RuleLocale[]; group?: RuleGroup};

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function nullableKind(value: unknown): PunishmentKind | null {
  if (value == null || value === '' || value === 'inherit') return null;
  if (!isPunishmentKind(value)) {
    throw new RuleCatalogError(400, 'Unknown punishment');
  }
  return value;
}

function nullablePoints(value: unknown): number | null {
  if (value == null || value === '') return null;
  const points = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(points) || points < 1 || points > 99) {
    throw new RuleCatalogError(400, 'Warning points must be an integer from 1 to 99');
  }
  return points;
}

async function invalidatePublicRules(): Promise<void> {
  await CacheInvalidation.invalidateTag(RULES_CACHE_TAG).catch(() => undefined);
}

export async function loadPassPolicy(): Promise<PassPolicyShape> {
  const row = await RulePolicy.findOne({where: {scope: 'pass'}});
  if (!row) return DEFAULT_PASS_POLICY;
  const ladder = parseBanLadder(row.banLadderMonths) ?? DEFAULT_PASS_POLICY.banLadderMonths;
  return {
    warningCap: row.warningCap,
    warningTtlMonths: row.warningTtlMonths,
    graceHours: row.graceHours,
    banLadderMonths: ladder,
  };
}

function serializePolicy(policy: PassPolicyShape | null) {
  if (!policy) return null;
  return {
    warningCap: policy.warningCap,
    warningTtlMonths: policy.warningTtlMonths,
    graceHours: policy.graceHours,
    banLadderMonths: policy.banLadderMonths,
  };
}

async function loadGroups(scope: RuleScope): Promise<GroupRow[]> {
  const groups = await RuleGroup.findAll({
    where: {scope},
    include: [
      {model: RuleGroupLocale, as: 'locales'},
      {model: Rule, as: 'rules', include: [{model: RuleLocale, as: 'locales'}]},
    ],
  });
  return groups as GroupRow[];
}

export type PublicRuleCatalog = {
  scope: RuleScope;
  policy: PassPolicyShape | null;
  groups: Array<{
    id: number;
    slug: string;
    role: string;
    sortOrder: number;
    title: string;
    summary: string | null;
    punishment: ResolvedPunishment | null;
    rules: Array<{
      id: number;
      slug: string;
      title: string;
      body: string;
      punishment: ResolvedPunishment | null;
    }>;
  }>;
};

function isDuplicateEntry(error: unknown): boolean {
  const coded = error as {parent?: {code?: string}; original?: {code?: string}};
  const code = coded.parent?.code || coded.original?.code;
  return code === 'ER_DUP_ENTRY';
}

export async function listPublicCatalog(scope: RuleScope, language: string | null): Promise<PublicRuleCatalog> {
  let loaded = await loadGroups(scope);
  const otherSlug = BUILTIN_OTHER_SLUG[scope];
  const otherReady = loaded.some((group) => (
    group.slug === otherSlug
    && group.enabled
    && (group.rules ?? []).some((rule) => rule.slug === otherSlug && rule.enabled)
  ));
  if (!otherReady) {
    try {
      await ensureBuiltinOtherRule(scope);
    } catch (error) {
      if (!isDuplicateEntry(error)) throw error;
    }
    loaded = await loadGroups(scope);
  }
  const groups = loaded
    .filter((group) => group.enabled)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const policy = scope === 'pass' ? await loadPassPolicy() : null;
  return {
    scope,
    policy: serializePolicy(policy),
    groups: groups.map((group) => {
      const groupLocale = pickLocale(group.locales ?? [], language);
      const rules = (group.rules ?? [])
        .filter((rule) => rule.enabled)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        .map((rule) => {
          const locale = pickLocale(rule.locales ?? [], language);
          const punishment = resolvePunishment(group, rule);
          return {
            id: rule.id,
            slug: rule.slug,
            title: locale?.title ?? rule.slug,
            body: locale?.body ?? '',
            punishment: group.role === 'offense' ? punishment : null,
          };
        });
      return {
        id: group.id,
        slug: group.slug,
        role: group.role,
        sortOrder: group.sortOrder,
        title: groupLocale?.title ?? group.slug,
        summary: groupLocale?.summary ?? null,
        punishment: group.role === 'offense'
          ? resolvePunishment(group, {punishmentKind: null, warningPoints: null})
          : null,
        rules,
      };
    }).filter((group) => group.rules.length > 0 || group.summary),
  };
}

export type AdminRuleCatalog = {
  scope: RuleScope;
  languages: Array<{code: string; display: string}>;
  policy: PassPolicyShape | null;
  groups: Array<{
    id: number;
    scope: string;
    slug: string;
    sortOrder: number;
    enabled: boolean;
    role: string;
    punishmentKind: string | null;
    warningPoints: number | null;
    locales: Array<{languageCode: string; title: string; summary: string | null}>;
    rules: Array<{
      id: number;
      slug: string;
      sortOrder: number;
      enabled: boolean;
      punishmentKind: string | null;
      warningPoints: number | null;
      locales: Array<{languageCode: string; title: string; body: string | null}>;
    }>;
  }>;
};

export async function listAdminCatalog(scope: RuleScope): Promise<AdminRuleCatalog> {
  const groups = (await loadGroups(scope))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  const policy = scope === 'pass' ? await loadPassPolicy() : null;
  return {
    scope,
    languages: listConfiguredSiteLanguageCodes().map((code) => ({
      code,
      display: SITE_LANGUAGE_CONFIGS[code]?.display ?? code,
    })),
    policy: serializePolicy(policy),
    groups: groups.map((group) => ({
      id: group.id,
      scope: group.scope,
      slug: group.slug,
      sortOrder: group.sortOrder,
      enabled: group.enabled,
      role: group.role,
      punishmentKind: group.punishmentKind,
      warningPoints: group.warningPoints,
      locales: (group.locales ?? []).map((locale) => ({
        languageCode: locale.languageCode,
        title: locale.title,
        summary: locale.summary,
      })),
      rules: (group.rules ?? [])
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
        .map((rule) => ({
          id: rule.id,
          slug: rule.slug,
          sortOrder: rule.sortOrder,
          enabled: rule.enabled,
          punishmentKind: rule.punishmentKind,
          warningPoints: rule.warningPoints,
          locales: (rule.locales ?? []).map((locale) => ({
            languageCode: locale.languageCode,
            title: locale.title,
            body: locale.body,
          })),
        })),
    })),
  };
}

async function uniqueSlug(base: string): Promise<string> {
  let slug = base;
  let n = 2;
  while (await Rule.findOne({where: {slug}, attributes: ['id']})) {
    slug = `${base}-${n}`.slice(0, 64);
    n += 1;
  }
  return slug;
}

export async function createRuleGroup(input: {
  scope: unknown;
  slug?: unknown;
  title: unknown;
  summary?: unknown;
  role?: unknown;
  punishmentKind?: unknown;
  warningPoints?: unknown;
}) {
  if (!isRuleScope(input.scope)) throw new RuleCatalogError(400, 'Scope must be pass or level');
  const title = text(input.title, 255);
  if (!title) throw new RuleCatalogError(400, 'Title is required');
  const role = input.role === 'offense' ? 'offense' : 'prose';
  const punishmentKind = role === 'offense' ? (nullableKind(input.punishmentKind) ?? 'none') : null;
  const warningPoints = punishmentKind === 'warnings' ? (nullablePoints(input.warningPoints) ?? 1) : null;
  const requested = text(input.slug, 64);
  const slug = requested ? (isRuleSlug(requested) ? requested : null) : slugifyRuleName(title);
  if (!slug || !isRuleSlug(slug)) throw new RuleCatalogError(400, 'Slug must use lowercase letters, numbers, and hyphens');
  const existing = await RuleGroup.findOne({where: {scope: input.scope, slug}, attributes: ['id']});
  if (existing) throw new RuleCatalogError(409, 'A group with that slug already exists');
  const max = await RuleGroup.max('sortOrder', {where: {scope: input.scope}});
  const group = await RuleGroup.create({
    scope: input.scope,
    slug,
    sortOrder: (typeof max === 'number' ? max : 0) + 1,
    enabled: true,
    role,
    punishmentKind,
    warningPoints,
  });
  await RuleGroupLocale.create({
    groupId: group.id,
    languageCode: 'en',
    title,
    summary: text(input.summary, 4000) || null,
  });
  await invalidatePublicRules();
  return group;
}

const OTHER_STAYS = 'Other stays available so an unlisted reason can still be chosen';

function assertBuiltinOtherGroup(group: RuleGroup, input: Record<string, unknown>) {
  if (!isBuiltinOtherSlug(group.slug)) return;
  if (input.enabled === false) throw new RuleCatalogError(400, OTHER_STAYS);
  const pass = group.slug === BUILTIN_OTHER_SLUG.pass;
  if ((input.role === 'prose' || input.role === 'offense') && input.role !== (pass ? 'offense' : 'prose')) {
    throw new RuleCatalogError(400, OTHER_STAYS);
  }
  if ('punishmentKind' in input) {
    const kind = nullableKind(input.punishmentKind);
    if (pass ? kind !== 'decline_only' : kind != null) {
      throw new RuleCatalogError(400, 'Other stays a decline with no warning points');
    }
  }
  if ('warningPoints' in input && input.warningPoints != null && input.warningPoints !== '') {
    throw new RuleCatalogError(400, 'Other stays a decline with no warning points');
  }
}

export async function ensureBuiltinOtherRule(scope: BuiltinOtherScope): Promise<number> {
  const slug = BUILTIN_OTHER_SLUG[scope];
  const copy = BUILTIN_OTHER_COPY[scope];
  let changed = false;
  let group = await RuleGroup.findOne({where: {scope, slug}});
  if (!group) {
    const max = await RuleGroup.max('sortOrder', {where: {scope}});
    group = await RuleGroup.create({
      scope,
      slug,
      sortOrder: Math.max(typeof max === 'number' ? max + 1 : 0, 100),
      enabled: true,
      role: copy.role,
      punishmentKind: copy.punishmentKind,
      warningPoints: null,
    });
    await RuleGroupLocale.create({
      groupId: group.id,
      languageCode: 'en',
      title: copy.title,
      summary: copy.summary,
    });
    changed = true;
  } else if (
    !group.enabled
    || group.role !== copy.role
    || group.punishmentKind !== copy.punishmentKind
    || group.warningPoints != null
  ) {
    await group.update({
      enabled: true,
      role: copy.role,
      punishmentKind: copy.punishmentKind,
      warningPoints: null,
    });
    changed = true;
  }

  let rule = await Rule.findOne({where: {slug}});
  if (!rule) {
    rule = await Rule.create({
      groupId: group.id,
      slug,
      sortOrder: 0,
      enabled: true,
      punishmentKind: null,
      warningPoints: null,
    });
    await RuleLocale.create({
      ruleId: rule.id,
      languageCode: 'en',
      title: copy.title,
      body: copy.body,
    });
    changed = true;
  } else if (
    !rule.enabled
    || rule.groupId !== group.id
    || rule.punishmentKind != null
    || rule.warningPoints != null
  ) {
    await rule.update({
      enabled: true,
      groupId: group.id,
      punishmentKind: null,
      warningPoints: null,
    });
    changed = true;
  }

  const groupLocale = await RuleGroupLocale.findOne({where: {groupId: group.id, languageCode: 'en'}});
  if (!groupLocale) {
    await RuleGroupLocale.create({
      groupId: group.id,
      languageCode: 'en',
      title: copy.title,
      summary: copy.summary,
    });
    changed = true;
  }
  const ruleLocale = await RuleLocale.findOne({where: {ruleId: rule.id, languageCode: 'en'}});
  if (!ruleLocale) {
    await RuleLocale.create({
      ruleId: rule.id,
      languageCode: 'en',
      title: copy.title,
      body: copy.body,
    });
    changed = true;
  }
  if (changed) await invalidatePublicRules();
  return rule.id;
}

export async function ensurePassOtherRuleId(ruleIds: number[]): Promise<number[]> {
  const id = await ensureBuiltinOtherRule('pass');
  return ruleIds.includes(id) ? ruleIds : [...ruleIds, id];
}

export async function updateRuleGroup(id: number, input: Record<string, unknown>) {
  const group = await RuleGroup.findByPk(id);
  if (!group) throw new RuleCatalogError(404, 'Group not found');
  assertBuiltinOtherGroup(group, input);
  const patch: Record<string, unknown> = {};
  if (typeof input.enabled === 'boolean') patch.enabled = input.enabled;
  if (input.role === 'prose' || input.role === 'offense') patch.role = input.role;
  if ('punishmentKind' in input) {
    patch.punishmentKind = nullableKind(input.punishmentKind);
  }
  if ('warningPoints' in input) patch.warningPoints = nullablePoints(input.warningPoints);
  if (typeof input.sortOrder === 'number' && Number.isInteger(input.sortOrder)) {
    patch.sortOrder = input.sortOrder;
  }
  await group.update(patch);
  await invalidatePublicRules();
  return group;
}

export async function reorderRuleGroups(scope: RuleScope, ids: number[]) {
  const groups = await RuleGroup.findAll({where: {scope, id: {[Op.in]: ids}}});
  if (groups.length !== ids.length) throw new RuleCatalogError(400, 'Group list does not match this scope');
  await Promise.all(ids.map((id, index) => RuleGroup.update({sortOrder: index}, {where: {id}})));
  await invalidatePublicRules();
}

export async function reorderRules(groupId: number, ids: number[]) {
  const rules = await Rule.findAll({where: {groupId, id: {[Op.in]: ids}}});
  if (rules.length !== ids.length) throw new RuleCatalogError(400, 'Rule list does not match this group');
  await Promise.all(ids.map((id, index) => Rule.update({sortOrder: index}, {where: {id, groupId}})));
  await invalidatePublicRules();
}

export async function upsertGroupLocale(groupId: number, languageCode: string, input: {
  title?: unknown;
  summary?: unknown;
}) {
  const code = languageCode.trim().toLowerCase();
  if (!SITE_LANGUAGE_CONFIGS[code]) throw new RuleCatalogError(400, 'Unknown language');
  const group = await RuleGroup.findByPk(groupId);
  if (!group) throw new RuleCatalogError(404, 'Group not found');
  const title = text(input.title, 255);
  if (!title) throw new RuleCatalogError(400, 'Title is required');
  const summary = text(input.summary, 4000) || null;
  const existing = await RuleGroupLocale.findOne({where: {groupId, languageCode: code}});
  if (existing) await existing.update({title, summary});
  else await RuleGroupLocale.create({groupId, languageCode: code, title, summary});
  await invalidatePublicRules();
}

export async function createCatalogRule(input: {
  groupId: unknown;
  slug?: unknown;
  title: unknown;
  body?: unknown;
  punishmentKind?: unknown;
  warningPoints?: unknown;
}) {
  const groupId = Number(input.groupId);
  const group = await RuleGroup.findByPk(groupId);
  if (!group) throw new RuleCatalogError(404, 'Group not found');
  const title = text(input.title, 255);
  if (!title) throw new RuleCatalogError(400, 'Title is required');
  const requested = text(input.slug, 64);
  const base = requested || slugifyRuleName(title);
  if (!isRuleSlug(base)) throw new RuleCatalogError(400, 'Slug must use lowercase letters, numbers, and hyphens');
  const slug = requested ? base : await uniqueSlug(base);
  if (requested && await Rule.findOne({where: {slug}, attributes: ['id']})) {
    throw new RuleCatalogError(409, 'A rule with that slug already exists');
  }
  const max = await Rule.max('sortOrder', {where: {groupId}});
  const rule = await Rule.create({
    groupId,
    slug,
    sortOrder: (typeof max === 'number' ? max : 0) + 1,
    enabled: true,
    punishmentKind: nullableKind(input.punishmentKind),
    warningPoints: nullablePoints(input.warningPoints),
  });
  await RuleLocale.create({
    ruleId: rule.id,
    languageCode: 'en',
    title,
    body: text(input.body, 20000) || null,
  });
  await invalidatePublicRules();
  return rule;
}

export async function updateCatalogRule(id: number, input: Record<string, unknown>) {
  const rule = await Rule.findByPk(id);
  if (!rule) throw new RuleCatalogError(404, 'Rule not found');
  if (isBuiltinOtherSlug(rule.slug)) {
    if (input.enabled === false) throw new RuleCatalogError(400, OTHER_STAYS);
    if ('punishmentKind' in input) {
      const kind = nullableKind(input.punishmentKind);
      if (kind != null && kind !== 'decline_only') {
        throw new RuleCatalogError(400, 'Other stays a decline with no warning points');
      }
    }
    if ('warningPoints' in input && input.warningPoints != null && input.warningPoints !== '') {
      throw new RuleCatalogError(400, 'Other stays a decline with no warning points');
    }
    if (input.groupId != null) {
      const nextGroup = await RuleGroup.findByPk(Number(input.groupId));
      if (!nextGroup || nextGroup.slug !== rule.slug) {
        throw new RuleCatalogError(400, 'Other stays in its own group');
      }
    }
  }
  const patch: Record<string, unknown> = {};
  if (typeof input.enabled === 'boolean') patch.enabled = input.enabled;
  if ('punishmentKind' in input) patch.punishmentKind = nullableKind(input.punishmentKind);
  if ('warningPoints' in input) patch.warningPoints = nullablePoints(input.warningPoints);
  if (typeof input.sortOrder === 'number' && Number.isInteger(input.sortOrder)) {
    patch.sortOrder = input.sortOrder;
  }
  if (input.groupId != null) {
    const group = await RuleGroup.findByPk(Number(input.groupId));
    if (!group) throw new RuleCatalogError(404, 'Group not found');
    patch.groupId = group.id;
  }
  await rule.update(patch);
  await invalidatePublicRules();
  return rule;
}

export async function upsertRuleLocale(ruleId: number, languageCode: string, input: {
  title?: unknown;
  body?: unknown;
}) {
  const code = languageCode.trim().toLowerCase();
  if (!SITE_LANGUAGE_CONFIGS[code]) throw new RuleCatalogError(400, 'Unknown language');
  const rule = await Rule.findByPk(ruleId);
  if (!rule) throw new RuleCatalogError(404, 'Rule not found');
  const title = text(input.title, 255);
  if (!title) throw new RuleCatalogError(400, 'Title is required');
  const body = text(input.body, 20000) || null;
  const existing = await RuleLocale.findOne({where: {ruleId, languageCode: code}});
  if (existing) await existing.update({title, body});
  else await RuleLocale.create({ruleId, languageCode: code, title, body});
  await invalidatePublicRules();
}

export async function updatePassPolicy(input: Record<string, unknown>) {
  const warningCap = Number(input.warningCap);
  const warningTtlMonths = Number(input.warningTtlMonths);
  const graceHours = Number(input.graceHours);
  const banLadderMonths = parseBanLadder(input.banLadderMonths);
  if (!Number.isInteger(warningCap) || warningCap < 1 || warningCap > 99) {
    throw new RuleCatalogError(400, 'Warning cap must be an integer from 1 to 99');
  }
  if (!Number.isInteger(warningTtlMonths) || warningTtlMonths < 1 || warningTtlMonths > 24) {
    throw new RuleCatalogError(400, 'Warning lifetime must be 1 to 24 months');
  }
  if (!Number.isInteger(graceHours) || graceHours < 0 || graceHours > 168) {
    throw new RuleCatalogError(400, 'Grace period must be 0 to 168 hours');
  }
  if (!banLadderMonths) throw new RuleCatalogError(400, 'Ban ladder must be 1 to 12 steps of months or permanent');
  const existing = await RulePolicy.findOne({where: {scope: 'pass'}});
  if (existing) {
    await existing.update({warningCap, warningTtlMonths, graceHours, banLadderMonths});
  } else {
    await RulePolicy.create({scope: 'pass', warningCap, warningTtlMonths, graceHours, banLadderMonths});
  }
  await invalidatePublicRules();
  return {warningCap, warningTtlMonths, graceHours, banLadderMonths};
}
