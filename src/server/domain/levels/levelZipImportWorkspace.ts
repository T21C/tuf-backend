import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

import { WORKSPACE_ROOT } from '@/server/services/core/WorkspaceService.js';
import { isPathUnderRoot, safeRemoveUnderRoot } from '@/misc/utils/fs/fsSafeRemove.js';

const URL_IMPORT_DOMAIN = 'url-import';

function urlImportRoot(): string {
  return path.join(path.resolve(WORKSPACE_ROOT), URL_IMPORT_DOMAIN);
}

/**
 * Scratch dir for a URL/Workshop zip that must sit on disk until CDN ingest finishes.
 * Use {@link withWorkspace} instead when the download and CDN POST share one stack frame.
 */
export async function createLevelZipImportArchive(): Promise<{
  archivePath: string;
  cleanup: () => Promise<void>;
}> {
  const dir = path.join(urlImportRoot(), randomUUID());
  await fs.promises.mkdir(dir, { recursive: true });
  return {
    archivePath: path.join(dir, 'archive.bin'),
    cleanup: async () => {
      await safeRemoveUnderRoot(dir, WORKSPACE_ROOT).catch(() => undefined);
    },
  };
}

/**
 * Remove a URL-import workspace (the archive and its parent dir) or unlink a
 * chunked-upload assembled file. Missing paths are ignored.
 */
export async function removeLevelZipImportArtifact(targetPath: string | null | undefined): Promise<void> {
  if (!targetPath) return;
  const abs = path.resolve(targetPath);
  const importRoot = urlImportRoot();
  if (isPathUnderRoot(abs, importRoot)) {
    await safeRemoveUnderRoot(path.dirname(abs), WORKSPACE_ROOT);
    return;
  }
  try {
    await fs.promises.unlink(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw err;
  }
}
