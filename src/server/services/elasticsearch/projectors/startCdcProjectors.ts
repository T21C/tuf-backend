import { subscribeStream } from '@/server/services/eventBus/index.js';
import type { CdcOp } from '@/server/services/eventBus/types.js';
import { CDC_WATCHED_TABLES } from '@/externalServices/cdcService/constants.js';
import { logger } from '@/server/services/core/LoggerService.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import { CacheInvalidation } from '@/server/middleware/cache.js';
import { parseCdcFields, rowId } from './cdcRowParse.js';
import { getLevelIdsByArtistId, getLevelIdsByCreatorId, getLevelIdsByPlayerId, getLevelIdsBySongId, getPassIdsByLevelId, getPassIdsByLevelIds, getPlayerIdsByLevelId, getTournamentIdByPlacementId, getTournamentIdsByCreatorId, getTournamentIdsByLevelId, getTournamentIdsByPlayerId, getTournamentIdsBySeriesId } from './cdcFanout.js';
import { cdcPassProjectorDebounce } from './cdcPassProjectorDebounce.js';
import { cdcLevelCreditsProjectorDebounce } from './cdcLevelCreditsProjectorDebounce.js';
import { songDurationRefreshDebounce } from '@/server/services/data/songDurationRefreshDebounce.js';
import { enqueueDurationChange } from '@/server/services/badges/jobs/durationJobs.js';
import { enqueueBadgeDirt } from '@/server/services/badges/jobs/signals.js';
import type { SparseLevelColumns } from '@/externalServices/cdcService/levelCoverageColumns.js';
import { CDC_PASSES_STREAM_BLOCK_MS } from '@/server/services/elasticsearch/misc/constants.js';
import { invalidatePackLevelsCachesForLevelIds } from '@/server/services/packs/packDetailCacheService.js';
import Curation from '@/models/curations/Curation.js';
import LevelTag from '@/models/levels/LevelTag.js';
import LevelTagAssignment from '@/models/levels/LevelTagAssignment.js';
import User from '@/models/auth/User.js';
import { rematerializeCommunityTagsForLevel } from '@/server/services/data/communityTagVoteService.js';
import { invalidatePublicModsCache } from '@/server/services/mods/modCache.js';
import {
  invalidateCreatorReferenceCaches,
  invalidateCreatorsCache,
} from '@/server/services/creators/creatorCache.js';
import ModTagAssignment from '@/models/misc/ModTagAssignment.js';
import {
  pendingLevelIdsForArtist,
  pendingLevelIdsForCreator,
  pendingLevelIdsForSong,
  pendingLevelIdsForTeam,
  reindexPendingLevels,
  reindexPendingPassesForLevel,
  reindexPendingPassesForLevels,
  reindexPendingSubmissionsForPlayer,
  reindexPendingSubmissionsForUser,
  syncPendingSubmissionDocument,
} from '@/server/services/elasticsearch/indexing/submissionQueueIndex.js';

const CDC_PREFIX = 'cdc:';

const cdcProjectorStoppers: Array<() => Promise<void>> = [];

function cdcProjectorsDisabledByEnv(): boolean {
  return process.env.CDC_PROJECTORS_DISABLED === '1' || process.env.CDC_PROJECTORS_DISABLED === 'true';
}

/** Close all CDC Redis stream blocking readers (used during MySQL restore). */
export async function stopCdcProjectors(): Promise<void> {
  if (cdcProjectorStoppers.length === 0) {
    return;
  }
  logger.info('[cdc-projectors] Stopping CDC stream readers...');
  await Promise.all(cdcProjectorStoppers.map((stop) => stop()));
  cdcProjectorStoppers.length = 0;
  logger.info('[cdc-projectors] CDC stream readers stopped');
}

function tableEnabled(table: string): boolean {
  const raw = process.env.CDC_PROJECTOR_TABLES;
  if (!raw || raw.trim() === '' || raw.trim() === '*') return true;
  const allow = new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return allow.has(table);
}

async function invalidateLevel(levelId: number): Promise<void> {
  await CacheInvalidation.invalidateTags([`level:${levelId}`, 'levels:all']);
  await invalidatePackLevelsCachesForLevelIds([levelId]);
}

async function invalidateLevels(levelIds: number[]): Promise<void> {
  if (levelIds.length === 0) return;
  const tags = ['levels:all', ...levelIds.map((id) => `level:${id}`)];
  await CacheInvalidation.invalidateTags(tags);
  await invalidatePackLevelsCachesForLevelIds(levelIds);
}

function cdcField(value: unknown): string {
  return value == null ? '' : String(value);
}

/** Creator fields copied into cached level / reference payloads. */
function creatorCdcAffectsEmbeddedLevelDocs(
  op: CdcOp,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): boolean {
  if (op === 'd') return true;
  if (op !== 'u') return false;
  return (
    cdcField(before?.name) !== cdcField(after?.name) ||
    cdcField(before?.verificationStatus) !== cdcField(after?.verificationStatus) ||
    cdcField(before?.userId) !== cdcField(after?.userId)
  );
}

async function fanoutCreatorEmbeddedCaches(
  creatorId: number,
  opts: {reindexLevels: boolean},
): Promise<void> {
  const lids = await getLevelIdsByCreatorId(creatorId);
  if (opts.reindexLevels && lids.length) {
    await ElasticsearchService.getInstance().reindexLevels(lids);
  }
  if (lids.length) {
    await invalidateLevels(lids);
  }
  await invalidateCreatorReferenceCaches();
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v))) return Number(v);
  return null;
}

/**
 * Level ES documents embed tag id/name/icon/color/group/isCommunity plus assignment score/pinned.
 * `sortOrder` / timestamps affect admin UI ordering only — do not fan out to levels.
 * Inserts: no level references the tag until `level_tag_assignments` rows exist (handled there).
 */
function levelTagCdcChangeRequiresLevelReindex(
  op: CdcOp,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): boolean {
  if (op === 'd') return true;
  if (op === 'c') return false;
  if (op !== 'u' || !before || !after) return true;
  const norm = (v: unknown) => (v == null ? '' : String(v));
  const keys = ['name', 'icon', 'color', 'groupId'] as const;
  for (const k of keys) {
    if (norm(before[k]) !== norm(after[k])) return true;
  }
  if (Boolean(before.isCommunity) !== Boolean(after.isCommunity)) return true;
  return false;
}

/** Nested ES tag.group is the group name. sortOrder-only group updates do not reindex. */
function levelTagGroupCdcChangeRequiresLevelReindex(
  op: CdcOp,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): boolean {
  if (op === 'd') return true;
  if (op === 'c') return false;
  if (op !== 'u' || !before || !after) return true;
  const norm = (v: unknown) => (v == null ? '' : String(v));
  return norm(before.name) !== norm(after.name);
}

/** Pass ES docs embed denormalized level fields (diffId, song, visibility, etc.). */
function levelCdcChangeRequiresPassReindex(
  op: CdcOp,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): boolean {
  if (op === 'd') return true;
  if (op === 'c') return false;
  if (op !== 'u' || !before || !after) return true;
  const norm = (v: unknown) => (v == null ? '' : String(v));
  const keys = [
    'diffId',
    'baseScore',
    'ppBaseScore',
    'ppDiffId',
    'song',
    'artist',
    'suffix',
    'songId',
    'dlLink',
    'isExternallyAvailable',
    'notes',
    'isHidden',
    'isDeleted',
  ] as const;
  for (const k of keys) {
    if (norm(before[k]) !== norm(after[k])) return true;
  }
  return false;
}

async function reindexPassesForLevelIds(
  es: ElasticsearchService,
  lids: number[],
): Promise<void> {
  const passIds = await getPassIdsByLevelIds(lids);
  if (passIds.length > 0) {
    await es.reindexPasses(passIds);
  }
}

export function startCdcProjectors(): void {
  if (cdcProjectorsDisabledByEnv()) {
    logger.info('[cdc-projectors] Disabled via CDC_PROJECTORS_DISABLED');
    return;
  }

  if (cdcProjectorStoppers.length > 0) {
    logger.warn('[cdc-projectors] Already running; duplicate start ignored');
    return;
  }

  const es = ElasticsearchService.getInstance();

  for (const table of CDC_WATCHED_TABLES) {
    if (!tableEnabled(table)) continue;

    const stream = `${CDC_PREFIX}${table}`;
    const isPassesStream = table === 'passes';
    const { stop } = subscribeStream({
      stream,
      consumerGroup: 'cdc-projectors',
      blockMs: isPassesStream ? CDC_PASSES_STREAM_BLOCK_MS : undefined,
      onIdle: isPassesStream
        ? () => cdcPassProjectorDebounce.flushOnStreamIdle()
        : undefined,
      partitionKey: (fields) => {
        const { before, after } = parseCdcFields(fields);
        const id = rowId(before, after);
        return id != null ? `${table}:${id}` : `${table}:unknown`;
      },
      handle: async (fields) => {
        const { op, before, after } = parseCdcFields(fields);

        switch (table) {
          case 'levels': {
            const id = rowId(before, after);
            if (id == null) return;
            const columns: SparseLevelColumns | undefined = fields.levelCoverageColumns ? JSON.parse(fields.levelCoverageColumns) : undefined;
            await enqueueDurationChange(id, before, after, columns);
            const diffChanged = op === 'u' && (columns ? columns.after.includes('diffId') : num(before?.diffId) !== num(after?.diffId));
            if (diffChanged) {
              await enqueueBadgeDirt({ levels: [id] });
              try {
                await rematerializeCommunityTagsForLevel(id);
              } catch (error) {
                logger.error('[cdc-projectors] Failed to rematerialize community tags after diffId change', {
                  levelId: id,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            }
            await es.indexLevel(id);
            await invalidateLevel(id);
            await reindexPendingPassesForLevel(id);
            if (levelCdcChangeRequiresPassReindex(op, before, after)) {
              const passIds = await getPassIdsByLevelId(id);
              if (passIds.length > 0) {
                await es.reindexPasses(passIds);
              }
            }
            if (
              op === 'u' &&
              (String(before?.dlLink ?? '') !== String(after?.dlLink ?? '') ||
                Boolean(before?.isExternallyAvailable) !== Boolean(after?.isExternallyAvailable))
            ) {
              const playerIds = await getPlayerIdsByLevelId(id);
              if (playerIds.length > 0) {
                await es.reindexPlayers(playerIds);
              }
            }
            if (
              op === 'u' &&
              (String(before?.song ?? '') !== String(after?.song ?? '') ||
                String(before?.artist ?? '') !== String(after?.artist ?? ''))
            ) {
              const tournamentIds = await getTournamentIdsByLevelId(id);
              if (tournamentIds.length) await es.reindexTournaments(tournamentIds);
            }
            songDurationRefreshDebounce.noteLevelChange(op, before, after);
            break;
          }
          case 'passes': {
            const id = rowId(before, after);
            const deletedChanged =
              op === 'u' && Boolean(before?.isDeleted) !== Boolean(after?.isDeleted);
            const hiddenChanged =
              op === 'u' && Boolean(before?.isHidden) !== Boolean(after?.isHidden);
            const shouldSyncTagVotes = op === 'c' || op === 'd' || deletedChanged || hiddenChanged;
            const tagVotePairs: Array<{ playerId: number; levelId: number }> = [];
            if (shouldSyncTagVotes) {
              const pids = new Set<number>();
              const lids = new Set<number>();
              const prevPlayer = num(before?.playerId);
              const nextPlayer = num(after?.playerId);
              const prevLevel = num(before?.levelId);
              const nextLevel = num(after?.levelId);
              if (prevPlayer != null) pids.add(prevPlayer);
              if (nextPlayer != null) pids.add(nextPlayer);
              if (prevLevel != null) lids.add(prevLevel);
              if (nextLevel != null) lids.add(nextLevel);
              for (const playerId of pids) {
                for (const levelId of lids) {
                  tagVotePairs.push({ playerId, levelId });
                }
              }
            }
            if (op === 'd') {
              const lid = num(before?.levelId);
              const playerId = num(before?.playerId);
              cdcPassProjectorDebounce.schedule({
                deletePassId: id,
                levelIds: lid != null ? [lid] : [],
                playerId,
                tagVotePairs,
              });
            } else {
              const prev = num(before?.levelId);
              const next = num(after?.levelId);
              const lids = new Set<number>();
              if (prev != null) lids.add(prev);
              if (next != null) lids.add(next);
              const playerId = num(after?.playerId ?? before?.playerId);
              cdcPassProjectorDebounce.schedule({
                passId: id,
                levelIds: lids,
                playerId,
                tagVotePairs,
              });
            }
            break;
          }
          case 'level_likes': {
            const lid = num(after?.levelId ?? before?.levelId);
            if (lid != null) {
              await es.indexLevel(lid);
              await invalidateLevel(lid);
            }
            break;
          }
          case 'pass_likes': {
            const pid = num(after?.passId ?? before?.passId);
            if (pid != null) {
              await es.indexPass(pid);
            }
            break;
          }
          case 'players': {
            const pid = rowId(before, after);
            if (pid == null) return;
            if (op === 'd') {
              await es.deletePlayerDocumentById(pid);
              await reindexPendingSubmissionsForPlayer(pid);
              return;
            }
            await es.indexPlayer(pid);
            if (op === 'u' && Boolean(before?.isBanned) !== Boolean(after?.isBanned)) {
              const levelIds = await getLevelIdsByPlayerId(pid);
              for (const levelId of levelIds) {
                try {
                  await rematerializeCommunityTagsForLevel(levelId);
                } catch (error) {
                  logger.error('[cdc-projectors] Failed to rematerialize community tags after player ban change', {
                    playerId: pid,
                    levelId,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
              if (levelIds.length) await es.reindexLevels(levelIds);
            }
            if (op === 'u' && String(before?.name ?? '') !== String(after?.name ?? '')) {
              const tournamentIds = await getTournamentIdsByPlayerId(pid);
              if (tournamentIds.length) await es.reindexTournaments(tournamentIds);
              await reindexPendingSubmissionsForPlayer(pid);
            }
            break;
          }
          case 'player_aliases': {
            const pid = num(after?.playerId ?? before?.playerId);
            if (pid != null) {
              await es.indexPlayer(pid);
              await reindexPendingSubmissionsForPlayer(pid);
            }
            break;
          }
          case 'users': {
            const prevP = num(before?.playerId);
            const nextP = num(after?.playerId);
            const pids = new Set<number>();
            if (prevP != null) pids.add(prevP);
            if (nextP != null) pids.add(nextP);
            if (pids.size > 0) await es.reindexPlayers([...pids]);

            const prevC = num(before?.creatorId);
            const nextC = num(after?.creatorId);
            const cids = new Set<number>();
            if (prevC != null) cids.add(prevC);
            if (nextC != null) cids.add(nextC);
            if (cids.size > 0) {
              await es.reindexCreators([...cids]);
              await invalidateCreatorsCache([...cids]);
            }

            const userId = String(after?.id ?? before?.id ?? '');
            const nickChanged =
              op === 'd' ||
              String(before?.username ?? '') !== String(after?.username ?? '') ||
              String(before?.nickname ?? '') !== String(after?.nickname ?? '');
            if (userId && nickChanged) {
              await es.reindexModsForUser(userId);
              await reindexPendingSubmissionsForUser(userId);
            }
            break;
          }
          case 'user_oauth_providers': {
            const provider = (after?.provider ?? before?.provider) as string | undefined;
            if (provider !== 'discord') return;
            const userId = (after?.userId ?? before?.userId) as string | undefined;
            if (!userId) return;
            const user = await User.findByPk(userId, { attributes: ['playerId'] });
            const pl = user?.playerId;
            if (typeof pl === 'number' && pl > 0) await es.reindexPlayers([pl]);
            break;
          }
          case 'ratings': {
            const lid = num(after?.levelId ?? before?.levelId);
            if (lid != null) {
              await es.indexLevel(lid);
              await invalidateLevel(lid);
            }
            break;
          }
          case 'level_aliases': {
            // Pass docs embed level.aliases for search; keep them in sync.
            const lid = num(after?.levelId ?? before?.levelId);
            if (lid != null) {
              await es.indexLevel(lid);
              await invalidateLevel(lid);
              const passIds = await getPassIdsByLevelId(lid);
              if (passIds.length > 0) {
                await es.reindexPasses(passIds);
              }
              await reindexPendingPassesForLevel(lid);
            }
            break;
          }
          case 'level_credits': {
            // Credit edits destroy + recreate every row → a burst of events for
            // one level. Coalesce into a single level reindex + bulk creator
            // reindex instead of reindexing per row.
            const lid = num(after?.levelId ?? before?.levelId);
            const cid = num(after?.creatorId ?? before?.creatorId);
            cdcLevelCreditsProjectorDebounce.schedule({ levelId: lid, creatorId: cid });
            break;
          }
          case 'curations': {
            const lid = num(after?.levelId ?? before?.levelId);
            if (lid != null) {
              await es.indexLevel(lid);
              await invalidateLevel(lid);
            }
            break;
          }
          case 'curation_curation_types': {
            const curationId = num(after?.curationId ?? before?.curationId);
            if (curationId == null) return;
            const c = await Curation.findByPk(curationId, { attributes: ['levelId'] });
            const lid = c?.levelId;
            if (typeof lid === 'number' && lid > 0) {
              await es.indexLevel(lid);
              await invalidateLevel(lid);
            }
            break;
          }
          case 'level_tag_assignments': {
            const lid = num(after?.levelId ?? before?.levelId);
            if (lid != null) {
              await es.reindexLevels([lid]);
              await invalidateLevel(lid);
              await reindexPassesForLevelIds(es, [lid]);
              await reindexPendingPassesForLevels([lid]);
            }
            break;
          }
          case 'level_tags': {
            if (!levelTagCdcChangeRequiresLevelReindex(op, before, after)) {
              break;
            }
            const tagId = rowId(before, after);
            if (tagId == null) return;
            const assigns = await LevelTagAssignment.findAll({
              where: { tagId },
              attributes: ['levelId'],
              raw: true,
            });
            const lids = [...new Set((assigns as { levelId: number }[]).map((a) => a.levelId))].filter(Boolean);
            if (lids.length) {
              await es.reindexLevels(lids);
              await invalidateLevels(lids);
              await reindexPassesForLevelIds(es, lids);
              await reindexPendingPassesForLevels(lids);
            }
            break;
          }
          case 'level_tag_groups': {
            if (!levelTagGroupCdcChangeRequiresLevelReindex(op, before, after)) {
              break;
            }
            const groupId = rowId(before, after);
            if (groupId == null) return;
            const groupTags = await LevelTag.findAll({
              where: { groupId },
              attributes: ['id'],
              raw: true,
            });
            const tagIds = (groupTags as { id: number }[]).map((t) => t.id).filter(Boolean);
            if (tagIds.length === 0) break;
            const assigns = await LevelTagAssignment.findAll({
              where: { tagId: tagIds },
              attributes: ['levelId'],
              raw: true,
            });
            const lids = [...new Set((assigns as { levelId: number }[]).map((a) => a.levelId))].filter(Boolean);
            if (lids.length) {
              await es.reindexLevels(lids);
              await invalidateLevels(lids);
              await reindexPassesForLevelIds(es, lids);
              await reindexPendingPassesForLevels(lids);
            }
            break;
          }
          case 'songs': {
            const sid = rowId(before, after);
            if (sid == null) return;
            const lids = await getLevelIdsBySongId(sid);
            if (lids.length) {
              await es.reindexLevels(lids);
              await invalidateLevels(lids);
            }
            await reindexPendingLevels(await pendingLevelIdsForSong(sid));
            break;
          }
          case 'song_aliases':
          case 'song_credits': {
            const sid = num(after?.songId ?? before?.songId);
            if (sid == null) return;
            const lids = await getLevelIdsBySongId(sid);
            if (lids.length) {
              await es.reindexLevels(lids);
              await invalidateLevels(lids);
            }
            await reindexPendingLevels(await pendingLevelIdsForSong(sid));
            break;
          }
          case 'artists': {
            const aid = rowId(before, after);
            if (aid == null) return;
            const lids = await getLevelIdsByArtistId(aid);
            if (lids.length) {
              es.scheduleDebouncedArtistReindex(lids);
              await invalidateLevels(lids);
            }
            await reindexPendingLevels(await pendingLevelIdsForArtist(aid));
            break;
          }
          case 'artist_aliases': {
            const aid = num(after?.artistId ?? before?.artistId);
            if (aid == null) return;
            const lids = await getLevelIdsByArtistId(aid);
            if (lids.length) {
              es.scheduleDebouncedArtistReindex(lids);
              await invalidateLevels(lids);
            }
            await reindexPendingLevels(await pendingLevelIdsForArtist(aid));
            break;
          }
          case 'creators': {
            const cid = rowId(before, after);
            if (cid == null) return;
            if (op === 'd') {
              await es.deleteCreatorDocumentById(cid);
              await invalidateCreatorsCache([cid]);
              await fanoutCreatorEmbeddedCaches(cid, { reindexLevels: true });
              await reindexPendingLevels(await pendingLevelIdsForCreator(cid));
              return;
            }
            await es.indexCreator(cid);
            await invalidateCreatorsCache([cid]);
            // Level / reference HTTP caches embed credited creator name, aliases, verification, userId.
            if (creatorCdcAffectsEmbeddedLevelDocs(op, before, after)) {
              await fanoutCreatorEmbeddedCaches(cid, { reindexLevels: true });
            }
            if (op === 'u' && cdcField(before?.name) !== cdcField(after?.name)) {
              const tournamentIds = await getTournamentIdsByCreatorId(cid);
              if (tournamentIds.length) await es.reindexTournaments(tournamentIds);
              await reindexPendingLevels(await pendingLevelIdsForCreator(cid));
            }
            break;
          }
          case 'creator_aliases': {
            const cid = num(after?.creatorId ?? before?.creatorId);
            if (cid == null) return;
            await es.indexCreator(cid);
            await invalidateCreatorsCache([cid]);
            await fanoutCreatorEmbeddedCaches(cid, { reindexLevels: true });
            await reindexPendingLevels(await pendingLevelIdsForCreator(cid));
            break;
          }
          case 'mods': {
            const modId = rowId(before, after);
            if (modId == null) return;
            if (op === 'd') {
              await es.deleteMod(modId);
              await invalidatePublicModsCache();
              return;
            }
            await es.indexMod(modId);
            await invalidatePublicModsCache();
            break;
          }
          case 'mod_assignees': {
            const modId = num(after?.modId ?? before?.modId);
            if (modId != null) {
              await es.indexMod(modId);
              await invalidatePublicModsCache();
            }
            break;
          }
          case 'mod_versions':
          case 'mod_likes':
          case 'mod_tag_assignments': {
            const modId = num(after?.modId ?? before?.modId);
            if (modId != null) {
              await es.indexMod(modId);
              await invalidatePublicModsCache();
            }
            break;
          }
          case 'mod_tags': {
            const tagId = rowId(before, after);
            if (tagId != null) {
              const assignments = await ModTagAssignment.findAll({
                where: {tagId},
                attributes: ['modId'],
              });
              const modIds = [...new Set(assignments.map((row) => row.modId))];
              if (modIds.length) {
                await es.reindexMods(modIds);
                await invalidatePublicModsCache();
              }
            }
            break;
          }
          case 'tournaments': {
            const tournamentId = rowId(before, after);
            if (tournamentId == null) return;
            if (op === 'd') {
              await es.deleteTournament(tournamentId);
              return;
            }
            await es.indexTournament(tournamentId);
            break;
          }
          case 'tournament_series': {
            const seriesId = rowId(before, after);
            if (seriesId == null) return;
            const tournamentIds = await getTournamentIdsBySeriesId(seriesId);
            if (tournamentIds.length) await es.reindexTournaments(tournamentIds);
            break;
          }
          case 'tournament_tiers':
          case 'tournament_placements': {
            const tournamentId = num(after?.tournamentId ?? before?.tournamentId);
            if (tournamentId != null) await es.indexTournament(tournamentId);
            break;
          }
          case 'tournament_placement_credits': {
            const placementId = num(after?.placementId ?? before?.placementId);
            if (placementId == null) return;
            const tournamentId = await getTournamentIdByPlacementId(placementId);
            if (tournamentId != null) await es.indexTournament(tournamentId);
            break;
          }
          case 'teams': {
            const teamId = rowId(before, after);
            if (teamId == null) return;
            if (op === 'd' || cdcField(before?.name) !== cdcField(after?.name)) {
              await reindexPendingLevels(await pendingLevelIdsForTeam(teamId));
            }
            break;
          }
          case 'team_aliases': {
            const teamId = num(after?.teamId ?? before?.teamId);
            if (teamId != null) {
              await reindexPendingLevels(await pendingLevelIdsForTeam(teamId));
            }
            break;
          }
          case 'pass_submissions': {
            const id = rowId(before, after);
            if (id != null) await syncPendingSubmissionDocument('pass', id, { refresh: false });
            break;
          }
          case 'level_submissions': {
            const id = rowId(before, after);
            if (id != null) await syncPendingSubmissionDocument('level', id, { refresh: false });
            break;
          }
          case 'level_submission_creator_requests':
          case 'level_submission_team_requests':
          case 'level_submission_song_requests':
          case 'level_submission_artist_requests': {
            const submissionId = num(after?.submissionId ?? before?.submissionId);
            if (submissionId != null) {
              await syncPendingSubmissionDocument('level', submissionId, { refresh: false });
            }
            break;
          }
          default:
            break;
        }
      },
    });
    cdcProjectorStoppers.push(stop);
  }
  logger.info(`[cdc-projectors] Subscribed ${cdcProjectorStoppers.length} CDC streams`);
}
