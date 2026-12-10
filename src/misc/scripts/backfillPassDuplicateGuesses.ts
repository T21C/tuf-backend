/**
 * Mark existing same-song and chart-link reclears as `isDuplicate` so ranked
 * score keeps one slot per pool — the same rules as new clears.
 *
 * Usage (from server/):
 *   npx tsx src/misc/scripts/backfillPassDuplicateGuesses.ts
 *   npx tsx src/misc/scripts/backfillPassDuplicateGuesses.ts --apply
 *   npx tsx src/misc/scripts/backfillPassDuplicateGuesses.ts --song-id 123 --apply
 *   npx tsx src/misc/scripts/backfillPassDuplicateGuesses.ts --player-id 42 --apply
 *   npx tsx src/misc/scripts/backfillPassDuplicateGuesses.ts --apply --skip-reindex
 */

import {parseArgs} from 'node:util';
import dotenv from 'dotenv';

dotenv.config();

import {getPoolManagerInstance} from '@/config/db.js';
import {initializeAssociations} from '@/models/associations.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {
  reindexChartLinkDuplicateChanges,
  syncExistingPassDuplicateGuesses,
} from '@/server/services/passes/chartLinkDuplicateGuess.js';

initializeAssociations();

interface CliOptions {
  apply: boolean;
  skipReindex: boolean;
  songId?: number;
  playerId?: number;
}

function parsePositiveInt(raw: string | undefined, flag: string): number | undefined {
  if (raw == null) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${flag} "${raw}"`);
  }
  return value;
}

function parseCli(): CliOptions {
  const {values} = parseArgs({
    options: {
      apply: {type: 'boolean', default: false},
      'skip-reindex': {type: 'boolean', default: false},
      'song-id': {type: 'string'},
      'player-id': {type: 'string'},
    },
    allowPositionals: false,
  });

  return {
    apply: values.apply ?? false,
    skipReindex: values['skip-reindex'] ?? false,
    songId: parsePositiveInt(values['song-id'], '--song-id'),
    playerId: parsePositiveInt(values['player-id'], '--player-id'),
  };
}

async function main(): Promise<void> {
  const opts = parseCli();
  logger.info('backfillPassDuplicateGuesses start', {
    apply: opts.apply,
    skipReindex: opts.skipReindex,
    songId: opts.songId ?? null,
    playerId: opts.playerId ?? null,
  });

  const result = await syncExistingPassDuplicateGuesses({
    songId: opts.songId,
    playerId: opts.playerId,
    dryRun: !opts.apply,
  });

  logger.info('Duplicate guess sync computed', {
    songPools: result.songPools,
    chartPools: result.chartPools,
    wouldMarkPasses: result.markedPassIds.length,
    wouldUnmarkPasses: result.unmarkedPassIds.length,
    players: result.playerIds.length,
    previewMarkIds: result.markedPassIds.slice(0, 20),
    previewUnmarkIds: result.unmarkedPassIds.slice(0, 20),
  });

  if (!opts.apply) {
    logger.info(
      `Dry-run only — would mark ${result.markedPassIds.length} and unmark ${result.unmarkedPassIds.length} pass(es) across ${result.playerIds.length} player(s). Pass --apply to write changes`,
    );
    return;
  }

  logger.info('Backfill writes done', {
    markedPasses: result.markedPassIds.length,
    unmarkedPasses: result.unmarkedPassIds.length,
    players: result.playerIds.length,
  });

  const passIds = [...new Set([...result.markedPassIds, ...result.unmarkedPassIds])];
  if (!opts.skipReindex && passIds.length > 0) {
    logger.info(
      `Reindexing ${passIds.length} pass(es) and ${result.playerIds.length} player(s)`,
    );
    await reindexChartLinkDuplicateChanges(result.playerIds, passIds);
  }
}

main()
  .then(async () => {
    await getPoolManagerInstance().closeAllPools();
    process.exit(0);
  })
  .catch(async (err) => {
    logger.error('backfillPassDuplicateGuesses failed', {error: err});
    console.error(err);
    await getPoolManagerInstance().closeAllPools().catch(() => {});
    process.exit(1);
  });
