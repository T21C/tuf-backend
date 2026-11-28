import fs from 'fs';
import path from 'path';
import {logger} from '@/server/services/core/LoggerService.js';
import {
    extractLevelPackPayload,
    listEntries as archiveListEntries,
    updateArchiveMembers,
    type SupportedArchiveExt
} from '../../infra/archive/archiveService.js';
import {normalizeRelativePath} from '../archive/ingestPaths.js';
import {stripNonDefaultPitchInLevelFile} from './levelPitchNormalize.js';

export type PitchBackfillHit = {
    relativePath: string;
    removedValue: unknown;
};

export type StripNonDefaultPitchArchiveResult = {
    status: 'skipped' | 'would-fix' | 'stripped';
    hits: PitchBackfillHit[];
    /** On-disk archive to upload when `status === 'stripped'`; otherwise the input path. */
    archivePath: string;
    rebuiltAsZip: boolean;
    name: string;
};

export type StripNonDefaultPitchArchiveOptions = {
    archivePath: string;
    format: SupportedArchiveExt | string;
    archiveName: string;
    workDir: string;
    dryRun: boolean;
};

function isAdofaiRelativePath(relativePath: string): boolean {
    return relativePath.toLowerCase().endsWith('.adofai');
}

/**
 * Extract every `.adofai` from a downloaded original archive, drop non-100% `settings.pitch`,
 * and (unless dry-run) rewrite the archive on disk. Does not upload or change `cdn_files` ids —
 * the caller re-ingests the resulting zip through the normal admin replace path.
 */
export async function stripNonDefaultPitchInArchive(
    options: StripNonDefaultPitchArchiveOptions
): Promise<StripNonDefaultPitchArchiveResult> {
    const {archivePath, format, archiveName, workDir, dryRun} = options;
    const extractRoot = path.join(workDir, `extract_${Date.now()}`);
    await fs.promises.mkdir(extractRoot, {recursive: true});
    const hits: PitchBackfillHit[] = [];

    try {
        const archiveEntries = await archiveListEntries(archivePath);
        const adofaiRels = archiveEntries
            .filter((entry) => !entry.isDirectory && isAdofaiRelativePath(entry.relativePath))
            .map((entry) => normalizeRelativePath(entry.relativePath));

        if (adofaiRels.length === 0) {
            throw new Error('Archive has no .adofai members');
        }

        await extractLevelPackPayload(archivePath, extractRoot, undefined, {
            requiredRelativePaths: adofaiRels
        });

        for (const relativePath of adofaiRels) {
            const localPath = path.join(extractRoot, relativePath);
            if (!fs.existsSync(localPath)) {
                logger.warn('Pitch backfill: level file missing after extract', {relativePath});
                continue;
            }

            const result = await stripNonDefaultPitchInLevelFile(localPath);
            if (result.status === 'stripped') {
                hits.push({relativePath, removedValue: result.removedValue});
                logger.info('Pitch backfill: stripped settings.pitch', {
                    relativePath,
                    removedValue: result.removedValue,
                    dryRun
                });
            } else if (result.status === 'skipped') {
                logger.warn('Pitch backfill: skipped chart', {
                    relativePath,
                    reason: result.reason
                });
            }
        }

        if (hits.length === 0) {
            return {
                status: 'skipped',
                hits,
                archivePath,
                rebuiltAsZip: false,
                name: archiveName
            };
        }

        if (dryRun) {
            return {
                status: 'would-fix',
                hits,
                archivePath,
                rebuiltAsZip: false,
                name: archiveName
            };
        }

        const updatedArchive = await updateArchiveMembers({
            archivePath,
            format,
            memberRoot: extractRoot,
            relativePaths: hits.map((hit) => hit.relativePath),
            workDir,
            archiveName,
            signal: undefined
        });

        return {
            status: 'stripped',
            hits,
            archivePath: updatedArchive.archivePath,
            rebuiltAsZip: updatedArchive.rebuiltAsZip,
            name: updatedArchive.name
        };
    } finally {
        await fs.promises.rm(extractRoot, {recursive: true, force: true}).catch(() => undefined);
    }
}
