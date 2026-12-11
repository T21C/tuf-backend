import {Op, type Transaction} from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import LevelLinkMember from '@/models/levels/LevelLinkMember.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {
  duplicateStateUpdates,
  guessChartLinkDuplicatePasses,
  type ChartLinkDuplicateGuess,
  type ChartLinkPassCandidate,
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

async function guessForLevelPool(
  poolLevelIds: number[],
  params: {
    playerId: number;
    levelId: number;
    scoreV2: number;
    accuracy: number;
    transaction: Transaction;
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

  return guessChartLinkDuplicatePasses([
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
  ]);
}

export async function applyChartLinkDuplicateGuess(params: {
  playerId: number;
  levelId: number;
  scoreV2: number;
  accuracy: number;
  transaction: Transaction;
}): Promise<ChartLinkDuplicateApplyResult> {
  const poolLevelIds = await loadScoreSubgroupLevelIds(params.levelId, params.transaction);
  const guess = await guessForLevelPool(poolLevelIds, params);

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
};

function uniquePositiveIds(ids: Iterable<number>): number[] {
  return [...new Set([...ids].filter((id) => Number.isInteger(id) && id > 0))];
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

/** Recompute isDuplicate from score-subgroup pools. Song auto-dedupe is not applied. */
export async function syncExistingPassDuplicateGuesses(options: {
  levelIds?: number[];
  playerId?: number;
  dryRun?: boolean;
} = {}): Promise<SyncExistingPassDuplicatesResult> {
  const requestedLevelIds = uniquePositiveIds(options.levelIds ?? []);
  const scorePools =
    requestedLevelIds.length > 0
      ? await loadScoreDedupPoolsIntersecting(requestedLevelIds)
      : await loadScoreDedupPools();

  let scopedLevelIds = uniquePositiveIds([...scorePools.flat(), ...requestedLevelIds]);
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
