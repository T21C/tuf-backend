import { randomUUID } from 'crypto';
import {
  asZipUrlDownloadFailure,
  type ZipUrlDownloadProgress,
} from '@/misc/utils/data/levelZipFromUrl.js';
import {
  classifyLevelZipUserLink,
  loadLevelZipToFile,
} from '@/misc/utils/data/levelZipUserLink.js';
import { CDN_CONFIG } from '@/externalServices/cdnService/config.js';
import cdnService, { CdnError } from '@/server/services/core/CdnService.js';
import { isUuidJobId, jobProgressService } from '@/server/services/core/JobProgressService.js';
import { cleanUpCdnFile } from '@/server/routes/v2/misc/form/shared/cdnCleanup.js';
import { withWorkspace } from '@/server/services/core/WorkspaceService.js';
import { LEVEL_SUBMISSION_ZIP_MAX_BYTES } from '@/server/services/upload/kinds/levelZipLimits.js';
import {
  LevelZipSessionError,
  type IngestedLevelZip,
  type IngestedLevelZipChart,
} from '@/server/domain/levels/levelZipSessionIngest.js';

function sessionError(
  status: number,
  message: string,
  field: string,
  details?: Record<string, unknown>,
) {
  return new LevelZipSessionError(status, message, field, details);
}

async function markJobFailed(uploadJobId: string | null, message: string) {
  if (!uploadJobId) return;
  await jobProgressService
    .patchTrusted(uploadJobId, { phase: 'failed', error: message, percent: null })
    .catch(() => undefined);
}

function mapLevelFile(file: IngestedLevelZipChart): IngestedLevelZipChart {
  return {
    name: file.name,
    relativePath: file.relativePath,
    fullPath: file.fullPath || file.relativePath,
    storagePath: file.storagePath,
    size: file.size,
    hasYouTubeStream: file.hasYouTubeStream,
    songFilename: file.songFilename,
    artist: file.artist,
    song: file.song,
    author: file.author,
    difficulty: file.difficulty,
    bpm: file.bpm,
  };
}

/**
 * Fetch a user-supplied download or Workshop link with the same admission rules
 * as admin upload-from-url, then ingest the bytes as a CDN LEVELZIP.
 */
export async function ingestLevelZipFromUserLink(input: {
  url: string;
  userId: string;
  uploadJobId: string | null;
  encodedZipFileName: string;
  field: string;
  signal?: AbortSignal;
}): Promise<IngestedLevelZip> {
  const uploadJobId = input.uploadJobId && isUuidJobId(input.uploadJobId) ? input.uploadJobId : null;
  const field = input.field || 'directDL';
  let uploadedFileId: string | null = null;

  try {
    return await withWorkspace('url-import', async (ws) => {
      const trimmed = input.url.trim();
      const linkKind = classifyLevelZipUserLink(trimmed);

      if (uploadJobId) {
        await jobProgressService
          .patchTrusted(uploadJobId, {
            ownerUserId: input.userId,
            kind: 'level_submission_upload',
            phase: 'downloading_remote',
            percent: 0,
            message: linkKind === 'workshop' ? 'Starting Steam Workshop download' : 'Starting download',
            meta: { source: 'level_submission_url', stage: 'download' },
          })
          .catch(() => undefined);
      }

      let lastDownloadProgressAt = 0;
      let lastDownloadPercent = -1;
      let lastEmittedLoaded = -1;
      const emitDownloadProgress = async (progress: ZipUrlDownloadProgress) => {
        if (!uploadJobId) return;
        const { loaded, total, percent } = progress;
        const now = Date.now();
        const terminal = percent >= 100;
        if (!terminal) {
          if (total > 0) {
            if (now - lastDownloadProgressAt < 350 && Math.abs(percent - lastDownloadPercent) < 2) {
              return;
            }
          } else if (now - lastDownloadProgressAt < 400 && loaded - lastEmittedLoaded < 2 * 1024 * 1024) {
            return;
          }
        }
        lastDownloadProgressAt = now;
        lastDownloadPercent = percent;
        lastEmittedLoaded = loaded;
        const mb = (loaded / (1024 * 1024)).toFixed(1);
        await jobProgressService
          .patchTrusted(uploadJobId, {
            phase: 'downloading_remote',
            percent,
            message: total > 0 ? 'Downloading zip' : `Downloading zip (${mb} MB)`,
            meta: {
              source: 'level_submission_url',
              stage: 'download',
              downloadBytes: loaded,
              downloadTotal: total > 0 ? total : null,
            },
          })
          .catch(() => undefined);
      };
  
      const archivePath = ws.join('archive.bin');
      const downloaded = await loadLevelZipToFile(trimmed, archivePath, {
        signal: ws.signal,
        onProgress: emitDownloadProgress,
        maxBytes: LEVEL_SUBMISSION_ZIP_MAX_BYTES,
      });
  
      if (downloaded.bytes > LEVEL_SUBMISSION_ZIP_MAX_BYTES) {
        throw sessionError(413, 'Submission zip exceeds the 1 GiB limit', field);
      }
  
      if (uploadJobId) {
        await jobProgressService
          .patchTrusted(uploadJobId, {
            phase: 'downloading_remote',
            percent: 100,
            message: 'Download complete',
            meta: {
              source: 'level_submission_url',
              stage: 'download',
              downloadBytes: downloaded.bytes,
              downloadTotal: downloaded.bytes,
            },
          })
          .catch(() => undefined);
  
        await jobProgressService
          .patchTrusted(uploadJobId, {
            ownerUserId: input.userId,
            kind: 'level_submission_upload',
            phase: 'uploading_to_cdn',
            percent: 5,
            message: 'Sending zip to CDN',
            meta: { source: 'level_submission_url', stage: 'cdn' },
          })
          .catch(() => undefined);
      }
  
      const uploadResult = await cdnService.uploadLevelZip(
        archivePath,
        input.encodedZipFileName,
        uploadJobId ?? randomUUID(),
      );
      uploadedFileId = uploadResult.fileId;
      const levelFiles = await cdnService.getLevelFiles(uploadResult.fileId);
      return {
        session: null,
        fileId: uploadResult.fileId,
        directDl: `${CDN_CONFIG.baseUrl}/${uploadResult.fileId}`,
        originalName: input.encodedZipFileName,
        zipSizeBytes: downloaded.bytes,
        levelFiles: levelFiles.map(mapLevelFile),
      };
    }, { parentSignal: input.signal });
  } catch (err) {
    const fail = asZipUrlDownloadFailure(err);
    const message =
      err instanceof LevelZipSessionError
        ? err.message
        : err instanceof CdnError
          ? err.message
          : fail.error;
    await markJobFailed(uploadJobId, message);
    await cleanUpCdnFile(uploadedFileId);
    if (err instanceof LevelZipSessionError) throw err;
    if (err instanceof CdnError) {
      throw sessionError(err.httpStatus >= 400 ? err.httpStatus : 400, message, field);
    }
    const status = fail.code >= 400 && fail.code < 600 && fail.code !== 401 && fail.code !== 403
      ? fail.code
      : 400;
    throw sessionError(status === 499 ? 400 : status, fail.error, field);
  }
}
