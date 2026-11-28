#!/usr/bin/env npx tsx
/**
 * Walk the level list. For each level whose current CDN zip has `.adofai` charts with
 * `settings.pitch` other than 100% (forgotten editor playback speed), replace that level
 * the same way an admin would: download the zip, strip pitch, upload a **new** zip through
 * {@link finalizeLevelZipUploadFromBuffer} (new CDN file UUID, level `dlLink`/`fileId` swap,
 * old object cleanup, chart-stat sync, webhooks).
 *
 * Default is dry-run. `--apply` requires `--actor-user-id` (SUPER_ADMIN), matching
 * `migrateMojibakeLevelZipsFromHits.ts`.
 *
 * Usage (from `server/`):
 *   npx tsx src/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.ts --level-id 12345
 *   npx tsx src/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.ts --all --limit 50
 *   npx tsx src/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.ts --all --apply --actor-user-id <uuid>
 *   npx tsx src/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.ts --all --after-id 1000 --limit 50
 *
 * Host (API container — same path as an admin zip replace; CDN must already be up):
 *   sudo docker compose --env-file /srv/tuf/config/stack.env \
 *     -f /srv/tuf/infra/compose.yml run --rm --no-deps api \
 *     node dist/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.js --all --limit 50
 *
 *   sudo docker compose --env-file /srv/tuf/config/stack.env \
 *     -f /srv/tuf/infra/compose.yml run --rm --no-deps api \
 *     node dist/externalServices/cdnService/scripts/backfillNonDefaultLevelPitch.js --all --apply --actor-user-id <uuid>
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import type {Request} from 'express';
import {Command} from 'commander';
import dotenv from 'dotenv';
import {Op} from 'sequelize';

dotenv.config();

import {logger} from '@/server/services/core/LoggerService.js';
import CdnFile from '@/models/cdn/CdnFile.js';
import Level from '@/models/levels/Level.js';
import User from '@/models/auth/User.js';
import {initializeAssociations} from '@/models/associations.js';
import {hasFlag} from '@/misc/utils/auth/permissionUtils.js';
import {permissionFlags} from '@/config/constants.js';
import {getFileIdFromCdnUrl} from '@/misc/utils/Utility.js';
import {normalizeLevelDlLinkSnapshot} from '@/server/domain/levels/levelDlLinkSnapshot.js';
import {encodeLevelZipFilenameForCdn} from '@/server/domain/levels/levelZipFilename.js';
import {finalizeLevelZipUploadFromBuffer} from '@/server/domain/levels/levelZipFinalize.js';
import cdnService from '@/server/services/core/CdnService.js';
import {getOriginalArchiveMeta} from '../infra/archive/archiveService.js';
import {stripNonDefaultPitchInArchive} from '../domain/level/levelPitchBackfill.js';

initializeAssociations();

const CDN_ZIP_FILE_ID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const USER_PK_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type ScriptStats = {
    total: number;
    processed: number;
    skipped: number;
    wouldFix: number;
    fixed: number;
    failed: number;
    hits: number;
    errors: Array<{levelId: number; error: string}>;
};

function resolveLevelFileId(level: Level): string | null {
    const fromCol = typeof level.fileId === 'string' ? level.fileId.trim() : '';
    if (fromCol && CDN_ZIP_FILE_ID_PARAM.test(fromCol)) {
        return fromCol;
    }
    const fromLink = getFileIdFromCdnUrl(level.dlLink ?? '');
    if (fromLink && CDN_ZIP_FILE_ID_PARAM.test(fromLink)) {
        return fromLink;
    }
    return null;
}

async function processLevel(
    levelId: number,
    options: {dryRun: boolean; actor: User | null},
    stats: ScriptStats
): Promise<void> {
    const level = await Level.findByPk(levelId);
    if (!level) {
        stats.failed++;
        stats.errors.push({levelId, error: 'Level not found'});
        stats.processed++;
        return;
    }

    if (level.isDeleted) {
        stats.skipped++;
        logger.info(`Skipping deleted level ${levelId}`);
        stats.processed++;
        return;
    }

    const fileId = resolveLevelFileId(level);
    if (!fileId) {
        stats.skipped++;
        logger.info(`Skipping level ${levelId}: no CDN zip`);
        stats.processed++;
        return;
    }

    const file = await CdnFile.findByPk(fileId);
    if (!file) {
        stats.failed++;
        stats.errors.push({levelId, error: `LEVELZIP row not found for fileId=${fileId}`});
        stats.processed++;
        return;
    }
    if (file.type !== 'LEVELZIP') {
        stats.skipped++;
        logger.warn(`Skipping level ${levelId}: CDN file ${fileId} is ${file.type}`);
        stats.processed++;
        return;
    }

    const siblings = await Level.findAll({
        where: {fileId, isDeleted: false, id: {[Op.ne]: levelId}},
        attributes: ['id']
    });
    if (siblings.length > 0) {
        logger.warn('Other levels share this zip; replacing this level will leave them on the old fileId', {
            levelId,
            fileId,
            siblingLevelIds: siblings.map((row) => row.id)
        });
    }

    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pitch-backfill-'));
    try {
        const archiveMeta = getOriginalArchiveMeta(file.metadata);
        const extension = archiveMeta?.extension || '.zip';
        const archiveName = archiveMeta?.name || `level${extension}`;
        const format = archiveMeta?.format || 'zip';
        const originalLocalPath = path.join(workDir, `original${extension}`);

        const zipBuffer = await cdnService.getFile(fileId);
        await fs.promises.writeFile(originalLocalPath, zipBuffer);

        const result = await stripNonDefaultPitchInArchive({
            archivePath: originalLocalPath,
            format,
            archiveName,
            workDir,
            dryRun: options.dryRun
        });

        stats.hits += result.hits.length;
        if (result.status === 'skipped') {
            stats.skipped++;
            logger.info(`No non-default pitch on level ${levelId}`, {fileId});
            return;
        }

        if (result.status === 'would-fix' || options.dryRun) {
            stats.wouldFix++;
            logger.info(`Would re-upload stripped zip for level ${levelId}`, {
                fileId,
                hits: result.hits
            });
            return;
        }

        const actor = options.actor;
        if (!actor) {
            throw new Error('--apply requires --actor-user-id');
        }

        const fresh = await Level.findByPk(levelId);
        if (!fresh) {
            throw new Error(`Level ${levelId} disappeared during pitch backfill`);
        }

        const strippedBuffer = await fs.promises.readFile(result.archivePath);
        await finalizeLevelZipUploadFromBuffer({
            req: {user: actor} as unknown as Request,
            res: null,
            levelId: fresh.id,
            expectedDlLink: normalizeLevelDlLinkSnapshot(fresh.dlLink),
            fileBuffer: strippedBuffer,
            encodedZipFileName: encodeLevelZipFilenameForCdn(fresh),
            assembledFilePathToUnlink: null,
            uploadSession: null,
            canEdit: true,
            uploadJobId: null,
            uploadJobMeta: {
                source: 'pitch_normalize_backfill',
                oldFileId: fileId,
                levelId: fresh.id
            }
        });

        const after = await Level.findByPk(levelId, {attributes: ['id', 'fileId', 'dlLink']});
        stats.fixed++;
        logger.info(`Re-uploaded pitch-stripped zip for level ${levelId}`, {
            oldFileId: fileId,
            newFileId: after?.fileId ?? null,
            hits: result.hits,
            rebuiltAsZip: result.rebuiltAsZip
        });
    } catch (error) {
        stats.failed++;
        const message = error instanceof Error ? error.message : String(error);
        stats.errors.push({levelId, error: message});
        logger.error(`Failed pitch backfill for level ${levelId}: ${message}`);
    } finally {
        await fs.promises.rm(workDir, {recursive: true, force: true}).catch(() => undefined);
        stats.processed++;
    }
}

async function main(options: {
    dryRun: boolean;
    levelId?: number;
    all: boolean;
    limit?: number;
    afterId?: number;
    actor: User | null;
}): Promise<boolean> {
    logger.info('Backfill non-default settings.pitch via admin zip replace', {
        dryRun: options.dryRun,
        levelId: options.levelId,
        all: options.all,
        limit: options.limit,
        afterId: options.afterId,
        actorUserId: options.actor?.id
    });

    let ok = true;
    const stats: ScriptStats = {
        total: 0,
        processed: 0,
        skipped: 0,
        wouldFix: 0,
        fixed: 0,
        failed: 0,
        hits: 0,
        errors: []
    };

    try {
        if (options.levelId !== undefined) {
            stats.total = 1;
            await processLevel(options.levelId, options, stats);
        } else if (options.all) {
            const pageSize = Math.max(50, options.limit ?? 100);
            let cursor = options.afterId ?? 0;
            let remaining = options.limit ?? Number.MAX_SAFE_INTEGER;

            while (remaining > 0) {
                const rows = await Level.findAll({
                    where: {
                        isDeleted: false,
                        id: {[Op.gt]: cursor}
                    },
                    attributes: ['id', 'fileId', 'dlLink'],
                    order: [['id', 'ASC']],
                    limit: Math.min(pageSize, remaining)
                });

                if (rows.length === 0) break;

                stats.total += rows.length;
                for (const row of rows) {
                    await processLevel(row.id, options, stats);
                    remaining--;
                    if (remaining <= 0) break;
                }

                cursor = rows[rows.length - 1]!.id;
            }
        } else {
            logger.error('Specify --level-id <n> or --all');
            return false;
        }

        logger.info('Pitch backfill complete', stats);
        if (options.dryRun) {
            logger.info('[DRY RUN] No CDN uploads or level row writes were performed');
        }
        if (stats.errors.length > 0) {
            ok = false;
        }
    } catch (error) {
        ok = false;
        logger.error('Script failed', {
            error: error instanceof Error ? error.message : String(error)
        });
    }

    return ok;
}

const program = new Command();

program
    .name('backfill-non-default-level-pitch')
    .description(
        'Strip settings.pitch other than 100% and re-upload each level as a new CDN zip'
    )
    .option('--apply', 'Re-upload stripped zips through the admin finalize path. Default: dry-run', false)
    .option(
        '--actor-user-id <uuid>',
        'users.id (UUID) for req.user when applying (must be SUPER_ADMIN)'
    )
    .option('--level-id <n>', 'Single levels.id', (value) => parseInt(value, 10))
    .option('--all', 'Process levels in ascending id order', false)
    .option('--after-id <n>', 'Resume cursor when using --all (exclusive level id)', (value) =>
        parseInt(value, 10)
    )
    .option('-l, --limit <number>', 'Max levels to process', (value) => parseInt(value, 10))
    .action(async (opts) => {
        const levelId = Number.isInteger(opts.levelId) ? opts.levelId : undefined;
        if (levelId === undefined && !opts.all) {
            console.error('Specify --level-id <n> or --all');
            process.exit(1);
        }
        if (levelId !== undefined && opts.all) {
            console.error('Use only one of --level-id or --all');
            process.exit(1);
        }

        const apply = opts.apply === true;
        let actor: User | null = null;
        if (apply) {
            const actorUserId = typeof opts.actorUserId === 'string' ? opts.actorUserId.trim() : '';
            if (!actorUserId || !USER_PK_UUID.test(actorUserId)) {
                console.error('--apply requires --actor-user-id <uuid> (users.id)');
                process.exit(1);
            }
            actor = await User.findByPk(actorUserId);
            if (!actor) {
                console.error(`user id not found: ${actorUserId}`);
                process.exit(1);
            }
            if (!hasFlag(actor, permissionFlags.SUPER_ADMIN)) {
                console.error(`user ${actorUserId} must have SUPER_ADMIN`);
                process.exit(1);
            }
        }

        const ok = await main({
            dryRun: !apply,
            levelId,
            all: opts.all === true,
            limit: Number.isFinite(opts.limit) ? opts.limit : undefined,
            afterId: Number.isInteger(opts.afterId) ? opts.afterId : undefined,
            actor
        });
        process.exit(ok ? 0 : 1);
    });

program.parse(process.argv);
