import { sanitizeFeelingExplanation, sanitizePassDetails, sanitizeTextInput, validateDateInput, validateFloatInput } from '../shared/sanitize.js';
import { cleanVideoUrl } from '../shared/videoUrl.js';
import { formError } from '../shared/errors.js';
import {
  AnnouncementDelayError,
  readAnnouncementRequestFromBody,
} from '@/misc/utils/pass/announcementDelay.js';
import { sanitizeJudgements } from '@/misc/utils/pass/SanitizeJudgements.js';
import {
  deriveKeyFlags,
  normalizeKeyCount,
  parseStrictInt,
  MYSQL_INT_MAX,
  MAX_PASS_KEY_COUNT,
} from '@/misc/utils/pass/keyCount.js';
import { resolveSubmitAdofaiVersion } from '@/misc/utils/pass/passEraApply.js';
import type { AdofaiVersion } from '@/misc/utils/pass/adofaiVersion.js';

export interface PassFormSanitised {
  levelId: number;
  speed: number;
  videoLink: string;
  passer: string;
  passerId: number | null;
  passerRequest: boolean;
  feelingDifficulty: string;
  expectedDifficulty: string | null;
  details: string | null;
  feelingExplanation: string | null;
  keyCount: number | null;
  title: string;
  rawTime: Date;
  is12K: boolean;
  isNoHoldTap: boolean;
  is16K: boolean;
  isAdofaiV2: boolean;
  adofaiVersion: AdofaiVersion;
  isXPerfectMode: boolean;
  isXPerfectCombined: boolean;
  judgements: ReturnType<typeof sanitizeJudgements>;
  skipAnnouncement: boolean;
  announceAt: Date | null;
  hasAnnouncementRequest: boolean;
}

function asBool(v: unknown): boolean {
  return v === true || v === 'true';
}

function optionalSanitizedText(body: Record<string, unknown>, field: string): string | null {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (typeof raw !== 'string') {
    throw formError.bad(`Invalid field: ${field}`, { field });
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? sanitizeTextInput(trimmed) : null;
}

function requirePositiveInt(raw: unknown, field: string, max = MYSQL_INT_MAX): number {
  const parsed = parseStrictInt(raw, { min: 1, max });
  if (parsed === null) {
    throw formError.bad(`Invalid ${field} — must be an integer between 1 and ${max}`, { field });
  }
  return parsed;
}

/**
 * Parse + validate a pass submission payload. Throws {@link FormError} on
 * structural problems. Leaves semantic checks (duplicate detection, score
 * validity) for the submission service.
 */
export function parseAndSanitizePassForm(body: Record<string, unknown>): PassFormSanitised {
  const requiredText = (field: string): string => {
    const raw = body[field];
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw formError.bad(`Missing or invalid required field: ${field}`, { field });
    }
    return raw.trim();
  };

  const videoLink = cleanVideoUrl(requiredText('videoLink'));
  const passer = sanitizeTextInput(requiredText('passer'));
  const feelingDifficulty = sanitizeTextInput(requiredText('feelingDifficulty'));
  const title = sanitizeTextInput(typeof body.title === 'string' ? body.title : '');

  const levelId = requirePositiveInt(body.levelId, 'levelId');

  let speed = 1;
  if (body.speed != null && body.speed !== '') {
    const speedNum =
      typeof body.speed === 'number' ? body.speed : Number(String(body.speed).trim());
    if (!Number.isFinite(speedNum) || speedNum < 1 || speedNum > 100) {
      throw formError.bad('Invalid speed — must be a number between 1 and 100', { field: 'speed' });
    }
    speed = validateFloatInput(speedNum, 1, 100);
  }

  const rawTime = validateDateInput(body.rawTime) ?? new Date();

  const keyCount = normalizeKeyCount(body.keyCount);
  if (body.keyCount !== undefined && body.keyCount !== null && body.keyCount !== '' && keyCount === null) {
    throw formError.bad(
      `Invalid keyCount — must be an integer between 1 and ${MAX_PASS_KEY_COUNT}`,
      { field: 'keyCount' },
    );
  }
  const { is12K, is16K } = deriveKeyFlags(keyCount);

  const isNoHoldTap = asBool(body.isNoHoldTap);
  const adofaiVersion = resolveSubmitAdofaiVersion(body);
  const isAdofaiV2 = adofaiVersion === 1;
  const isXPerfectMode = asBool(body.isXPerfectMode);
  const isXPerfectCombined = asBool(body.isXPerfectCombined);
  const passerRequest = asBool(body.passerRequest);
  const expectedDifficulty = optionalSanitizedText(body, 'expectedDifficulty');
  const details = sanitizePassDetails(body.details);
  const feelingExplanation = sanitizeFeelingExplanation(body.feelingExplanation);

  let passerId: number | null = null;
  if (body.passerId !== undefined && body.passerId !== null && body.passerId !== '') {
    passerId = requirePositiveInt(body.passerId, 'passerId');
  }

  const judgements = sanitizeJudgements(body);

  let skipAnnouncement = false;
  let announceAt: Date | null = null;
  let hasAnnouncementRequest = false;
  try {
    const request = readAnnouncementRequestFromBody(body);
    skipAnnouncement = request.skipAnnouncement;
    announceAt = request.announceAt;
    hasAnnouncementRequest = request.hasAnnouncementRequest;
  } catch (err) {
    const message = err instanceof AnnouncementDelayError ? err.message : 'Invalid announcement time';
    throw formError.bad(message, { field: 'announceAt' });
  }

  return {
    levelId,
    speed,
    videoLink,
    passer,
    passerId,
    passerRequest,
    feelingDifficulty,
    expectedDifficulty,
    details,
    feelingExplanation,
    keyCount,
    title,
    rawTime,
    is12K,
    isNoHoldTap,
    is16K,
    isAdofaiV2,
    adofaiVersion,
    isXPerfectMode,
    isXPerfectCombined,
    judgements,
    skipAnnouncement,
    announceAt,
    hasAnnouncementRequest,
  };
}
