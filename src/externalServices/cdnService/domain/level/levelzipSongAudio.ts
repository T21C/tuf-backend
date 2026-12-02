import { resolveAudioRelativePath } from './oversizedHandling/oversizedSongPick.js';

export type StoredSongAudio = {
  relativePath: string;
  storagePath: string;
  byteSize: number | null;
};

function posixPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+/, '');
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Song objects already stored on a LEVELZIP metadata document. */
export function listStoredSongAudio(metadata: unknown): StoredSongAudio[] {
  const root = record(metadata);
  const songFiles = root ? record(root.songFiles) : null;
  if (!songFiles) return [];

  const entries: StoredSongAudio[] = [];
  for (const [key, value] of Object.entries(songFiles)) {
    const entry = record(value);
    if (!entry) continue;
    const relativeRaw = typeof entry.relativePath === 'string' && entry.relativePath.trim()
      ? entry.relativePath
      : key;
    const storageRaw = typeof entry.path === 'string' && entry.path.trim()
      ? entry.path
      : typeof entry.key === 'string' && entry.key.trim()
        ? entry.key
        : '';
    if (!relativeRaw.trim() || !storageRaw.trim()) continue;
    const size = entry.size;
    entries.push({
      relativePath: posixPath(relativeRaw),
      storagePath: storageRaw.replace(/\\/g, '/').replace(/^\/+/, ''),
      byteSize: typeof size === 'number' && Number.isFinite(size) && size >= 0 ? Math.round(size) : null,
    });
  }
  return entries;
}

export function chosenStoredSongPath(metadata: unknown, relativePaths: string[]): string | null {
  const root = record(metadata);
  const levelRelativePath = root && typeof root.targetLevelRelativePath === 'string'
    ? root.targetLevelRelativePath
    : null;
  const charts = root && Array.isArray(root.allLevelFiles) ? root.allLevelFiles : [];
  const target = charts.find((chart) => {
    const entry = record(chart);
    return !!entry && entry.relativePath === levelRelativePath;
  });
  const targetRecord = record(target);
  const songFilename = targetRecord ? targetRecord.songFilename : undefined;
  const chosen = resolveAudioRelativePath({
    candidates: relativePaths.map((relativePath) => ({ relativePath })),
    levelRelativePath,
    settingsSongFilename: songFilename,
  });
  return chosen ? posixPath(chosen) : null;
}

/** A stored fact is current when its size still matches the zip snapshot and it has a hash. */
export function canReuseStoredAudioFact(
  existing: { byteSize: number; sha256: string } | null,
  metadataSize: number | null,
): boolean {
  if (!existing || !existing.sha256) return false;
  if (metadataSize == null) return false;
  return existing.byteSize === metadataSize;
}
