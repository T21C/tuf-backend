import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  CLIENT_PREFERENCE_KEYS,
  ClientPreferenceError,
  mergeClientPreferences,
  normalizeStoredClientPreferences,
  sanitizeClientPreferencePatch,
} from './clientPreferencePayload.js';

test('sanitize rejects non-objects', () => {
  assert.throws(() => sanitizeClientPreferencePatch(null), ClientPreferenceError);
  assert.throws(() => sanitizeClientPreferencePatch([]), ClientPreferenceError);
  assert.throws(() => sanitizeClientPreferencePatch('x'), ClientPreferenceError);
});

test('sanitize rejects unknown keys', () => {
  assert.throws(
    () => sanitizeClientPreferencePatch({nope: true}),
    (err: unknown) => err instanceof ClientPreferenceError && /Unknown preference key/.test(err.message),
  );
});

test('sanitize accepts empty object', () => {
  assert.deepEqual(sanitizeClientPreferencePatch({}), {});
});

test('sticky true keys ignore false and keep true', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED]: false,
    [CLIENT_PREFERENCE_KEYS.INBOX_PUSH_NUDGE_DISMISSED]: true,
  });
  assert.deepEqual(patch, {
    [CLIENT_PREFERENCE_KEYS.INBOX_PUSH_NUDGE_DISMISSED]: true,
  });
});

test('merge keeps sticky true even if patch omits it', () => {
  const merged = mergeClientPreferences(
    {[CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED]: true},
    {[CLIENT_PREFERENCE_KEYS.SUBMISSION_MINIMAL_MOTION]: true},
  );
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED], true);
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.SUBMISSION_MINIMAL_MOTION], true);
});

test('mods start guide cta sticky key is accepted', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.MODS_START_GUIDE_CTA_DISMISSED]: true,
  });
  assert.equal(patch[CLIENT_PREFERENCE_KEYS.MODS_START_GUIDE_CTA_DISMISSED], true);
  const ignored = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.MODS_START_GUIDE_CTA_DISMISSED]: false,
  });
  assert.deepEqual(ignored, {});
});

test('tufhelperlite.neverShow is writable both ways', () => {
  const on = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW]: true,
  });
  const off = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW]: false,
  });
  assert.equal(on[CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW], true);
  assert.equal(off[CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW], false);
  const merged = mergeClientPreferences(on, off);
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.TUFHELPERLITE_NEVER_SHOW], false);
});

test('appLanguage normalizes us to en and rejects unknown codes', () => {
  const patch = sanitizeClientPreferencePatch({appLanguage: 'US'});
  assert.equal(patch.appLanguage, 'en');
  assert.throws(
    () => sanitizeClientPreferencePatch({appLanguage: 'zz'}),
    ClientPreferenceError,
  );
});

test('appLanguage null clears the stored override', () => {
  const patch = sanitizeClientPreferencePatch({appLanguage: null});
  assert.equal(patch.appLanguage, null);
  const merged = mergeClientPreferences({appLanguage: 'kr'}, patch);
  assert.equal(merged.appLanguage, undefined);
  const stored = normalizeStoredClientPreferences({appLanguage: null});
  assert.deepEqual(stored, {});
});

test('appFont accepts preset ids and rejects unknown ones', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.APP_FONT]: 'inter',
  });
  assert.equal(patch[CLIENT_PREFERENCE_KEYS.APP_FONT], 'inter');
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.APP_FONT]: 'comicSans',
    }),
    ClientPreferenceError,
  );
});

test('normalizeStored drops unknown appFont ids', () => {
  const cleaned = normalizeStoredClientPreferences({
    [CLIENT_PREFERENCE_KEYS.APP_FONT]: 'comicSans',
    [CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]: 'kr',
  });
  assert.deepEqual(cleaned, {[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]: 'kr'});
});

test('confirmShortcut only allows ctrlEnter or ctrlS', () => {
  assert.equal(
    sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT]: 'ctrlS',
    })[CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT],
    'ctrlS',
  );
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.INPUT_CONFIRM_SHORTCUT]: 'altEnter',
    }),
    ClientPreferenceError,
  );
});

test('dropdownClickMode only allows cycle or pin', () => {
  assert.equal(
    sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE]: 'pin',
    })[CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE],
    'pin',
  );
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.NAV_DROPDOWN_CLICK_MODE]: 'hover',
    }),
    ClientPreferenceError,
  );
});

test('hidden tag ids are unique finite numbers', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS]: [1, '2', 1, 3],
  });
  assert.deepEqual(patch[CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS], [1, 2, 3]);
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.DISPLAY_HIDDEN_LEVEL_CARD_TAG_IDS]: '1,2',
    }),
    ClientPreferenceError,
  );
});

test('performance.disableOptionalAnimations is a writable boolean', () => {
  const on = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS]: true,
  });
  assert.equal(on[CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS], true);
  const merged = mergeClientPreferences(on, {
    [CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS]: false,
  });
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS], false);
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.PERFORMANCE_DISABLE_OPTIONAL_ANIMATIONS]: 'true',
    }),
    ClientPreferenceError,
  );
});

test('pass rules checkbox can be toggled both ways', () => {
  const on = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED]: true,
  });
  const off = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED]: false,
  });
  assert.equal(on[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED], true);
  assert.equal(off[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED], false);
  const merged = mergeClientPreferences(on, off);
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_CHECKED], false);
});

test('pass rules era can be set and cleared', () => {
  const set = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA]: 'pass-1',
  });
  assert.equal(set[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA], 'pass-1');
  const cleared = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA]: null,
  });
  assert.equal(cleared[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA], null);
  const merged = mergeClientPreferences(set, cleared);
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA], undefined);
  const stored = normalizeStoredClientPreferences({
    [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA]: 'pass-1',
  });
  assert.equal(stored[CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA], 'pass-1');
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.SUBMISSIONS_PASS_RULES_ERA]: 'Pass 1',
    }),
    ClientPreferenceError,
  );
});

test('pass warnings banner dismissed incident id is a non-negative integer', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID]: 12,
  });
  assert.equal(patch[CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID], 12);
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.PASS_WARNINGS_BANNER_DISMISSED_INCIDENT_ID]: -1,
    }),
    ClientPreferenceError,
  );
});

test('ban banner dismissed key is a ban fingerprint', () => {
  const patch = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY]: 'permanent',
  });
  assert.equal(patch[CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY], 'permanent');
  const until = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY]: 'until:2026-01-01T00:00:00.000Z',
  });
  assert.equal(until[CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY], 'until:2026-01-01T00:00:00.000Z');
  const sanction = sanitizeClientPreferencePatch({
    [CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY]: 'sanction:12',
  });
  assert.equal(sanction[CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY], 'sanction:12');
  assert.throws(
    () => sanitizeClientPreferencePatch({
      [CLIENT_PREFERENCE_KEYS.BAN_BANNER_DISMISSED_KEY]: true,
    }),
    ClientPreferenceError,
  );
});

test('writable bools replace', () => {
  const merged = mergeClientPreferences(
    {[CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS]: true},
    {[CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS]: false},
  );
  assert.equal(merged[CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS], false);
});

test('normalizeStored drops junk keys', () => {
  const cleaned = normalizeStoredClientPreferences({
    nope: true,
    [CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]: 'kr',
    [CLIENT_PREFERENCE_KEYS.HOME_RESOURCES_CTA_DISMISSED]: false,
  });
  assert.deepEqual(cleaned, {[CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]: 'kr'});
});

test('normalizeStored keeps valid keys when another value is invalid', () => {
  const cleaned = normalizeStoredClientPreferences({
    [CLIENT_PREFERENCE_KEYS.APP_LANGUAGE]: 'zz',
    [CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS]: true,
  });
  assert.deepEqual(cleaned, {
    [CLIENT_PREFERENCE_KEYS.SUBMISSION_DISABLE_MASCOTS]: true,
  });
});
