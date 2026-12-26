import {
  isConfiguredSiteLanguage,
  normalizeSiteLanguage,
} from '@/config/siteLanguages.js';

export const CLIENT_PREFERENCE_KEYS = {
  HOME_RESOURCES_CTA_DISMISSED: 'home.resourcesCta.dismissed',
  MODS_START_GUIDE_CTA_DISMISSED: 'mods.startGuideCta.dismissed',
  TUFHELPERLITE_NEVER_SHOW: 'tufhelperlite.neverShow',
  INBOX_PUSH_NUDGE_DISMISSED: 'inbox.pushNudge.dismissed',
  SUBMISSIONS_CDN_TOS_AGREED: 'submissions.cdnTos.agreed',
  SUBMISSIONS_PASS_RULES_READ: 'submissions.passRules.read',
  SUBMISSIONS_PASS_RULES_ERA: 'submissions.passRules.era',
  SUBMISSIONS_PASS_RULES_CHECKED: 'submissions.passRules.checked',
  APP_LANGUAGE: 'appLanguage',
  APP_FONT: 'appFont',
  NAV_DROPDOWN_CLICK_MODE: 'navigation.dropdownClickMode',
  INPUT_CONFIRM_SHORTCUT: 'input.confirmShortcut',
  SUBMISSION_MINIMAL_MOTION: 'submission.minimalMotion',
  SUBMISSION_DISABLE_MASCOTS: 'submission.disableMascots',
  PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS: 'performance.disableOptionalAnimations',
  DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS: 'display.hiddenLevelCardTagIds',
  PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID: 'account.passWarningsBanner.dismissedIncidentId',
  BAN_BANNER_DISMISSED_KEY: 'account.banBanner.dismissedKey',
} as const;

export type ClientPreferenceKey =
  (typeof CLIENT_PREFERENCE_KEYS)[keyof typeof CLIENT_PREFERENCE_KEYS];

/** Keep ids in sync with client/src/utils/fontPresets.js */
export const APP_FONT_PRESET_IDS = [
  'roboto',
  'inter',
  'nunito',
  'atkinson',
  'plex',
  'sourceSerif',
  'system',
] as const;

export type AppFontPresetId = (typeof APP_FONT_PRESET_IDS)[number];

const APP_FONT_PRESET_ID_SET = new Set<string>(APP_FONT_PRESET_IDS);

export type ClientPreferencesPayload = {
  [CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED]?: true;
  [CLIENT_PREFERENCE_KEYS.MODS_START_GUIDE_CTA_DISMISSED]?: true;
  [CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW]?: boolean;
  [CLIENT_PREFERENCE_KEYS.INBOX_PUSH_NUDGE_DISMISSED]?: true;
  [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_CDN_TOS_AGREED]?: true;
  [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_READ]?: true;
  [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA]?: string | null;
  [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED]?: boolean;
  [CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]?: string | null;
  [CLIENT_PREFERENCE_KEYS.APP_FONT]?: AppFontPresetId;
  [CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE]?: 'cycle' | 'pin';
  [CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT]?: 'ctrlEnter' | 'ctrlS';
  [CLIENT_PREFERENCE_KEYS.SUBMISSION_MINIMAL_MOTION]?: boolean;
  [CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS]?: boolean;
  [CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS]?: boolean;
  [CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS]?: number[];
  [CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID]?: number;
  [CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY]?: string;
};

export const ALLOWED_CLIENT_PREFERENCE_KEYS = new Set<string>(
  Object.values(CLIENT_PREFERENCE_KEYS),
);

/** Dismiss-forever flags the client cannot turn back off. */
export const STICKY_TRUE_KEYS = new Set<string>([
  CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED,
  CLIENT_PREFERENCE_KEYS.MODS_START_GUIDE_CTA_DISMISSED,
  CLIENT_PREFERENCE_KEYS.INBOX_PUSH_NUDGE_DISMISSED,
  CLIENT_PREFERENCE_KEYS.SUBMISSIONS_CDN_TOS_AGREED,
  CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_READ,
]);

export const NAV_DROPDOWN_CLICK_MODES = ['cycle', 'pin'] as const;

export const CONFIRM_SHORTCUTS = ['ctrlEnter', 'ctrlS'] as const;

export type ConfirmShortcut = (typeof CONFIRM_SHORTCUTS)[number];

/** Slug stored for the pass-rules era a player has acknowledged. The current era is chosen on the client until admins assign it. */
const PASS_RULES_ERA_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const BAN_BANNER_KEY = /^(sanction:\d+|until:[0-9T:.Z-]+|permanent)$/;

function isPassRulesEraSlug(value: unknown): value is string {
  return typeof value === 'string' && PASS_RULES_ERA_SLUG.test(value);
}

function isBanBannerKey(value: unknown): value is string {
  return typeof value === 'string' && BAN_BANNER_KEY.test(value);
}

export class ClientPreferenceError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ClientPreferenceError';
    this.status = status;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNavDropdownClickMode(value: unknown): value is 'cycle' | 'pin' {
  return value === 'cycle' || value === 'pin';
}

function isConfirmShortcut(value: unknown): value is ConfirmShortcut {
  return typeof value === 'string' && (CONFIRM_SHORTCUTS as readonly string[]).includes(value);
}

function isAppFontPresetId(value: unknown): value is AppFontPresetId {
  return typeof value === 'string' && APP_FONT_PRESET_ID_SET.has(value);
}

function sanitizeHiddenTagIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    const id = typeof item === 'number' ? item : Number(item);
    if (!Number.isFinite(id)) return null;
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * Validate a PATCH body. Unknown keys fail. Sticky-true keys with a non-true
 * value are ignored (no-op) rather than rejected. Returns the subset to merge.
 */
export function sanitizeClientPreferencePatch(
  body: unknown,
): ClientPreferencesPayload {
  if (!isPlainObject(body)) {
    throw new ClientPreferenceError('Body must be a JSON object');
  }

  const patch: ClientPreferencesPayload = {};

  for (const [key, raw] of Object.entries(body)) {
    if (!ALLOWED_CLIENT_PREFERENCE_KEYS.has(key)) {
      throw new ClientPreferenceError(`Unknown preference key: ${key}`);
    }

    if (STICKY_TRUE_KEYS.has(key)) {
      if (raw === true) {
        (patch as Record<string, unknown>)[key] = true;
      }
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW) {
      if (typeof raw !== 'boolean') {
        throw new ClientPreferenceError(`${key} must be a boolean`);
      }
      patch[CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW] = raw;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA) {
      if (raw === null) {
        patch[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA] = null;
        continue;
      }
      if (!isPassRulesEraSlug(raw)) {
        throw new ClientPreferenceError(`${key} must be an era slug or null`);
      }
      patch[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA] = raw;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.APP_LANGUAGE) {
      if (raw === null) {
        patch[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE] = null;
        continue;
      }
      const code = normalizeSiteLanguage(raw);
      if (!isConfiguredSiteLanguage(code)) {
        throw new ClientPreferenceError('appLanguage is not a configured site language');
      }
      patch[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE] = code;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.APP_FONT) {
      if (!isAppFontPresetId(raw)) {
        throw new ClientPreferenceError('appFont is not a configured font preset');
      }
      patch[CLIENT_PREFERENCE_KEYS.APP_FONT] = raw;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE) {
      if (!isNavDropdownClickMode(raw)) {
        throw new ClientPreferenceError('navigation.dropdownClickMode must be cycle or pin');
      }
      patch[CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE] = raw;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT) {
      if (!isConfirmShortcut(raw)) {
        throw new ClientPreferenceError('input.confirmShortcut must be ctrlEnter or ctrlS');
      }
      patch[CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT] = raw;
      continue;
    }

    if (
      key === CLIENT_PREFERENCE_KEYS.SUBMISSION_MINIMAL_MOTION
      || key === CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS
      || key === CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS
      || key === CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED
    ) {
      if (typeof raw !== 'boolean') {
        throw new ClientPreferenceError(`${key} must be a boolean`);
      }
      (patch as Record<string, unknown>)[key] = raw;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS) {
      const ids = sanitizeHiddenTagIds(raw);
      if (!ids) {
        throw new ClientPreferenceError('display.hiddenLevelCardTagIds must be an array of numbers');
      }
      patch[CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS] = ids;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID) {
      const id = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isInteger(id) || id < 0) {
        throw new ClientPreferenceError(`${key} must be a non-negative integer`);
      }
      patch[CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID] = id;
      continue;
    }

    if (key === CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY) {
      if (!isBanBannerKey(raw)) {
        throw new ClientPreferenceError(`${key} must be a ban key`);
      }
      patch[CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY] = raw;
      continue;
    }
  }

  return patch;
}

/** Drop unknown / invalid keys from a stored blob. Sticky keys only survive as true. */
export function normalizeStoredClientPreferences(
  raw: unknown,
): ClientPreferencesPayload {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!isPlainObject(raw)) return {};
  const cleaned: ClientPreferencesPayload = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_CLIENT_PREFERENCE_KEYS.has(key)) continue;
    try {
      const piece = sanitizeClientPreferencePatch({[key]: value});
      if (
        (key === CLIENT_PREFERENCE_KEYS.APP_LANGUAGE && piece[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE] == null)
        || (key === CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA && piece[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA] == null)
      ) {
        continue;
      }
      Object.assign(cleaned, piece);
    } catch {
      /* skip invalid value for this key */
    }
  }
  return cleaned;
}

export function mergeClientPreferences(
  existing: ClientPreferencesPayload,
  patch: ClientPreferencesPayload,
): ClientPreferencesPayload {
  const next: ClientPreferencesPayload = {...existing};

  for (const [key, value] of Object.entries(patch) as [ClientPreferenceKey, unknown][]) {
    if (STICKY_TRUE_KEYS.has(key)) {
      if (value === true) {
        (next as Record<string, unknown>)[key] = true;
      }
      continue;
    }
    if (key === CLIENT_PREFERENCE_KEYS.APP_LANGUAGE && value == null) {
      delete next[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE];
      continue;
    }
    if (key === CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA && value == null) {
      delete next[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA];
      continue;
    }
    (next as Record<string, unknown>)[key] = value;
  }

  for (const key of STICKY_TRUE_KEYS) {
    if ((existing as Record<string, unknown>)[key] === true) {
      (next as Record<string, unknown>)[key] = true;
    }
  }

  return next;
}
