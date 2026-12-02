import { logger } from '@/server/services/core/LoggerService.js';
import {
  probeAudioFile,
  type AudioProbe,
} from './oversizedHandling/audioDuration.js';
import { resolveAudioRelativePath } from './oversizedHandling/oversizedSongPick.js';
import {
  replaceLevelzipAudioFiles,
  type LevelzipAudioFileAttributes,
} from '@/models/cdn/LevelzipAudioFile.js';
import type { Transaction } from 'sequelize';

export type LocalAudioFile = {
  relativePath: string;
  localPath: string;
};

function posixPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+/, '');
}

export async function collectLevelzipAudioFactRows(params: {
  fileId: string;
  files: LocalAudioFile[];
  levelRelativePath: string | null;
  settingsSongFilename: unknown;
}): Promise<LevelzipAudioFileAttributes[]> {
  const files = params.files.filter((file) => file.relativePath && file.localPath);
  if (files.length === 0) return [];

  const chosen = resolveAudioRelativePath({
    candidates: files.map((file) => ({ relativePath: file.relativePath })),
    levelRelativePath: params.levelRelativePath,
    settingsSongFilename: params.settingsSongFilename,
  });
  const chosenPath = chosen ? posixPath(chosen) : null;

  const probed = await Promise.all(files.map(async (file) => {
    const relativePath = posixPath(file.relativePath);
    try {
      const facts: AudioProbe = await probeAudioFile(file.localPath);
      const row: LevelzipAudioFileAttributes = {
        fileId: params.fileId,
        relativePath,
        byteSize: facts.byteSize,
        sha256: facts.sha256,
        durationMs: facts.durationMs,
        sampleRate: facts.sampleRate,
        channels: facts.channels,
        codec: facts.codec,
        isChosen: chosenPath === relativePath,
      };
      return row;
    } catch (error) {
      logger.warn('Failed to probe level zip audio', {
        fileId: params.fileId,
        relativePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }));

  return probed.filter((row): row is LevelzipAudioFileAttributes => row !== null);
}

export async function writeLevelzipAudioFacts(
  fileId: string,
  rows: LevelzipAudioFileAttributes[],
  transaction?: Transaction,
): Promise<void> {
  await replaceLevelzipAudioFiles(fileId, rows, transaction);
}
