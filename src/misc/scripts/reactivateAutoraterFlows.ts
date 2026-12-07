#!/usr/bin/env ts-node

/**
 * Re-run AutoRater on every open rating-page card currently in flow 1 or 2.
 * Flow 3 (Discord vote cards, U rerates, UQ clears) is skipped. Settled ratings
 * are skipped. An existing AutoRater vote is replaced by the new result.
 *
 * Usage (from server/):
 *   npx tsx src/misc/scripts/reactivateAutoraterFlows.ts --dry-run
 *   npx tsx src/misc/scripts/reactivateAutoraterFlows.ts
 *   npx tsx src/misc/scripts/reactivateAutoraterFlows.ts --rating-id 123
 *   npx tsx src/misc/scripts/reactivateAutoraterFlows.ts --after-id 0 --limit 50
 */

import {Command} from 'commander';
import dotenv from 'dotenv';
import {Op} from 'sequelize';

dotenv.config();

import {logger} from '@/server/services/core/LoggerService.js';
import {getSequelizeForModelGroup} from '@/config/db.js';
import {initializeAssociations} from '@/models/associations.js';
import Rating from '@/models/levels/Rating.js';
import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import RatingDetail from '@/models/levels/RatingDetail.js';
import LevelRequest from '@/models/levels/LevelRequest.js';
import {AutoraterError, autoraterService} from '@/server/services/data/AutoraterService.js';
import {CacheInvalidation} from '@/server/middleware/cache.js';
import {broadcastRatingUpsert} from '@/server/services/ratings/ratingListService.js';
import {isDiscordVoteCard} from '@/misc/utils/data/RatingUtils.js';
import {
  autoraterVoteText,
  evaluateRatingFlow,
  type FlowDetail,
  type FlowDifficulty,
  type RatingFlowId,
} from '@/misc/utils/data/ratingFlow.js';

initializeAssociations();

const levelsSequelize = getSequelizeForModelGroup('levels');
const TARGET_FLOWS = new Set<RatingFlowId>([1, 2]);
const RETRYABLE_STATUS = new Set([503, 504]);

type ScriptStats = {
  open: number;
  flow1: number;
  flow2: number;
  skippedFlow3: number;
  autorated: number;
  failed: number;
  errors: Array<{ratingId: number; error: string}>;
};

type OpenRow = {
  rating: Rating;
  flow: RatingFlowId;
  diffName: string;
};

async function loadDifficulties(): Promise<FlowDifficulty[]> {
  const rows = await Difficulty.findAll({
    attributes: ['id', 'name', 'type', 'sortOrder'],
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    sortOrder: row.sortOrder,
  }));
}

function flowForRating(
  rating: Rating,
  details: RatingDetail[],
  request: LevelRequest | undefined,
  difficulties: FlowDifficulty[],
): RatingFlowId {
  const level = rating.level;
  if (!level) return 3;
  const flowDetails: FlowDetail[] = details.map((detail) => ({
    id: detail.id,
    userId: detail.userId,
    rating: detail.rating,
    isCommunityRating: detail.isCommunityRating,
  }));
  const autoraterUserId = process.env.AUTORATER_UUID ?? null;
  const requestOwnsThread = Boolean(
    request && (request.discordMessageUrl || request.immediateSettle || request.status === 'discord_vote'),
  );
  const decision = evaluateRatingFlow({
    diffId: level.diffId,
    diffName: level.difficulty?.name ?? null,
    clears: level.clears ?? 0,
    rerateNum: level.rerateNum,
    isDiscordVote: isDiscordVoteCard({
      rerateNum: level.rerateNum,
      requesterFR: rating.requesterFR,
      immediateSettle: request?.immediateSettle,
      requestStatus: request?.status,
      discordMessageUrl: request?.discordMessageUrl || rating.discordMessageUrl,
      discordThreadClosed: requestOwnsThread
        ? Boolean(request?.discordThreadClosed)
        : Boolean(rating.discordThreadClosed),
    }),
    combinedTier: autoraterVoteText(flowDetails, autoraterUserId, rating.autoraterCombined),
    details: flowDetails,
    autoraterUserId,
    tags: [],
    manuallyBlocked: Boolean(rating.autoRankBlockedBy),
    difficulties,
  });
  return decision.flow;
}

async function classifyBatch(
  ratings: Rating[],
  difficulties: FlowDifficulty[],
): Promise<OpenRow[]> {
  if (ratings.length === 0) return [];
  const ids = ratings.map((rating) => rating.id);
  const [details, requests] = await Promise.all([
    RatingDetail.findAll({
      where: {ratingId: {[Op.in]: ids}},
      attributes: ['id', 'ratingId', 'userId', 'rating', 'isCommunityRating'],
    }),
    LevelRequest.findAll({
      where: {linkedRatingId: {[Op.in]: ids}, type: 'rerate'},
      attributes: [
        'id',
        'linkedRatingId',
        'immediateSettle',
        'status',
        'discordMessageUrl',
        'discordThreadClosed',
      ],
      order: [['id', 'ASC']],
    }),
  ]);
  const detailsByRating = new Map<number, RatingDetail[]>();
  for (const detail of details) {
    const list = detailsByRating.get(detail.ratingId) ?? [];
    list.push(detail);
    detailsByRating.set(detail.ratingId, list);
  }
  const requestByRating = new Map<number, LevelRequest>();
  for (const request of requests) {
    if (request.linkedRatingId == null) continue;
    requestByRating.set(request.linkedRatingId, request);
  }
  return ratings.map((rating) => ({
    rating,
    flow: flowForRating(
      rating,
      detailsByRating.get(rating.id) ?? [],
      requestByRating.get(rating.id),
      difficulties,
    ),
    diffName: rating.level?.difficulty?.name || (rating.level?.diffId ? `#${rating.level.diffId}` : 'unranked'),
  }));
}

async function autorateWithRetry(ratingId: number): Promise<void> {
  const attempts = 4;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await autoraterService.autorateRating(ratingId);
      return;
    } catch (error) {
      const status = error instanceof AutoraterError ? error.statusCode : 0;
      if (!RETRYABLE_STATUS.has(status) || attempt === attempts) throw error;
      const waitMs = 15000 * attempt;
      logger.warn(`rating ${ratingId} autorater busy (${status}); retrying in ${waitMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

async function publish(ratingId: number, levelId: number): Promise<void> {
  try {
    await broadcastRatingUpsert(ratingId, levelId);
  } catch (error) {
    logger.warn('Failed to broadcast rating upsert after autorater reactivation', {
      ratingId,
      levelId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

async function runRow(row: OpenRow, dryRun: boolean, stats: ScriptStats, label: string): Promise<void> {
  const {rating, flow, diffName} = row;
  const summary = `${label} rating ${rating.id} level ${rating.levelId} flow ${flow} ${diffName}`;
  if (!TARGET_FLOWS.has(flow)) {
    stats.skippedFlow3 += 1;
    logger.info(`${summary} — skip`);
    return;
  }
  if (flow === 1) stats.flow1 += 1;
  else stats.flow2 += 1;
  if (dryRun) {
    logger.info(`[DRY RUN] ${summary} — would autorate`);
    return;
  }
  try {
    await autorateWithRetry(rating.id);
    stats.autorated += 1;
    logger.info(`${summary} — autorated`);
    await publish(rating.id, rating.levelId);
  } catch (error) {
    stats.failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    stats.errors.push({ratingId: rating.id, error: message});
    logger.error(`${summary} — failed: ${message}`);
  }
}

async function main(options: {
  dryRun: boolean;
  ratingId?: number;
  afterId: number;
  limit?: number;
  batchSize: number;
}): Promise<boolean> {
  let ok = true;
  try {
    await levelsSequelize.authenticate();
    logger.info('Database connection established (levels)');
    const difficulties = await loadDifficulties();
    const stats: ScriptStats = {
      open: 0,
      flow1: 0,
      flow2: 0,
      skippedFlow3: 0,
      autorated: 0,
      failed: 0,
      errors: [],
    };

    const levelWhere = {toRate: true, isDeleted: false, isHidden: false};
    const levelInclude = {
      model: Level,
      as: 'level' as const,
      required: true,
      where: levelWhere,
      attributes: ['id', 'diffId', 'clears', 'rerateNum', 'song', 'artist'],
      include: [{
        model: Difficulty,
        as: 'difficulty' as const,
        required: false,
        attributes: ['id', 'name'],
      }],
    };

    if (options.ratingId != null) {
      const rating = await Rating.findByPk(options.ratingId, {include: [levelInclude]});
      const level = rating?.level;
      if (!rating || rating.confirmedAt != null || !level?.toRate || level.isDeleted || level.isHidden) {
        logger.error(`Rating ${options.ratingId} is not an open rating-page card`);
        return false;
      }
      const [row] = await classifyBatch([rating], difficulties);
      if (row) {
        stats.open = 1;
        await runRow(row, options.dryRun, stats, '[1/1]');
      }
    } else {
      const total = await Rating.count({
        where: {confirmedAt: null, id: {[Op.gt]: options.afterId}},
        include: [levelInclude],
        distinct: true,
      });
      const maxTotal = Math.min(options.limit ?? total, total);
      logger.info(`Open rating-page cards to classify: ${maxTotal}`);
      let done = 0;
      let afterId = options.afterId;
      while (done < maxTotal) {
        const fetchLimit = Math.min(options.batchSize, maxTotal - done);
        const ratings = await Rating.findAll({
          where: {confirmedAt: null, id: {[Op.gt]: afterId}},
          include: [levelInclude],
          order: [['id', 'ASC']],
          limit: fetchLimit,
          subQuery: false,
        });
        if (ratings.length === 0) break;
        afterId = ratings[ratings.length - 1]!.id;
        const rows = await classifyBatch(ratings, difficulties);
        for (const row of rows) {
          done += 1;
          stats.open += 1;
          const label = `[${done}/${maxTotal}]`;
          await runRow(row, options.dryRun, stats, label);
        }
        if (ratings.length < fetchLimit) break;
      }
    }

    if (!options.dryRun && stats.autorated > 0) {
      await CacheInvalidation.invalidateTag('admin:ratings').catch((error) => {
        logger.warn('Failed to invalidate admin:ratings cache', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }

    logger.info('\n' + '='.repeat(60));
    logger.info('AutoRater flow 1/2 reactivation complete');
    logger.info(`Open cards seen:  ${stats.open}`);
    logger.info(`Flow 1:           ${stats.flow1}`);
    logger.info(`Flow 2:           ${stats.flow2}`);
    logger.info(`Flow 3 skipped:   ${stats.skippedFlow3}`);
    logger.info(`Autorated:        ${stats.autorated}`);
    logger.info(`Failed:           ${stats.failed}`);
    logger.info('='.repeat(60));
    for (const err of stats.errors.slice(0, 50)) {
      logger.info(`  rating ${err.ratingId}: ${err.error}`);
    }
    if (options.dryRun) logger.info('\n[DRY RUN] No AutoRater calls and no database writes');
    if (stats.failed > 0) ok = false;
  } catch (error) {
    ok = false;
    logger.error('Script failed:', {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  } finally {
    await levelsSequelize.close();
    logger.info('Database connections closed');
  }
  return ok;
}

const program = new Command();

program
  .name('reactivate-autorater-flows')
  .description('Re-run AutoRater for open ratings currently in flow 1 or 2')
  .option('--dry-run', 'Classify cards and log what would be autorated', false)
  .option('--rating-id <id>', 'Process a single open rating id', (value) => parseInt(value, 10))
  .option('--after-id <id>', 'Start after this rating id', (value) => parseInt(value, 10), 0)
  .option('--limit <n>', 'Max open cards to classify', (value) => parseInt(value, 10))
  .option('--batch-size <n>', 'Open cards fetched per batch', (value) => parseInt(value, 10), 50)
  .action(async (opts) => {
    const ok = await main({
      dryRun: Boolean(opts.dryRun),
      ratingId: Number.isFinite(opts.ratingId) ? opts.ratingId : undefined,
      afterId: Number.isFinite(opts.afterId) ? opts.afterId : 0,
      limit: Number.isFinite(opts.limit) ? opts.limit : undefined,
      batchSize: Number.isFinite(opts.batchSize) && opts.batchSize > 0 ? opts.batchSize : 50,
    });
    process.exit(ok ? 0 : 1);
  });

program.parseAsync(process.argv);
