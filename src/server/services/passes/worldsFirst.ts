import {Op, literal, type Transaction, type WhereOptions} from 'sequelize';
import Pass from '@/models/passes/Pass.js';
import { logBadgeFailure, signalBadgeDirt, snapshotMissingPasses } from '@/server/services/badges/index.js';

/** Only 1.0x clears qualify for world's first and world's first PP. */
const WORLDS_FIRST_SPEED = 1;

type WorldsFirstFlag = 'isWorldsFirst' | 'isWorldsFirstPP';

/**
 * Earliest non-deleted 1.0x clear whose player is not banned.
 * A ban sets `players.isBanned` before this runs, in the same transaction, so the
 * banned player's clears drop out and the next clear takes the flag.
 */
export function worldsFirstCandidateWhere(levelId: number, perfect: boolean): WhereOptions {
  return {
    levelId,
    isDeleted: false,
    speed: WORLDS_FIRST_SPEED,
    ...(perfect ? {accuracy: 1} : {}),
    playerId: {
      [Op.notIn]: literal('(SELECT `id` FROM `players` WHERE `isBanned` = 1)'),
    },
  };
}

async function findEarliestPass(
  levelId: number,
  perfect: boolean,
  transaction?: Transaction,
): Promise<Pass | null> {
  return Pass.findOne({
    where: worldsFirstCandidateWhere(levelId, perfect),
    attributes: ['id', 'playerId', 'vidUploadTime'],
    order: [['vidUploadTime', 'ASC']],
    transaction,
  });
}

async function moveFlag(
  levelId: number,
  flag: WorldsFirstFlag,
  winnerId: number | null,
  transaction?: Transaction,
): Promise<{passIds: number[]; playerIds: number[]}> {
  const previous = await Pass.findAll({
    attributes: ['id', 'playerId'],
    where: {levelId, [flag]: true},
    raw: true,
    transaction,
  }) as unknown as Array<{id: number; playerId: number}>;
  const previousIds = previous.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
  const previousPlayerIds = previous
    .map((row) => Number(row.playerId))
    .filter((id) => Number.isInteger(id) && id > 0);

  if (winnerId !== null && previousIds.length === 1 && previousIds[0] === winnerId) {
    return {passIds: [], playerIds: previousPlayerIds};
  }

  const touched = new Set<number>(previousIds);
  if (previousIds.length > 0) {
    await Pass.update(
      {[flag]: false},
      {where: {id: {[Op.in]: previousIds}}, transaction},
    );
  }
  if (winnerId !== null) {
    await Pass.update(
      {[flag]: true},
      {where: {id: winnerId}, transaction},
    );
    touched.add(winnerId);
  }
  return {passIds: [...touched], playerIds: previousPlayerIds};
}

async function updateFlag(
  levelId: number,
  flag: WorldsFirstFlag,
  perfect: boolean,
  transaction?: Transaction,
): Promise<{winner: Pass | null; passIds: number[]; playerIds: number[]}> {
  const winner = await findEarliestPass(levelId, perfect, transaction);
  const winnerId = winner ? Number(winner.id) : null;
  const moved = await moveFlag(
    levelId,
    flag,
    winnerId !== null && Number.isInteger(winnerId) && winnerId > 0 ? winnerId : null,
    transaction,
  );
  return {winner, passIds: moved.passIds, playerIds: moved.playerIds};
}

export async function updateWorldsFirstStatus(
  levelId: number,
  transaction?: Transaction,
): Promise<Pass | null> {
  const {winner} = await updateFlag(levelId, 'isWorldsFirst', false, transaction);
  return winner;
}

export async function updateWorldsFirstPPStatus(
  levelId: number,
  transaction?: Transaction,
  playerId?: number,
): Promise<Pass | null> {
  const {winner, playerIds} = await updateFlag(levelId, 'isWorldsFirstPP', true, transaction);
  if (winner) {
    await touchBadgeLevel(levelId, transaction, [playerId, Number(winner.playerId), ...playerIds]);
    return winner;
  }
  await touchBadgeLevel(levelId, transaction, [playerId, ...playerIds]);
  return null;
}

async function touchBadgeLevel(levelId: number, transaction?: Transaction, playerIds: Array<number | null | undefined> = []): Promise<void> {
  try {
    await snapshotMissingPasses(levelId, transaction);
  } catch (error) {
    logBadgeFailure('snapshot', error);
  }
  signalBadgeDirt({
    levels: [levelId],
    players: playerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0),
  }, transaction);
}

/** Pass ids whose world's first or world's first PP flag actually changed. */
export async function updateWorldsFirstFlags(
  levelId: number,
  transaction?: Transaction,
  playerId?: number,
): Promise<number[]> {
  const clear = await updateFlag(levelId, 'isWorldsFirst', false, transaction);
  const pp = await updateFlag(levelId, 'isWorldsFirstPP', true, transaction);
  const fromWorldsFirst = Number(clear.winner?.playerId);
  const badgePlayer = playerId ?? (Number.isInteger(fromWorldsFirst) && fromWorldsFirst > 0 ? fromWorldsFirst : undefined);
  const badgePlayers = [
    badgePlayer,
    Number(clear.winner?.playerId),
    Number(pp.winner?.playerId),
    ...clear.playerIds,
    ...pp.playerIds,
  ];
  await touchBadgeLevel(levelId, transaction, badgePlayers);
  return [...new Set([...clear.passIds, ...pp.passIds])];
}
