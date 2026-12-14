/**
 * Canonical song/artist verification enums. Models, request tables, and
 * sequelize-free parsers (e.g. form DTO) must import from here so lists cannot drift.
 * TUF Verified is a separate boolean column (`tufVerified`) on songs and artists,
 * not a verificationState value.
 */

export const SONG_VERIFICATION_STATES = [
  'declined',
  'pending',
  'conditional',
  'ysmod_only',
  'allowed',
] as const;

export type SongVerificationState = (typeof SONG_VERIFICATION_STATES)[number];

const SONG_VERIFICATION_STATE_SET: ReadonlySet<string> = new Set(SONG_VERIFICATION_STATES);

export function isSongVerificationState(value: unknown): value is SongVerificationState {
  return typeof value === 'string' && SONG_VERIFICATION_STATE_SET.has(value);
}

export function parseSongVerificationState(value: unknown): SongVerificationState | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isSongVerificationState(trimmed) ? trimmed : null;
}

/** ENUM order must match the artists.verificationState MySQL column. */
export const ARTIST_VERIFICATION_STATES = [
  'unverified',
  'pending',
  'declined',
  'mostly_declined',
  'mostly_allowed',
  'allowed',
  'ysmod_only',
] as const;

export type ArtistVerificationState = (typeof ARTIST_VERIFICATION_STATES)[number];

const ARTIST_VERIFICATION_STATE_SET: ReadonlySet<string> = new Set(ARTIST_VERIFICATION_STATES);

export function isArtistVerificationState(value: unknown): value is ArtistVerificationState {
  return typeof value === 'string' && ARTIST_VERIFICATION_STATE_SET.has(value);
}

export function parseArtistVerificationState(value: unknown): ArtistVerificationState | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isArtistVerificationState(trimmed) ? trimmed : null;
}

/** Query/body parser for boolean flags sent as bool, 0/1, or "true"/"false". */
export function parseBooleanFlag(value: unknown): boolean | null {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === '1') return true;
  if (trimmed === 'false' || trimmed === '0') return false;
  return null;
}

/** Query/body parser for the independent TUF Verified flag. */
export function parseTufVerifiedFlag(value: unknown): boolean | null {
  return parseBooleanFlag(value);
}

/** ENUM order must match the artists.genAiStance MySQL column. */
export const ARTIST_GEN_AI_STANCES = ['none', 'conditional', 'declined', 'allowed'] as const;

export type ArtistGenAiStance = (typeof ARTIST_GEN_AI_STANCES)[number];

const ARTIST_GEN_AI_STANCE_SET: ReadonlySet<string> = new Set(ARTIST_GEN_AI_STANCES);

export function isArtistGenAiStance(value: unknown): value is ArtistGenAiStance {
  return typeof value === 'string' && ARTIST_GEN_AI_STANCE_SET.has(value);
}

export function parseArtistGenAiStance(value: unknown): ArtistGenAiStance | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isArtistGenAiStance(trimmed) ? trimmed : null;
}

/** Conditional and declined stances require a creator confirmation on level submit. */
export function isRestrictingArtistGenAiStance(value: unknown): boolean {
  return value === 'conditional' || value === 'declined';
}

/** Stances that render a chip next to the artist name. `none` stays invisible. */
export function isDisplayedArtistGenAiStance(value: unknown): boolean {
  return value === 'allowed' || value === 'conditional' || value === 'declined';
}

export const ARTIST_GEN_AI_CONDITIONS_MAX_CHARS = 2000;

/** Trimmed text, empty as null. Over-length strings return null so the caller can 400. */
export function parseArtistGenAiConditions(value: unknown): {ok: true; value: string | null} | {ok: false} {
  if (value === null) return {ok: true, value: null};
  if (typeof value !== 'string') return {ok: false};
  const trimmed = value.trim();
  if (!trimmed) return {ok: true, value: null};
  if (trimmed.length > ARTIST_GEN_AI_CONDITIONS_MAX_CHARS) return {ok: false};
  return {ok: true, value: trimmed};
}
