import Level from '@/models/levels/Level.js';
import LevelCredit, { CreditRole } from '@/models/levels/LevelCredit.js';
import Song from '@/models/songs/Song.js';
import LevelzipAudioFile from '@/models/cdn/LevelzipAudioFile.js';
import { Op } from 'sequelize';
import {
  agreeSongDuration,
  type DurationAgreement,
  type DurationObservation,
} from './songDurationAgreement.js';

export type SongDurationRefreshResult =
  | { status: 'missing' | 'locked' }
  | { status: 'unchanged' | 'updated'; agreement: DurationAgreement };

function rowsForFile(rows: LevelzipAudioFile[]): LevelzipAudioFile[] {
  const usable = rows.filter((row) =>
    typeof row.durationMs === 'number'
    && row.durationMs > 0
    && typeof row.sha256 === 'string'
    && row.sha256.length > 0
  );
  const chosen = usable.filter((row) => row.isChosen);
  if (chosen.length > 0) return chosen;
  if (usable.length === 1) return usable;
  return [];
}

/**
 * Recompute `songs.durationMs` from chosen audio facts on the song's levels.
 * A locked song is left untouched. Identical values are not written again.
 */
export async function refreshSongDuration(
  songId: number,
  options?: { dryRun?: boolean },
): Promise<SongDurationRefreshResult> {
  const song = await Song.findByPk(songId, {
    attributes: ['id', 'durationMs', 'durationSpreadMs', 'durationLocked'],
  });
  if (!song) return { status: 'missing' };
  if (song.durationLocked) return { status: 'locked' };

  const levels = await Level.findAll({
    where: { songId, isDeleted: false },
    attributes: ['id', 'fileId'],
  });
  const levelIds = levels.map((level) => level.id);
  const credits = levelIds.length === 0
    ? []
    : await LevelCredit.findAll({
      where: { levelId: { [Op.in]: levelIds }, role: CreditRole.CHARTER },
      attributes: ['levelId', 'creatorId'],
    });
  const creatorsByLevel = new Map<number, number[]>();
  for (const credit of credits) {
    if (credit.creatorId == null) continue;
    const list = creatorsByLevel.get(credit.levelId);
    if (list) list.push(credit.creatorId);
    else creatorsByLevel.set(credit.levelId, [credit.creatorId]);
  }

  const fileIds = [...new Set(levels.map((level) => level.fileId).filter((id): id is string => !!id))];
  const facts = fileIds.length === 0
    ? []
    : await LevelzipAudioFile.findAll({ where: { fileId: { [Op.in]: fileIds } } });
  const factsByFile = new Map<string, LevelzipAudioFile[]>();
  for (const fact of facts) {
    const list = factsByFile.get(fact.fileId);
    if (list) list.push(fact);
    else factsByFile.set(fact.fileId, [fact]);
  }

  const observations: DurationObservation[] = [];
  for (const level of levels) {
    if (!level.fileId) continue;
    const chosen = rowsForFile(factsByFile.get(level.fileId) ?? []);
    const creatorIds = creatorsByLevel.get(level.id) ?? [];
    for (const row of chosen) {
      observations.push({
        durationMs: row.durationMs!,
        sha256: row.sha256,
        creatorIds,
      });
    }
  }

  const agreement = agreeSongDuration(observations);
  if (song.durationMs === agreement.durationMs && song.durationSpreadMs === agreement.spreadMs) {
    return { status: 'unchanged', agreement };
  }
  if (!options?.dryRun) {
    await song.update({
      durationMs: agreement.durationMs,
      durationSpreadMs: agreement.spreadMs,
    });
  }
  return { status: 'updated', agreement };
}
