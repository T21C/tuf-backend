import {Op, type Transaction} from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import Level from '@/models/levels/Level.js';
import LevelLinkMember from '@/models/levels/LevelLinkMember.js';
import Song from '@/models/songs/Song.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {
  duplicateStateUpdates,
  guessChartLinkDuplicatePasses,
  type ChartLinkDuplicateGuess,
  type ChartLinkPassCandidate,
  type DuplicateGuessOptions,
  type ExistingPoolPassCandidate,
} from '@/misc/utils/pass/chartLinkDuplicateGuess.js';

export type ChartLinkDuplicateApplyResult = {
  markNewPass: boolean;
  markedPassIds: number[];
};

async function loadScoreSubgroupLevelIds(
  levelId: number,
  transaction: Transaction,
): Promise<number[]> {
  const member = await LevelLinkMember.findOne({
    where: {levelId},
    attributes: ['groupId', 'scoreSubgroup'],
    transaction,
  });
  if (!member || member.scoreSubgroup === null) return [];

  const members = await LevelLinkMember.findAll({
    where: {
      groupId: member.groupId,
      scoreSubgroup: member.scoreSubgroup,
    },
    attributes: ['levelId'],
    transaction,
  });
  return members.map((row) => row.levelId);
}

async function loadSongDefaultPoolLevelIds(
  levelId: number,
  transaction: Transaction,
): Promise<number[]> {
  const level = await Level.findByPk(levelId, {
    attributes: ['id', 'songId'],
    transaction,
  });
  if (level?.songId == null) return [];

  const song = await Song.findByPk(level.songId, {
    attributes: ['dedupeClears'],
    transaction,
  });
  if (!song?.dedupeClears) return [];

  const siblings = await Level.findAll({
    where: {
      songId: level.songId,
      isDeleted: false,
      isHidden: false,
    },
    attributes: ['id'],
    transaction,
  });
  const ids = uniquePositiveIds([levelId, ...siblings.map((row) => row.id)]);
  if (ids.length < 2) return [];

  const members = await LevelLinkMember.findAll({
    where: {levelId: {[Op.in]: ids}},
    attributes: ['levelId', 'scoreSubgroup'],
    transaction,
  });
  const explicit = new Set(
    members.filter((row) => row.scoreSubgroup !== null).map((row) => row.levelId),
  );
  if (explicit.has(levelId)) return [];
  return ids.filter((id) => !explicit.has(id));
}

async function guessForLevelPool(
  poolLevelIds: number[],
  params: {
    playerId: number;
    levelId: number;
    scoreV2: number;
    accuracy: number;
    transaction: Transaction;
  },
  options?: DuplicateGuessOptions,
): Promise<ChartLinkDuplicateGuess> {
  if (poolLevelIds.length < 2) {
    return {markNewPass: false, existingPassIds: []};
  }

  const existing = await Pass.findAll({
    where: {
      playerId: params.playerId,
      levelId: {[Op.in]: poolLevelIds},
    },
    attributes: [
      'id',
      'levelId',
      'scoreV2',
      'accuracy',
      'isDuplicate',
      'isDuplicateOverridden',
      'isDeleted',
      'isHidden',
    ],
    transaction: params.transaction,
  });

  const newPass: ChartLinkPassCandidate = {
    id: null,
    levelId: params.levelId,
    scoreV2: params.scoreV2,
    accuracy: params.accuracy,
    isDuplicate: false,
    isDuplicateOverridden: false,
  };

  return guessChartLinkDuplicatePasses(
    [
      ...(poolLevelIds.includes(params.levelId) ? [newPass] : []),
      ...existing
        .filter((row) => !row.isDeleted && !row.isHidden)
        .map((row) => ({
          id: row.id,
          levelId: row.levelId,
          scoreV2: row.scoreV2,
          accuracy: row.accuracy,
          isDuplicate: Boolean(row.isDuplicate),
          isDuplicateOverridden: Boolean(row.isDuplicateOverridden),
        })),
    ],
    options,
  );
}

export async function applyChartLinkDuplicateGuess(params: {
  playerId: number;
  levelId: number;
  scoreV2: number;
  accuracy: number;
  transaction: Transaction;
}): Promise<ChartLinkDuplicateApplyResult> {
  const scorePool = await loadScoreSubgroupLevelIds(params.levelId, params.transaction);
  const guess =
    scorePool.length > 0
      ? await guessForLevelPool(scorePool, params)
      : await guessForLevelPool(
          await loadSongDefaultPoolLevelIds(params.levelId, params.transaction),
          params,
          {exemptPurePerfect: true},
        );

  if (guess.existingPassIds.length > 0) {
    await Pass.update(
      {isDuplicate: true},
      {
        where: {id: {[Op.in]: guess.existingPassIds}},
        transaction: params.transaction,
      },
    );
  }

  return {markNewPass: guess.markNewPass, markedPassIds: guess.existingPassIds};
}

const DUPLICATE_UPDATE_BATCH = 500;

export type SyncExistingPassDuplicatesResult = {
  markedPassIds: number[];
  unmarkedPassIds: number[];
  playerIds: number[];
  scorePools: number;
  songPools: number;
};

function uniquePositiveIds(ids: Iterable<number | null | undefined>): number[] {
  return [...new Set([...ids].filter((id): id is number => id != null && Number.isInteger(id) && id > 0))];
}

function scorePoolsFromMembers(
  members: Array<{levelId: number; groupId: number; scoreSubgroup: number | null}>,
): number[][] {
  const byKey = new Map<string, number[]>();
  for (const row of members) {
    if (row.scoreSubgroup === null) continue;
    const key = `${row.groupId}:${row.scoreSubgroup}`;
    const list = byKey.get(key) ?? [];
    list.push(row.levelId);
    byKey.set(key, list);
  }
  return [...byKey.values()].filter((ids) => ids.length >= 2);
}

async function loadScoreDedupPools(): Promise<number[][]> {
  const members = await LevelLinkMember.findAll({
    where: {scoreSubgroup: {[Op.ne]: null}},
    attributes: ['levelId', 'groupId', 'scoreSubgroup'],
  });
  return scorePoolsFromMembers(members);
}

async function loadScoreDedupPoolsIntersecting(levelIds: number[]): Promise<number[][]> {
  if (levelIds.length === 0) return [];
  const seeds = await LevelLinkMember.findAll({
    where: {
      levelId: {[Op.in]: levelIds},
      scoreSubgroup: {[Op.ne]: null},
    },
    attributes: ['groupId', 'scoreSubgroup'],
  });
  const pairs = new Map<string, {groupId: number; scoreSubgroup: number}>();
  for (const row of seeds) {
    if (row.scoreSubgroup === null) continue;
    pairs.set(`${row.groupId}:${row.scoreSubgroup}`, {
      groupId: row.groupId,
      scoreSubgroup: row.scoreSubgroup,
    });
  }
  if (pairs.size === 0) return [];
  const members = await LevelLinkMember.findAll({
    where: {[Op.or]: [...pairs.values()]},
    attributes: ['levelId', 'groupId', 'scoreSubgroup'],
  });
  return scorePoolsFromMembers(members);
}

function songPoolsFromLevels(
  levels: Array<{id: number; songId: number | null}>,
  members: Array<{levelId: number; scoreSubgroup: number | null}>,
): number[][] {
  const explicit = new Set(
    members.filter((row) => row.scoreSubgroup !== null).map((row) => row.levelId),
  );
  const bySong = new Map<number, number[]>();
  for (const level of levels) {
    if (level.songId == null || explicit.has(level.id)) continue;
    const list = bySong.get(level.songId) ?? [];
    list.push(level.id);
    bySong.set(level.songId, list);
  }
  return [...bySong.values()].filter((ids) => ids.length >= 2);
}

async function loadSongDedupPoolsForSongIds(songIds: Iterable<number | null | undefined>): Promise<number[][]> {
  const ids = uniquePositiveIds(songIds);
  if (ids.length === 0) return [];
  const songs = await Song.findAll({
    where: {id: {[Op.in]: ids}, dedupeClears: true},
    attributes: ['id'],
  });
  const flagged = uniquePositiveIds(songs.map((row) => row.id));
  if (flagged.length === 0) return [];

  const levels = await Level.findAll({
    where: {
      songId: {[Op.in]: flagged},
      isDeleted: false,
      isHidden: false,
    },
    attributes: ['id', 'songId'],
  });
  const levelIds = uniquePositiveIds(levels.map((row) => row.id));
  if (levelIds.length === 0) return [];

  const members = await LevelLinkMember.findAll({
    where: {levelId: {[Op.in]: levelIds}},
    attributes: ['levelId', 'scoreSubgroup'],
  });
  return songPoolsFromLevels(levels, members);
}

async function loadSongDedupPools(): Promise<number[][]> {
  const songs = await Song.findAll({
    where: {dedupeClears: true},
    attributes: ['id'],
  });
  return loadSongDedupPoolsForSongIds(songs.map((row) => row.id));
}

async function loadSongDedupPoolsIntersecting(levelIds: number[]): Promise<number[][]> {
  if (levelIds.length === 0) return [];
  const levels = await Level.findAll({
    where: {id: {[Op.in]: levelIds}},
    attributes: ['songId'],
  });
  return loadSongDedupPoolsForSongIds(levels.map((row) => row.songId));
}

function toExistingPoolPass(row: Pass): ExistingPoolPassCandidate {
  return {
    id: row.id,
    playerId: row.playerId,
    levelId: row.levelId,
    scoreV2: row.scoreV2,
    accuracy: row.accuracy,
    isDuplicate: Boolean(row.isDuplicate),
    isDuplicateOverridden: Boolean(row.isDuplicateOverridden),
  };
}

async function updateDuplicateFlag(ids: number[], isDuplicate: boolean): Promise<void> {
  for (let i = 0; i < ids.length; i += DUPLICATE_UPDATE_BATCH) {
    const chunk = ids.slice(i, i + DUPLICATE_UPDATE_BATCH);
    await Pass.update(
      {isDuplicate},
      {
        where: {
          id: {[Op.in]: chunk},
          isDuplicateOverridden: false,
        },
      },
    );
  }
}

async function levelIdsWithDuplicateFlags(playerId?: number): Promise<number[]> {
  const where: Record<string, unknown> = {
    isDuplicate: true,
    isDeleted: false,
    isHidden: false,
  };
  if (playerId !== undefined && playerId !== null) where.playerId = playerId;
  const rows = await Pass.findAll({
    where,
    attributes: ['levelId'],
  });
  return uniquePositiveIds(rows.map((row) => row.levelId));
}

/** Recompute isDuplicate from explicit Ranked pools, then song-default pools when the song flag is on. */
export async function syncExistingPassDuplicateGuesses(options: {
  levelIds?: number[];
  playerId?: number;
  dryRun?: boolean;
} = {}): Promise<SyncExistingPassDuplicatesResult> {
  const requestedLevelIds = uniquePositiveIds(options.levelIds ?? []);
  const [scorePools, songPools] =
    requestedLevelIds.length > 0
      ? await Promise.all([
          loadScoreDedupPoolsIntersecting(requestedLevelIds),
          loadSongDedupPoolsIntersecting(requestedLevelIds),
        ])
      : await Promise.all([loadScoreDedupPools(), loadSongDedupPools()]);

  let scopedLevelIds = uniquePositiveIds([
    ...scorePools.flat(),
    ...songPools.flat(),
    ...requestedLevelIds,
  ]);
  if (requestedLevelIds.length === 0) {
    scopedLevelIds = uniquePositiveIds([
      ...scopedLevelIds,
      ...(await levelIdsWithDuplicateFlags(options.playerId)),
    ]);
  }

  const empty: SyncExistingPassDuplicatesResult = {
    markedPassIds: [],
    unmarkedPassIds: [],
    playerIds: [],
    scorePools: scorePools.length,
    songPools: songPools.length,
  };
  if (scopedLevelIds.length === 0) return empty;

  const passWhere: Record<string, unknown> = {
    levelId: {[Op.in]: scopedLevelIds},
    isDeleted: false,
    isHidden: false,
  };
  if (options.playerId !== undefined && options.playerId !== null) {
    passWhere.playerId = options.playerId;
  }
  const rows = await Pass.findAll({
    where: passWhere,
    attributes: [
      'id',
      'playerId',
      'levelId',
      'scoreV2',
      'accuracy',
      'isDuplicate',
      'isDuplicateOverridden',
    ],
  });
  const poolPasses = rows.map(toExistingPoolPass);
  const scopedSet = new Set(scopedLevelIds);
  const scopedPasses = poolPasses.filter((pass) => scopedSet.has(pass.levelId));
  const {markIds, unmarkIds} = duplicateStateUpdates({
    poolGroups: scorePools,
    songPoolGroups: songPools,
    poolPasses,
    scopedPasses,
  });

  if (!options.dryRun) {
    await updateDuplicateFlag(markIds, true);
    await updateDuplicateFlag(unmarkIds, false);
  }

  const changed = new Set([...markIds, ...unmarkIds]);
  const playerIds: number[] = [];
  const seenPlayers = new Set<number>();
  for (const pass of scopedPasses) {
    if (pass.id === null || !changed.has(pass.id) || seenPlayers.has(pass.playerId)) continue;
    seenPlayers.add(pass.playerId);
    playerIds.push(pass.playerId);
  }

  return {
    markedPassIds: markIds,
    unmarkedPassIds: unmarkIds,
    playerIds,
    scorePools: scorePools.length,
    songPools: songPools.length,
  };
}

export async function resyncScorePassDuplicates(levelIds: Iterable<number>): Promise<void> {
  const ids = uniquePositiveIds(levelIds);
  if (ids.length === 0) return;
  const result = await syncExistingPassDuplicateGuesses({levelIds: ids});
  const passIds = uniquePositiveIds([...result.markedPassIds, ...result.unmarkedPassIds]);
  if (passIds.length === 0) return;
  await reindexChartLinkDuplicateChanges(result.playerIds, passIds);
}

export async function resyncSongPassDuplicates(
  songIds: Iterable<number | null | undefined>,
  extraLevelIds: Iterable<number> = [],
): Promise<void> {
  const ids = uniquePositiveIds(songIds);
  const extra = uniquePositiveIds(extraLevelIds);
  if (ids.length === 0 && extra.length === 0) return;
  const levels =
    ids.length === 0
      ? []
      : await Level.findAll({
          where: {songId: {[Op.in]: ids}},
          attributes: ['id'],
        });
  await resyncScorePassDuplicates([...levels.map((row) => row.id), ...extra]);
}

export async function reindexChartLinkDuplicateChanges(
  playerId: number | number[] | null,
  passIds: number[],
): Promise<void> {
  const elasticsearchService = ElasticsearchService.getInstance();
  const uniquePassIds = [...new Set(passIds)].filter((id) => Number.isFinite(id) && id > 0);
  const uniquePlayerIds = (Array.isArray(playerId) ? playerId : [playerId]).filter(
    (id): id is number => id !== null && id !== undefined && Number.isFinite(id) && id > 0,
  );
  try {
    if (uniquePassIds.length > 0) {
      await elasticsearchService.reindexPasses(uniquePassIds);
    }
    if (uniquePlayerIds.length > 0) {
      await elasticsearchService.reindexPlayers(uniquePlayerIds);
    }
  } catch (error) {
    logger.warn('Failed to reindex after score-subgroup duplicate guess', {
      playerId: uniquePlayerIds,
      passIds: uniquePassIds,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
