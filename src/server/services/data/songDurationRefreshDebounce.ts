import { logger } from '@/server/services/core/LoggerService.js';
import type { CdcOp } from '@/server/services/eventBus/types.js';
import { refreshSongDuration } from './songDurationRefresh.js';

const COALESCE_MS = 1000;

function songIdOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

/**
 * Queue a song-duration refresh when a level's file or song link changes.
 * A short fixed window collapses a merge of many levels into one refresh.
 */
class SongDurationRefreshDebounce {
  private songIds = new Set<number>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing = false;

  schedule(songId: number | null): void {
    if (songId == null) return;
    this.songIds.add(songId);
    if (this.flushing || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, COALESCE_MS);
  }

  noteLevelChange(
    op: CdcOp,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): void {
    const previousSongId = songIdOf(before?.songId);
    const nextSongId = songIdOf(after?.songId);
    const fileChanged = op === 'u' && (
      text(before?.fileId) !== text(after?.fileId)
      || text(before?.dlLink) !== text(after?.dlLink)
    );
    const songChanged = op !== 'u' || previousSongId !== nextSongId;
    if (!fileChanged && !songChanged) return;
    this.schedule(previousSongId);
    this.schedule(nextSongId);
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      while (this.songIds.size > 0) {
        const songIds = [...this.songIds];
        this.songIds.clear();
        for (const songId of songIds) {
          try {
            await refreshSongDuration(songId);
          } catch (error) {
            logger.error('Failed to refresh song duration', {
              songId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    } finally {
      this.flushing = false;
      if (this.songIds.size > 0) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.flush();
        }, COALESCE_MS);
      }
    }
  }
}

export const songDurationRefreshDebounce = new SongDurationRefreshDebounce();
