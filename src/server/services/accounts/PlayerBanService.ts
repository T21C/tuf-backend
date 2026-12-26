import {Op, Transaction} from 'sequelize';
import sequelize from '@/config/db.js';
import {permissionFlags} from '@/config/constants.js';
import {setUserPermissionAndSave} from '@/misc/utils/auth/permissionUtils.js';
import {safeTransactionRollback} from '@/misc/utils/Utility.js';
import {CacheInvalidation} from '@/server/middleware/cache.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import {logger} from '@/server/services/core/LoggerService.js';
import Pass from '@/models/passes/Pass.js';
import Player from '@/models/players/Player.js';
import User from '@/models/auth/User.js';
import PlayerSanction from '@/models/rules/PlayerSanction.js';
import {PlayerBanError} from '@/server/services/accounts/playerBanUtils.js';

export {
  BAN_DURATION_MAX,
  BAN_DURATION_MIN,
  BAN_DURATION_UNITS,
  BAN_EXPIRY_UNITS,
  BAN_FOREVER_UNIT,
  computeBannedUntil,
  isAdminBanActive,
  isBanCurrentlyActive,
  isBannedUntilExpired,
  isForeverBanUnit,
  isPermissionBanActive,
  parseBanDuration,
  PlayerBanError,
  resolveBannedUntil,
} from '@/server/services/accounts/playerBanUtils.js';
export type {BanDurationInput, BanDurationUnit} from '@/server/services/accounts/playerBanUtils.js';

const pendingWorldsFirstPassIds = new WeakMap<Player, number[]>();

function rememberWorldsFirstPassIds(player: Player, passIds: number[]): void {
  if (passIds.length === 0) return;
  const current = pendingWorldsFirstPassIds.get(player) ?? [];
  pendingWorldsFirstPassIds.set(player, [...new Set([...current, ...passIds])]);
}

function takeWorldsFirstPassIds(player: Player): number[] {
  const passIds = pendingWorldsFirstPassIds.get(player) ?? [];
  pendingWorldsFirstPassIds.delete(player);
  return passIds;
}

/**
 * Move world's first and world's first PP off this player's clears when they are
 * banned, or restore them when the ban ends. Must run after `isBanned` is written
 * and on the same transaction so the flag query sees the new ban state.
 */
export async function reassignPlayerWorldsFirstPasses(
  playerId: number,
  transaction?: Transaction,
): Promise<number[]> {
  const affectedLevels = await Pass.findAll({
    where: {
      playerId,
      isDeleted: false,
    },
    attributes: ['levelId'],
    group: ['levelId'],
    transaction,
  });

  const levelIds = new Set<number>();
  const wfLevels = await Pass.findAll({
    where: {playerId, isWorldsFirst: true},
    attributes: ['levelId'],
    group: ['levelId'],
    transaction,
  });
  const wfppLevels = await Pass.findAll({
    where: {playerId, isWorldsFirstPP: true},
    attributes: ['levelId'],
    group: ['levelId'],
    transaction,
  });
  for (const row of [...affectedLevels, ...wfLevels, ...wfppLevels]) {
    levelIds.add(row.levelId);
  }

  // Lazy import: worldsFirst pulls in badge snapshotting. passes/index also mounts
  // search routes that construct PlayerStatsService at module load.
  const {updateWorldsFirstFlags} = await import('@/server/services/passes/worldsFirst.js');
  const touched = new Set<number>();
  for (const levelId of levelIds) {
    const passIds = await updateWorldsFirstFlags(levelId, transaction, playerId);
    for (const id of passIds) touched.add(id);
  }
  return [...touched];
}

/** Reindex clears whose world's first flags changed, and drop cached level pass lists. */
export async function reindexPassesForWorldsFirstChange(passIds: number[]): Promise<void> {
  const ids = [...new Set(passIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return;
  try {
    const rows = await Pass.findAll({
      attributes: ['levelId'],
      where: {id: {[Op.in]: ids}},
      raw: true,
    }) as unknown as Array<{levelId: number}>;
    const levelIds = [...new Set(rows.map((row) => Number(row.levelId)).filter((id) => Number.isInteger(id) && id > 0))];
    await ElasticsearchService.getInstance().reindexPasses(ids);
    if (levelIds.length > 0) {
      await CacheInvalidation.invalidateTags([
        'Passes',
        'levels:all',
        ...levelIds.map((id) => `level:${id}`),
      ]);
    }
  } catch (err) {
    logger.warn('Failed to refresh passes after a worlds-first change', err);
  }
}

export async function refreshWorldsFirstSearch(playerId: number, passIds: number[]): Promise<void> {
  await reindexPassesForWorldsFirstChange(passIds);
  await reindexBanSideEffects(playerId);
}

async function reindexBanSideEffects(playerId: number): Promise<void> {
  const elasticsearchService = ElasticsearchService.getInstance();
  await elasticsearchService.reindexPlayers([playerId]);
  try {
    const affectedPlayerIds = await Pass.findAll({
      attributes: ['playerId'],
      where: {
        levelId: {
          [Op.in]: (
            await Pass.findAll({
              attributes: ['levelId'],
              where: {playerId},
              raw: true,
            })
          )
            .map((p) => p.levelId)
            .filter(Boolean),
        },
        playerId: {[Op.ne]: playerId},
      },
      raw: true,
    });
    const otherIds = Array.from(
      new Set(affectedPlayerIds.map((p) => p.playerId).filter((x): x is number => !!x)),
    );
    if (otherIds.length > 0) {
      await elasticsearchService.reindexPlayers(otherIds);
    }
  } catch (err) {
    logger.warn('Failed to reindex players affected by ban worlds-first shift', err);
  }
}

export type SetPlayerBanStatusInput =
  | {isBanned: false}
  | {isBanned: true; bannedUntil: Date | null};

export type SanctionCloseReason = 'expired' | 'manual' | 'appeal' | 'superseded' | 'pardon' | 'request_pardon';

export type SetPlayerBanOptions = {
  transaction?: Transaction;
  sanctionCloseReason?: SanctionCloseReason;
  /** Manual staff bans record a sanction. Rule enforcement passes false. */
  recordManualSanction?: boolean;
  actorId?: string | null;
};

export async function finalizePlayerBanSideEffects(player: Player): Promise<void> {
  if (player.user) {
    await CacheInvalidation.invalidateUser(player.user.id);
  }
  await refreshWorldsFirstSearch(player.id, takeWorldsFirstPassIds(player));
}

export type SetRerateRequestBanInput =
  | {banned: false}
  | {banned: true; bannedUntil: Date | null};

export async function setRerateRequestBanStatus(
  playerId: number,
  input: SetRerateRequestBanInput,
): Promise<Player> {
  let transaction: Transaction | undefined;
  try {
    transaction = await sequelize.transaction();
    const player = await Player.findByPk(playerId, {
      transaction,
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'playerId', 'nickname', 'username', 'permissionFlags', 'permissionVersion'],
        },
      ],
    });
    if (!player) {
      throw new PlayerBanError(404, 'Player not found');
    }
    const bannedUntil = input.banned ? input.bannedUntil : null;
    await player.update({rerateRequestBannedUntil: bannedUntil}, {transaction});
    if (player.user) {
      await setUserPermissionAndSave(
        player.user,
        permissionFlags.RERATE_REQUEST_BANNED,
        input.banned,
        transaction,
      );
    }
    await transaction.commit();
    transaction = undefined;
    if (player.user) {
      await CacheInvalidation.invalidateUser(player.user.id);
    }
    return player;
  } catch (error) {
    await safeTransactionRollback(transaction);
    throw error;
  }
}

export async function setPlayerBanStatus(
  playerId: number,
  input: SetPlayerBanStatusInput,
  externalTransaction?: Transaction,
  options?: SetPlayerBanOptions,
): Promise<Player> {
  const transaction = externalTransaction ?? options?.transaction ?? await sequelize.transaction();
  const ownsTransaction = !externalTransaction && !options?.transaction;
  const recordManual = externalTransaction || options?.transaction
    ? options?.recordManualSanction === true
    : options?.recordManualSanction !== false;
  try {
    const player = await Player.findByPk(playerId, {
      transaction,
      include: [
        {
          model: User,
          as: 'user',
          attributes: [
            'id',
            'playerId',
            'nickname',
            'avatarUrl',
            'username',
            'permissionFlags',
            'permissionVersion',
          ],
        },
      ],
    });
    if (!player) {
      throw new PlayerBanError(404, 'Player not found');
    }

    const isBanned = input.isBanned;
    const bannedUntil = isBanned ? input.bannedUntil : null;
    const now = new Date();

    if (!isBanned || recordManual) {
      await PlayerSanction.update(
        {closedAt: now, closeReason: options?.sanctionCloseReason ?? 'manual'},
        {where: {playerId, closedAt: null}, transaction},
      );
    }
    if (isBanned && recordManual) {
      await PlayerSanction.create({
        playerId,
        kind: 'manual',
        startsAt: now,
        endsAt: bannedUntil,
        appealEligible: bannedUntil == null,
        createdBy: options?.actorId ?? null,
      }, {transaction});
    }

    await player.update({isBanned, bannedUntil}, {transaction});
    if (player.user) {
      await setUserPermissionAndSave(player.user, permissionFlags.BANNED, isBanned, transaction);
    }
    const shiftedPassIds = await reassignPlayerWorldsFirstPasses(player.id, transaction);
    rememberWorldsFirstPassIds(player, shiftedPassIds);
    if (ownsTransaction) {
      await transaction.commit();
      await finalizePlayerBanSideEffects(player);
    }

    return player;
  } catch (error) {
    if (ownsTransaction) await safeTransactionRollback(transaction);
    throw error;
  }
}
