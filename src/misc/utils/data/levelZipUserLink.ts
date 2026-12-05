import {isCdnUrl} from '@/misc/utils/Utility.js';
import {
  downloadZipFromUrl,
  type DownloadZipFromUrlOptions,
} from '@/misc/utils/data/levelZipFromUrl.js';
import {
  inspectLevelZipFetchUrl,
  levelZipFetchRejectionMessage,
} from '@/misc/utils/data/levelZipFetchPolicy.js';
import {
  downloadSteamWorkshopItemToZipBuffer,
  parseSteamWorkshopPublishedFileId,
} from '@/misc/utils/data/steamWorkshopLevelZip.js';

export type LevelZipUserLinkKind = 'url' | 'workshop';

/**
 * Level and submission "upload from URL" both enter here.
 * A Workshop link is a numeric id on a fixed Steam host. Anything else is admitted
 * with the same host check the downloader applies to every later hop, then the
 * bytes go to the caller’s existing finalize route.
 */
export function classifyLevelZipUserLink(raw: string): LevelZipUserLinkKind {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw {error: 'Missing url', code: 400};
  }
  if (parseSteamWorkshopPublishedFileId(trimmed)) {
    return 'workshop';
  }
  const verdict = inspectLevelZipFetchUrl(trimmed, {isCdnUrl});
  if (!verdict.ok) {
    throw {error: levelZipFetchRejectionMessage(verdict.reason), code: 400};
  }
  return 'url';
}

export async function loadLevelZipBufferFromUserLink(
  raw: string,
  options?: DownloadZipFromUrlOptions,
): Promise<Buffer> {
  const trimmed = raw.trim();
  const workshopId = parseSteamWorkshopPublishedFileId(trimmed);
  if (workshopId) {
    return downloadSteamWorkshopItemToZipBuffer(workshopId, options);
  }
  classifyLevelZipUserLink(trimmed);
  return downloadZipFromUrl(trimmed, options);
}
