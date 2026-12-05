import {isCdnUrl} from '@/misc/utils/Utility.js';
import {
  downloadZipFromUrlToFile,
  type DownloadZipFromUrlOptions,
  type LevelZipFileDownload,
} from '@/misc/utils/data/levelZipFromUrl.js';
import {
  inspectLevelZipFetchUrl,
  levelZipFetchRejectionMessage,
} from '@/misc/utils/data/levelZipFetchPolicy.js';
import {
  downloadSteamWorkshopItemToZipFile,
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

/**
 * Fetch a user-supplied download or Workshop link into `destPath`.
 * The archive is streamed to disk; callers then stream that file to CDN.
 */
export async function loadLevelZipToFile(
  raw: string,
  destPath: string,
  options?: DownloadZipFromUrlOptions,
): Promise<LevelZipFileDownload> {
  const trimmed = raw.trim();
  const workshopId = parseSteamWorkshopPublishedFileId(trimmed);
  if (workshopId) {
    return downloadSteamWorkshopItemToZipFile(workshopId, destPath, options);
  }
  classifyLevelZipUserLink(trimmed);
  return downloadZipFromUrlToFile(trimmed, destPath, options);
}
