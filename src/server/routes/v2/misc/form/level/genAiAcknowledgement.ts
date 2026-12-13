import {isRestrictingArtistGenAiStance} from '@/models/verificationStates.js';

export type GenAiArtistRequestRef = {
  artistId: number | null;
  isNewRequest: boolean;
};

function uniquePositiveIds(values: Array<number | null | undefined>): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * Existing songs use credited artist ids. New songs use linked artist requests
 * that are not new-artist requests.
 */
export function artistIdsForGenAiCheck(input: {
  isNewSongRequest: boolean;
  songId: number | null;
  songCreditArtistIds: number[];
  artistRequests: GenAiArtistRequestRef[];
}): number[] {
  if (!input.isNewSongRequest && input.songId != null) {
    return uniquePositiveIds(input.songCreditArtistIds);
  }
  return uniquePositiveIds(
    input.artistRequests.filter((row) => !row.isNewRequest).map((row) => row.artistId),
  );
}

export function genAiAcknowledgementMissing(
  stances: Array<string | null | undefined>,
  acknowledged: boolean,
): boolean {
  if (!stances.some((stance) => isRestrictingArtistGenAiStance(stance))) return false;
  return !acknowledged;
}
