import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import CdnFile from '@/models/cdn/CdnFile.js';
import LevelzipAudioFile, {
  replaceLevelzipAudioFiles,
  type LevelzipAudioFileAttributes,
} from '@/models/cdn/LevelzipAudioFile.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { spacesStorage } from '../../infra/storage/spacesStorage.js';
import { probeAudioFile } from './oversizedHandling/audioDuration.js';
import {
  canReuseStoredAudioFact,
  chosenStoredSongPath,
  listStoredSongAudio,
} from './levelzipSongAudio.js';

export type LevelzipAudioBackfillResult = {
  skipped: boolean;
  reused: number;
  probed: number;
  failed: number;
  chosen: string | null;
};

export async function backfillLevelzipAudioFacts(
  file: CdnFile,
  options: { dryRun: boolean },
): Promise<LevelzipAudioBackfillResult> {
  const stored = listStoredSongAudio(file.metadata);
  if (stored.length === 0) {
    return { skipped: true, reused: 0, probed: 0, failed: 0, chosen: null };
  }

  const chosen = chosenStoredSongPath(file.metadata, stored.map((entry) => entry.relativePath));
  const existing = await LevelzipAudioFile.findAll({ where: { fileId: file.id } });
  const existingByPath = new Map(existing.map((row) => [row.relativePath, row]));
  const rows: LevelzipAudioFileAttributes[] = [];
  const result: LevelzipAudioBackfillResult = {
    skipped: false,
    reused: 0,
    probed: 0,
    failed: 0,
    chosen,
  };

  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'levelzip-audio-'));
  try {
    for (const entry of stored) {
      const previous = existingByPath.get(entry.relativePath) ?? null;
      const isChosen = chosen === entry.relativePath;
      if (canReuseStoredAudioFact(previous, entry.byteSize)) {
        result.reused++;
        rows.push({
          fileId: file.id,
          relativePath: entry.relativePath,
          byteSize: previous!.byteSize,
          sha256: previous!.sha256,
          durationMs: previous!.durationMs,
          sampleRate: previous!.sampleRate,
          channels: previous!.channels,
          codec: previous!.codec,
          isChosen,
        });
        continue;
      }

      if (options.dryRun) {
        result.probed++;
        continue;
      }

      const localPath = path.join(tempDir, `${rows.length}-${path.basename(entry.relativePath)}`);
      try {
        await spacesStorage.downloadFileToPathStreaming(entry.storagePath, localPath);
        const probe = await probeAudioFile(localPath);
        rows.push({
          fileId: file.id,
          relativePath: entry.relativePath,
          byteSize: probe.byteSize,
          sha256: probe.sha256,
          durationMs: probe.durationMs,
          sampleRate: probe.sampleRate,
          channels: probe.channels,
          codec: probe.codec,
          isChosen,
        });
        result.probed++;
      } catch (error) {
        result.failed++;
        logger.warn('Level zip audio probe failed', {
          fileId: file.id,
          relativePath: entry.relativePath,
          storagePath: entry.storagePath,
          error: error instanceof Error ? error.message : String(error),
        });
        if (previous) {
          rows.push({
            fileId: file.id,
            relativePath: previous.relativePath,
            byteSize: previous.byteSize,
            sha256: previous.sha256,
            durationMs: previous.durationMs,
            sampleRate: previous.sampleRate,
            channels: previous.channels,
            codec: previous.codec,
            isChosen,
          });
        }
      } finally {
        await fs.promises.unlink(localPath).catch(() => undefined);
      }
    }
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }

  if (!options.dryRun) {
    await replaceLevelzipAudioFiles(file.id, rows);
  }
  return result;
}
