#!/usr/bin/env npx tsx
/**
 * Fill `songs.durationMs` from `levelzip_audio_files` using the agreement rule.
 * A single measured file is stored. Two real full lengths still stay empty.
 *
 * Run after `backfillLevelzipAudioFacts`. Locked songs are skipped. Re-running
 * does not write a song whose length is already the agreed value.
 *
 * Usage (from `server/`):
 *   npx tsx src/misc/scripts/backfillSongDurations.ts --dry-run --song-id 203
 *   npx tsx src/misc/scripts/backfillSongDurations.ts --song-id 203
 *   npx tsx src/misc/scripts/backfillSongDurations.ts --all --limit 100 --after-id 200
 */

import { Command } from 'commander';
import dotenv from 'dotenv';
import { Op } from 'sequelize';

dotenv.config();

import { logger } from '@/server/services/core/LoggerService.js';
import Level from '@/models/levels/Level.js';
import { getSequelizeForModelGroup } from '@/config/db.js';
import { refreshSongDuration } from '@/server/services/data/songDurationRefresh.js';

const levelsSequelize = getSequelizeForModelGroup('levels');
const cdnSequelize = getSequelizeForModelGroup('cdn');

type ScriptStats = {
  total: number;
  updated: number;
  unchanged: number;
  locked: number;
  missing: number;
  failed: number;
};

async function refreshOne(songId: number, dryRun: boolean, stats: ScriptStats): Promise<void> {
  try {
    const result = await refreshSongDuration(songId, { dryRun });
    if (result.status === 'missing') stats.missing++;
    else if (result.status === 'locked') stats.locked++;
    else if (result.status === 'unchanged') stats.unchanged++;
    else stats.updated++;
    if (result.status === 'updated') {
      logger.info(`Song ${songId} duration ${result.agreement.durationMs ?? 'empty'}`, {
        spreadMs: result.agreement.spreadMs,
        dryRun,
      });
    }
  } catch (error) {
    stats.failed++;
    logger.error(`Failed to refresh song ${songId}`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  stats.total++;
}

async function songIdsPage(afterId: number, limit: number): Promise<number[]> {
  const cursor = Math.max(0, Math.trunc(afterId));
  const page = Math.max(1, Math.min(500, Math.trunc(limit)));
  const rows = await Level.findAll({
    attributes: ['songId'],
    where: { isDeleted: false, songId: { [Op.gt]: cursor } },
    group: ['songId'],
    order: [['songId', 'ASC']],
    limit: page,
    raw: true,
  });
  return rows.map((row) => Number(row.songId)).filter((id) => Number.isFinite(id));
}

async function main(options: {
  dryRun: boolean;
  songId?: number;
  all: boolean;
  limit?: number;
  afterId?: number;
}): Promise<boolean> {
  logger.info('Backfill agreed song durations', options);
  const stats: ScriptStats = {
    total: 0,
    updated: 0,
    unchanged: 0,
    locked: 0,
    missing: 0,
    failed: 0,
  };
  let ok = true;
  try {
    await levelsSequelize.authenticate();
    await cdnSequelize.authenticate();

    if (options.songId != null) {
      await refreshOne(options.songId, options.dryRun, stats);
    } else if (options.all) {
      let afterId = options.afterId ?? 0;
      let remaining = options.limit ?? Number.MAX_SAFE_INTEGER;
      const pageSize = Math.min(200, Math.max(1, options.limit ?? 200));
      while (remaining > 0) {
        const ids = await songIdsPage(afterId, Math.min(pageSize, remaining));
        if (ids.length === 0) break;
        for (const id of ids) {
          await refreshOne(id, options.dryRun, stats);
          remaining--;
          if (remaining <= 0) break;
        }
        afterId = ids[ids.length - 1]!;
      }
    } else {
      logger.error('Specify --song-id <id> or --all');
      return false;
    }

    logger.info('Song duration backfill complete', stats);
    if (options.dryRun) logger.info('[DRY RUN] No song rows were written');
    if (stats.failed > 0) ok = false;
  } catch (error) {
    ok = false;
    logger.error('Script failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await Promise.all([
      levelsSequelize.close(),
      cdnSequelize.close(),
    ]);
  }
  return ok;
}

const program = new Command();

program
  .name('backfill-song-durations')
  .description('Set songs.durationMs from level zip audio facts')
  .option('-d, --dry-run', 'Compute lengths without writing songs', false)
  .option('-s, --song-id <id>', 'Single song id', (value) => parseInt(value, 10))
  .option('--all', 'Walk songs that have a non-deleted level', false)
  .option('--after-id <id>', 'Resume cursor when using --all', (value) => parseInt(value, 10))
  .option('-l, --limit <number>', 'Max songs to process', (value) => parseInt(value, 10))
  .action(async (opts) => {
    if (opts.songId == null && !opts.all) {
      console.error('Specify --song-id <id> or --all');
      process.exit(1);
    }
    if (opts.songId != null && opts.all) {
      console.error('Use only one of --song-id or --all');
      process.exit(1);
    }
    if (opts.songId != null && !Number.isFinite(opts.songId)) {
      console.error('--song-id must be an integer');
      process.exit(1);
    }
    const ok = await main({
      dryRun: opts.dryRun === true,
      songId: Number.isFinite(opts.songId) ? opts.songId : undefined,
      all: opts.all === true,
      limit: Number.isFinite(opts.limit) ? opts.limit : undefined,
      afterId: Number.isFinite(opts.afterId) ? opts.afterId : undefined,
    });
    process.exit(ok ? 0 : 1);
  });

program.parse(process.argv);
