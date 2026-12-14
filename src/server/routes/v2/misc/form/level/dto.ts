import { CDN_CONFIG } from '@/externalServices/cdnService/config.js';
import { parseSongVerificationState } from '@/models/verificationStates.js';
import { classifyLevelZipUserLink } from '@/misc/utils/data/levelZipUserLink.js';
import {
  AnnouncementDelayError,
  readAnnouncementRequestFromBody,
} from '@/misc/utils/pass/announcementDelay.js';

import { cleanVideoUrl } from '../shared/videoUrl.js';
import { sanitizeNotes, sanitizeTextInput } from '../shared/sanitize.js';
import { safeParseJSON } from '../shared/json.js';
import { validateCreatorRequest, validateTeamRequest } from '../shared/validators.js';
import type { CreatorRequestLike, TeamRequestLike } from '../shared/validators.js';

/**
 * Shape of the normalised level submission payload that both `/validate` and
 * `/submit` work against. Producing this is pure: no DB, no I/O.
 */
export interface LevelFormSanitised {
  artist: string;
  song: string;
  suffix: string | null;
  diff: string;
  videoLink: string;
  directDL: string;
  wsLink: string;
  notes: string | null;
  songId: number | null;
  artistId: number | null;
  isNewSongRequest: boolean;
  /** Claimed verification for a new song request; null when linking an existing song. */
  songVerificationState: string | null;
  isNewArtistRequest: boolean;
  creatorRequests: CreatorRequestLike[];
  teamRequest: TeamRequestLike | null;
  artistRequests: Array<{
    artistId: number | null;
    artistName: string | null;
    isNewRequest: boolean;
    verificationState: string | null;
  }>;
  evidenceType: 'song' | 'artist';
  /** Staff-assignable tag ids requested for the chart. Empty means none. */
  tagIds: number[];
  /** Submitter confirmed they followed credited artists' genAI rules. */
  genAiAcknowledged: boolean;
  skipAnnouncement: boolean;
  announceAt: Date | null;
}

export interface ParsedLevelForm {
  sanitized: LevelFormSanitised;
  errors: Array<{ field: string; message: string }>;
}

function asBool(v: unknown): boolean {
  return v === true || v === 'true';
}

/**
 * Normalise a requested-tag list. Omitted / null / '' means no request.
 * A present non-array, or any non-positive entry, is an error.
 */
export function parseRequestedTagIds(value: unknown): { ids: number[]; error: string | null } {
  if (value === undefined || value === null || value === '') {
    return { ids: [], error: null };
  }
  const parsed = typeof value === 'string' ? safeParseJSON<unknown>(value) : value;
  if (!Array.isArray(parsed)) {
    return { ids: [], error: 'tagIds must be an array' };
  }
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of parsed) {
    const n = typeof item === 'number' ? item : Number(item);
    if (!Number.isInteger(n) || n <= 0) {
      return { ids: [], error: 'tagIds must be positive integers' };
    }
    if (!seen.has(n)) {
      seen.add(n);
      ids.push(n);
    }
  }
  return { ids, error: null };
}

function parsePositiveIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = parseInt(String(value));
  if (Number.isNaN(n) || n <= 0) return null;
  return n;
}

function userLinkErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'error' in err) {
    const message = (err as { error?: unknown }).error;
    if (typeof message === 'string' && message.trim()) return message;
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Invalid download link';
}

function assertImportableUserLink(field: string, raw: string, errors: Array<{ field: string; message: string }>) {
  if (!raw) return;
  try {
    classifyLevelZipUserLink(raw);
  } catch (err) {
    errors.push({ field, message: userLinkErrorMessage(err) });
  }
}

/**
 * Pure: turns raw req.body into a normalised payload + a list of structural
 * errors. Does not hit the database. Callers are expected to follow up with
 * referenceCheck / duplicateCheck if the errors list is empty.
 */
export function parseAndSanitizeLevelForm(body: Record<string, unknown>): ParsedLevelForm {
  const errors: Array<{ field: string; message: string }> = [];

  const requiredText = (field: string): string => {
    const raw = body[field];
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      errors.push({ field, message: `Missing or invalid required field: ${field}` });
      return '';
    }
    return raw.trim();
  };

  const artist = sanitizeTextInput(requiredText('artist'));
  const song = sanitizeTextInput(requiredText('song'));
  const diff = sanitizeTextInput(requiredText('diff'));
  const videoLinkRaw = requiredText('videoLink');
  const videoLink = videoLinkRaw ? cleanVideoUrl(videoLinkRaw) : '';

  const directDLRaw = typeof body.directDL === 'string' ? body.directDL : '';
  if (directDLRaw && directDLRaw.startsWith(CDN_CONFIG.baseUrl)) {
    errors.push({ field: 'directDL', message: 'Direct download cannot point to local CDN' });
  }
  const directDL = sanitizeTextInput(directDLRaw);
  const wsLink = sanitizeTextInput(typeof body.wsLink === 'string' ? body.wsLink : '');
  const hasZip =
    asBool(body.hasZip) ||
    (typeof body.uploadSessionId === 'string' && body.uploadSessionId.length > 0);
  if (!hasZip && !directDL && !wsLink) {
    errors.push({
      field: 'directDL',
      message: 'Provide a zip file, download link, or workshop link',
    });
  }
  if (!hasZip) {
    assertImportableUserLink('directDL', directDL, errors);
    assertImportableUserLink('wsLink', wsLink, errors);
  }

  const suffixRaw = typeof body.suffix === 'string' ? body.suffix : '';
  const suffix = suffixRaw ? sanitizeTextInput(suffixRaw).trim() || null : null;
  const notes = sanitizeNotes(body.notes);
  const parsedTagIds = parseRequestedTagIds(body.tagIds);
  if (parsedTagIds.error) {
    errors.push({ field: 'tagIds', message: parsedTagIds.error });
  }
  const tagIds = parsedTagIds.ids;

  const isNewSongRequest = asBool(body.isNewSongRequest);
  const isNewArtistRequest = asBool(body.isNewArtistRequest);
  const songId = isNewSongRequest ? null : parsePositiveIntOrNull(body.songId);
  const artistId = isNewArtistRequest ? null : parsePositiveIntOrNull(body.artistId);
  const songVerificationState = isNewSongRequest
    ? parseSongVerificationState(body.songVerificationState) || 'pending'
    : null;

  const creatorRequestsRaw = safeParseJSON<unknown>(body.creatorRequests as string | object | null | undefined);
  const creatorRequests: CreatorRequestLike[] = Array.isArray(creatorRequestsRaw)
    ? creatorRequestsRaw.filter(validateCreatorRequest).map((r) => ({
        creatorName: sanitizeTextInput(r.creatorName),
        role: sanitizeTextInput(r.role),
        creatorId: r.creatorId ?? null,
        isNewRequest: r.isNewRequest ?? false,
      }))
    : [];
  // Charter is the only required credit. VFX, special thanks, and team may be omitted.
  if (!creatorRequests.some((request) => request.role.toLowerCase() === 'charter')) {
    errors.push({ field: 'charter', message: 'At least one charter is required' });
  }

  const teamRequestRaw = safeParseJSON<unknown>(body.teamRequest as string | object | null | undefined);
  const teamRequest: TeamRequestLike | null =
    teamRequestRaw && validateTeamRequest(teamRequestRaw)
      ? {
          teamName: sanitizeTextInput(teamRequestRaw.teamName),
          teamId: teamRequestRaw.teamId ?? null,
          isNewRequest: teamRequestRaw.isNewRequest ?? false,
        }
      : null;

  const artistRequestsRaw = safeParseJSON<unknown>(body.artistRequests as string | object | null | undefined);
  const artistRequests: LevelFormSanitised['artistRequests'] = Array.isArray(artistRequestsRaw)
    ? artistRequestsRaw.map((r) => {
        const row = (r ?? {}) as Record<string, unknown>;
        return {
          artistId: parsePositiveIntOrNull(row.artistId),
          artistName:
            typeof row.artistName === 'string' && row.artistName.trim().length > 0
              ? sanitizeTextInput(row.artistName)
              : null,
          isNewRequest: asBool(row.isNewRequest),
          verificationState:
            typeof row.verificationState === 'string' && row.verificationState.trim().length > 0
              ? row.verificationState
              : null,
        };
      })
    : [];

  const evidenceTypeRaw = typeof body.evidenceType === 'string' ? body.evidenceType : 'song';
  const evidenceType: 'song' | 'artist' = evidenceTypeRaw === 'artist' ? 'artist' : 'song';
  const genAiAcknowledged = asBool(body.genAiAcknowledged);

  let skipAnnouncement = false;
  let announceAt: Date | null = null;
  try {
    const request = readAnnouncementRequestFromBody(body);
    skipAnnouncement = request.skipAnnouncement;
    announceAt = request.announceAt;
  } catch (err) {
    const message = err instanceof AnnouncementDelayError ? err.message : 'Invalid announcement time';
    errors.push({ field: 'announceAt', message });
  }

  const sanitized: LevelFormSanitised = {
    artist,
    song,
    suffix,
    diff,
    videoLink,
    directDL,
    wsLink,
    notes,
    songId,
    artistId,
    isNewSongRequest,
    songVerificationState,
    isNewArtistRequest,
    creatorRequests,
    teamRequest,
    artistRequests,
    evidenceType,
    tagIds,
    genAiAcknowledged,
    skipAnnouncement,
    announceAt,
  };

  return { sanitized, errors };
}
