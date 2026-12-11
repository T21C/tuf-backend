import {Op, type Transaction} from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import Level from '@/models/levels/Level.js';
import LevelLinkMember from '@/models/levels/LevelLinkMember.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {
  duplicateStateUpdates,
  guessChartLinkDuplicatePasses,
  levelJoinsSongPassDedupPool,
  mergeDuplicateGuesses,
  songPassDedupPoolLevelIds,
  type ChartLinkDuplicateGuess,
  type ChartLinkPassCandidate,
  type ExistingPoolPassCandidate,
  type SongPassDedupLevel,
} from '@/misc/utils/pass/chartLinkDuplicateGuess.js';

export type ChartLinkDuplicateApplyResult = {
  markNewPass: boolean;
  markedPassIds: number[];
};

function toSongPassDedupLevel(row: Level): SongPassDedupLevel {
  return {
    id: row.id,
    songId: row.songId,
    songPassDedupDisabled: Boolean(row.songPassDedupDisabled),
    isDeleted: Boolean(row.isDeleted),
  };
}

async function loadChartSubgroupLevelIds(
  levelId: number,
  transaction: Transaction,
): Promise<number[]> {
  const member = await LevelLinkMember.findOne({
    where: {levelId},
    attributes: ['groupId', 'chartSubgroup'],
    transaction,
  });
  if (!member || member.chartSubgroup == null) return [];

  const members = await LevelLinkMember.findAll({
    where: {
      groupId: member.groupId,
      chartSubgroup: member.chartSubgroup,
    },
    attributes: ['levelId'],
    transaction,
  });
  return members.map((row) => row.levelId);
}

async function loadSongDedupLevelIds(
  levelId: number,
  transaction: Transaction,
): Promise<number[]> {
  const subject = await Level.findByPk(levelId, {
    attributes: ['id', 'songId', 'songPassDedupDisabled', 'isDeleted'],
    transaction,
  });
  if (!subject) return [];

  const subjectRow = toSongPassDedupLevel(subject);
  if (!levelJoinsSongPassDedupPool(subjectRow)) return [];

  const candidates = await Level.findAll({
    where: {songId: subject.songId},
    attributes: ['id', 'songId', 'songPassDedupDisabled', 'isDeleted'],
    transaction,
  });
  return songPassDedupPoolLevelIds(subjectRow, candidates.map(toSongPassDedupLevel));
}

async function guessForLevelPool(
  poolLevelIds: number[],
  params: {
    playerId: number;
    levelId: number;
    scoreV2: number;
    accuracy: number;
    transaction: Transaction;
    exemptPurePerfect?: boolean;
  },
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
    {exemptPurePerfect: params.exemptPurePerfect},
  );
}

export async function applyChartLinkDuplicateGuess(params: {
  playerId: number;
  levelId: number;
  scoreV2: number;
  accuracy: number;
  transaction: Transaction;
}): Promise<ChartLinkDuplicateApplyResult> {
  const [chartPoolLevelIds, songPoolLevelIds] = await Promise.all([
    loadChartSubgroupLevelIds(params.levelId, params.transaction),
    loadSongDedupLevelIds(params.levelId, params.transaction),
  ]);

  const chartGuess = await guessForLevelPool(chartPoolLevelIds, params);
  const songGuess = await guessForLevelPool(songPoolLevelIds, {
    ...params,
    exemptPurePerfect: true,
  });
  const guess = mergeDuplicateGuesses(chartGuess, songGuess);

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
  songPools: number;
  chartPools: number;
};

function uniquePositiveIds(ids: Iterable<number>): number[] {
  return [...new Set([...ids].filter((id) => Number.isInteger(id) && id > 0))];
}

function songPoolsFromLevels(levels: Level[]): number[][] {
  const bySong = new Map<number, number[]>();
  for (const row of levels) {
    if (!levelJoinsSongPassDedupPool(toSongPassDedupLevel(row))) continue;
    const sid = Number(row.songId);
    const list = bySong.get(sid) ?? [];
    list.push(row.id);
    bySong.set(sid, list);
  }
  return [...bySong.values()].filter((ids) => ids.length >= 2);
}

function chartPoolsFromMembers(
  members: Array<{levelId: number; groupId: number; chartSubgroup: number | null}>,
): number[][] {
  const byKey = new Map<string, number[]>();
  for (const row of members) {
    if (row.chartSubgroup == null) continue;
    const key = `${row.groupId}:${row.chartSubgroup}`;
    const list = byKey.get(key) ?? [];
    list.push(row.levelId);
    byKey.set(key, list);
  }
  return [...byKey.values()].filter((ids) => ids.length >= 2);
}

async function loadChartDedupPools(): Promise<number[][]> {
  const members = await LevelLinkMember.findAll({
    where: {chartSubgroup: {[Op.ne]: null}},
    attributes: ['levelId', 'groupId', 'chartSubgroup'],
  });
  return chartPoolsFromMembers(members);
}

async function loadChartDedupPoolsIntersecting(levelIds: number[]): Promise<number[][]> {
  if (levelIds.length === 0) return [];
  const seeds = await LevelLinkMember.findAll({
    where: {
      levelId: {[Op.in]: levelIds},
      chartSubgroup: {[Op.ne]: null},
    },
    attributes: ['groupId', 'chartSubgroup'],
  });
  const pairs = new Map<string, {groupId: number; chartSubgroup: number}>();
  for (const row of seeds) {
    if (row.chartSubgroup == null) continue;
    pairs.set(`${row.groupId}:${row.chartSubgroup}`, {
      groupId: row.groupId,
      chartSubgroup: row.chartSubgroup,
    });
  }
  if (pairs.size === 0) return [];
  const members = await LevelLinkMember.findAll({
    where: {[Op.or]: [...pairs.values()]},
    attributes: ['levelId', 'groupId', 'chartSubgroup'],
  });
  return chartPoolsFromMembers(members);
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

/** Recompute isDuplicate for existing clears. Opted-out song levels are unmarked unless a chart link still applies. */
export async function syncExistingPassDuplicateGuesses(options: {
  songId?: number;
  playerId?: number;
  includeChartLinks?: boolean;
  dryRun?: boolean;
} = {}): Promise<SyncExistingPassDuplicatesResult> {
  const includeAllChartLinks = options.includeChartLinks ?? options.songId == null;
  const songLevels = await Level.findAll({
    where: {
      isDeleted: false,
      songId: options.songId != null ? options.songId : {[Op.ne]: null},
    },
    attributes: ['id', 'songId', 'songPassDedupDisabled', 'isDeleted'],
  });
  const songPools = songPoolsFromLevels(songLevels);
  let scopedLevelIds = uniquePositiveIds(
    options.songId != null
      ? songLevels.map((row) => row.id)
      : [
          ...songPools.flat(),
          ...songLevels.filter((row) => Boolean(row.songPassDedupDisabled)).map((row) => row.id),
        ],
  );

  const chartPools = includeAllChartLinks
    ? await loadChartDedupPools()
    : await loadChartDedupPoolsIntersecting(scopedLevelIds);
  if (includeAllChartLinks) {
    scopedLevelIds = uniquePositiveIds([...scopedLevelIds, ...chartPools.flat()]);
  }
  const guessLevelIds = uniquePositiveIds([
    ...songPools.flat(),
    ...chartPools.flat(),
    ...scopedLevelIds,
  ]);

  const empty: SyncExistingPassDuplicatesResult = {
    markedPassIds: [],
    unmarkedPassIds: [],
    playerIds: [],
    songPools: songPools.length,
    chartPools: chartPools.length,
  };
  if (guessLevelIds.length === 0) return empty;

  const passWhere: Record<string, unknown> = {
    levelId: {[Op.in]: guessLevelIds},
    isDeleted: false,
    isHidden: false,
  };
  if (options.playerId != null) passWhere.playerId = options.playerId;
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
    songPoolGroups: songPools,
    chartPoolGroups: chartPools,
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
    if (pass.id == null || !changed.has(pass.id) || seenPlayers.has(pass.playerId)) continue;
    seenPlayers.add(pass.playerId);
    playerIds.push(pass.playerId);
  }

  return {
    markedPassIds: markIds,
    unmarkedPassIds: unmarkIds,
    playerIds,
    songPools: songPools.length,
    chartPools: chartPools.length,
  };
}

export async function resyncSongPassDuplicates(songIds: Iterable<number>): Promise<void> {
  const uniqueSongIds = uniquePositiveIds(songIds);
  const markedPassIds: number[] = [];
  const unmarkedPassIds: number[] = [];
  const playerIds: number[] = [];
  for (const songId of uniqueSongIds) {
    const result = await syncExistingPassDuplicateGuesses({
      songId,
      includeChartLinks: false,
    });
    markedPassIds.push(...result.markedPassIds);
    unmarkedPassIds.push(...result.unmarkedPassIds);
    playerIds.push(...result.playerIds);
  }
  const passIds = uniquePositiveIds([...markedPassIds, ...unmarkedPassIds]);
  if (passIds.length === 0) return;
  await reindexChartLinkDuplicateChanges(playerIds, passIds);
}

export async function reindexChartLinkDuplicateChanges(
  playerId: number | number[] | null,
  passIds: number[],
): Promise<void> {
  const elasticsearchService = ElasticsearchService.getInstance();
  const uniquePassIds = [...new Set(passIds)].filter((id) => Number.isFinite(id) && id > 0);
  const uniquePlayerIds = (Array.isArray(playerId) ? playerId : [playerId]).filter(
    (id): id is number => id != null && Number.isFinite(id) && id > 0,
  );
  try {
    if (uniquePassIds.length > 0) {
      await elasticsearchService.reindexPasses(uniquePassIds);
    }
    if (uniquePlayerIds.length > 0) {
      await elasticsearchService.reindexPlayers(uniquePlayerIds);
    }
  } catch (error) {
    logger.warn('Failed to reindex after chart-link duplicate guess', {
      playerId: uniquePlayerIds,
      passIds: uniquePassIds,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
