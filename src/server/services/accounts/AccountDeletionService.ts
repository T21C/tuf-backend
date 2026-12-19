import sequelize from '@/config/db.js';
import User from '@/models/auth/User.js';
import Player from '@/models/players/Player.js';
import Pass from '@/models/passes/Pass.js';
import { Op } from 'sequelize';
import Creator from '@/models/credits/Creator.js';
import Artist from '@/models/artists/Artist.js';
import cdnService from '@/server/services/core/CdnService.js';
import { logger } from '@/server/services/core/LoggerService.js';
import { permissionFlags } from '@/config/constants.js';
import { hasFlag, setUserPermissionAndSave } from '@/misc/utils/auth/permissionUtils.js';
import { safeTransactionRollback } from '@/misc/utils/Utility.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import { CacheInvalidation } from '@/server/middleware/cache.js';
import { CreatorProfileDeletionService } from '@/server/services/accounts/CreatorProfileDeletionService.js';
import { handleAccountDeletePieces } from '@/server/services/profileCustomization/ProfileCustomizationService.js';
import { securityNotificationService } from '@/server/services/accounts/SecurityNotificationService.js';
import {
  reassignPlayerWorldsFirstPasses,
  refreshWorldsFirstSearch,
  reindexPassesForWorldsFirstChange,
} from '@/server/services/accounts/PlayerBanService.js';

const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;

export class AccountDeletionService {
  private static instance: AccountDeletionService;

  private async cleanupExternalUserContent(input: {
    userId: string;
    avatarId?: string | null;
  }): Promise<void> {
    await this.cleanupCdnUserContent(input);
  }

  /**
   * DB CASCADE removes passes without Sequelize per-row hooks; sync Elasticsearch + HTTP cache.
   */
  private async syncSearchAndCacheAfterHardDelete(input: {
    userId: string;
    playerId?: number | null;
    passIds: number[];
    levelIds: number[];
  }): Promise<void> {
    const es = ElasticsearchService.getInstance();
    try {
      if (input.passIds.length > 0) {
        await es.bulkDeletePassDocumentsFromIndex(input.passIds);
      }
      if (input.levelIds.length > 0) {
        await es.reindexLevels(input.levelIds);
      }
      if (input.playerId != null) {
        await es.deletePlayerDocumentById(input.playerId);
      }
      // Reindex other players who had passes on the affected levels (worlds-first shifts)
      if (input.levelIds.length > 0) {
        try {
          const otherPasses = await Pass.findAll({
            attributes: ['playerId'],
            where: {
              levelId: { [Op.in]: input.levelIds },
              ...(input.playerId != null ? { playerId: { [Op.ne]: input.playerId } } : {}),
            },
            raw: true,
          });
          const otherPlayerIds = Array.from(
            new Set(otherPasses.map((p) => p.playerId).filter((x): x is number => !!x)),
          );
          if (otherPlayerIds.length > 0) {
            await es.reindexPlayers(otherPlayerIds);
          }
        } catch (innerErr) {
          logger.warn('[AccountDeletion] Failed to reindex worlds-first affected players', {
            userId: input.userId,
            message: innerErr instanceof Error ? innerErr.message : String(innerErr),
          });
        }
      }
    } catch (err) {
      logger.error('[AccountDeletion] Elasticsearch sync after hard delete failed', {
        userId: input.userId,
        message: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      const tags = new Set<string>([
        'Passes',
        'Profile',
        'levels:all',
        `user:${input.userId}`,
      ]);
      for (const id of input.levelIds) {
        tags.add(`level:${id}`);
      }
      await CacheInvalidation.invalidateTags([...tags]);
    } catch (cacheErr) {
      logger.warn('[AccountDeletion] Cache invalidation after hard delete failed', {
        userId: input.userId,
        message: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
      });
    }
  }

  private async cleanupCdnUserContent(input: {
    userId: string;
    avatarId?: string | null;
  }): Promise<void> {
    const avatarId = input.avatarId ?? null;
    if (!avatarId) return;

    try {
      if (await cdnService.checkFileExists(avatarId)) {
        logger.debug('[AccountDeletion] Deleting avatar from CDN', {
          userId: input.userId,
          avatarId,
        });
        await cdnService.deleteFile(avatarId);
      }
    } catch (cdnErr) {
      logger.warn('[AccountDeletion] CDN cleanup failed', {
        userId: input.userId,
        avatarId,
        message: cdnErr instanceof Error ? cdnErr.message : String(cdnErr),
      });
    }
  }

  public static getInstance(): AccountDeletionService {
    if (!AccountDeletionService.instance) {
      AccountDeletionService.instance = new AccountDeletionService();
    }
    return AccountDeletionService.instance;
  }

  /**
   * Schedule deletion with 3-day grace period.
   * - Snapshots permission flags once (for safe restore)
   * - Bans player (leaderboard hidden) and sets BANNED permission flag
   */
  public async scheduleDeletion(
    userId: string,
    options?: { deletionIncludeCreator?: boolean },
  ): Promise<{
    deletionScheduledAt: Date;
    deletionExecuteAt: Date;
  }> {
    let transaction: any;

    try {
      transaction = await sequelize.transaction();
      const user = await User.findByPk(userId, { transaction });
      if (!user) {
        throw new Error('User not found');
      }

      const wantCreator = Boolean(options?.deletionIncludeCreator);
      if (wantCreator && (user.creatorId == null || user.creatorId <= 0)) {
        throw new Error('No linked creator profile to include in deletion');
      }

      const now = new Date();
      const executeAt = new Date(now.getTime() + GRACE_PERIOD_MS);

      // Snapshot original permission flags only the first time we schedule.
      const snapshot =
        user.deletionSnapshotPermissionFlags ?? (user.permissionFlags as any);

      await user.update(
        {
          deletionScheduledAt: user.deletionScheduledAt ?? now,
          deletionExecuteAt: executeAt,
          deletionSnapshotPermissionFlags: snapshot,
          deletionIncludeCreator: wantCreator,
        },
        { transaction },
      );

      // Ban player immediately so they disappear from leaderboard.
      let shiftedPassIds: number[] = [];
      const player = await Player.findByPk(user.playerId, { transaction });
      if (player) {
        await player.update({ isBanned: true }, { transaction });
        shiftedPassIds = await reassignPlayerWorldsFirstPasses(player.id, transaction);
      }

      await setUserPermissionAndSave(user, permissionFlags.BANNED, true, transaction);

      const playerIdForEs = user.playerId ?? null;

      await transaction.commit();

      try {
        await CacheInvalidation.invalidateTags(['Passes', 'Profile', `user:${userId}`]);
      } catch (cacheErr) {
        logger.warn('[AccountDeletion] Cache invalidation after schedule failed', {
          userId,
          message: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
        });
      }

      if (playerIdForEs !== null) {
        if (shiftedPassIds.length > 0) {
          try {
            await refreshWorldsFirstSearch(playerIdForEs, shiftedPassIds);
          } catch (esErr) {
            logger.warn('[AccountDeletion] Failed to refresh worlds-first after schedule', {
              userId,
              playerId: playerIdForEs,
              message: esErr instanceof Error ? esErr.message : String(esErr),
            });
          }
        }
        try {
          await ElasticsearchService.getInstance().updatePlayerPasses(playerIdForEs);
        } catch (esErr) {
          logger.warn('[AccountDeletion] Elasticsearch updatePlayerPasses after schedule failed', {
            userId,
            playerId: playerIdForEs,
            message: esErr instanceof Error ? esErr.message : String(esErr),
          });
        }
      }

      securityNotificationService.notify(userId, 'deletion-scheduled', {
        executeAt,
      });

      return { deletionScheduledAt: user.deletionScheduledAt ?? now, deletionExecuteAt: executeAt };
    } catch (error) {
      await safeTransactionRollback(transaction);
      throw error;
    }
  }

  /**
   * Cancel a scheduled deletion.
   * - Clears deletion schedule fields
   * - Restores permissionFlags from snapshot
   * - Restores player ban state based on snapshot (prevents ban-evasion)
   */
  public async cancelDeletion(userId: string): Promise<void> {
    let transaction: any;

    try {
      transaction = await sequelize.transaction();
      const user = await User.findByPk(userId, { transaction });
      if (!user) {
        throw new Error('User not found');
      }

      const snapshot = user.deletionSnapshotPermissionFlags;
      const snapshotFlags =
        snapshot === null || snapshot === undefined ? user.permissionFlags : snapshot;

      await user.update(
        {
          deletionScheduledAt: null,
          deletionExecuteAt: null,
          deletionSnapshotPermissionFlags: null,
          deletionIncludeCreator: false,
          permissionFlags: snapshotFlags as any,
        },
        { transaction },
      );

      // Restore player ban state using the snapshot flags (not current flags).
      const shouldBeBanned = hasFlag(
        { ...(user as any), permissionFlags: snapshotFlags },
        permissionFlags.BANNED,
      );

      let shiftedPassIds: number[] = [];
      const player = await Player.findByPk(user.playerId, { transaction });
      if (player) {
        await player.update({ isBanned: shouldBeBanned }, { transaction });
        shiftedPassIds = await reassignPlayerWorldsFirstPasses(player.id, transaction);
      }

      await user.increment('permissionVersion', { by: 1, transaction });

      const playerIdForEs = user.playerId ?? null;

      await transaction.commit();

      try {
        await CacheInvalidation.invalidateTags(['Passes', 'Profile', `user:${userId}`]);
      } catch (cacheErr) {
        logger.warn('[AccountDeletion] Cache invalidation after cancel failed', {
          userId,
          message: cacheErr instanceof Error ? cacheErr.message : String(cacheErr),
        });
      }

      if (playerIdForEs !== null) {
        if (shiftedPassIds.length > 0) {
          try {
            await refreshWorldsFirstSearch(playerIdForEs, shiftedPassIds);
          } catch (esErr) {
            logger.warn('[AccountDeletion] Failed to refresh worlds-first after cancel', {
              userId,
              playerId: playerIdForEs,
              message: esErr instanceof Error ? esErr.message : String(esErr),
            });
          }
        }
        try {
          await ElasticsearchService.getInstance().updatePlayerPasses(playerIdForEs);
        } catch (esErr) {
          logger.warn('[AccountDeletion] Elasticsearch updatePlayerPasses after cancel failed', {
            userId,
            playerId: playerIdForEs,
            message: esErr instanceof Error ? esErr.message : String(esErr),
          });
        }
      }
    } catch (error) {
      await safeTransactionRollback(transaction);
      throw error;
    }
  }

  /**
   * Permanently delete the account if it is scheduled and due.
   * The database cascades take care of most user-bound content, but player deletion
   * is performed separately to support the legacy player-owned pass tree.
   */
  public async executeHardDeleteIfDue(userId: string): Promise<boolean> {
    const user = await User.findByPk(userId);
    if (!user) return false;

    if (!user.deletionExecuteAt || !user.deletionScheduledAt) return false;
    if (user.deletionExecuteAt.getTime() > Date.now()) return false;

    let transaction: any;
    let avatarIdToDelete: string | null = null;
    let playerIdToDelete: number | null = null;
    let creatorIdToPurge: number | null = null;
    let includeCreatorPurge = false;

    try {
      transaction = await sequelize.transaction();
      const lockedUser = await User.findByPk(userId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!lockedUser) {
        await transaction.commit();
        return false;
      }

      // Re-check under lock (could have been canceled).
      if (!lockedUser.deletionExecuteAt || !lockedUser.deletionScheduledAt) {
        await transaction.commit();
        return false;
      }
      if (lockedUser.deletionExecuteAt.getTime() > Date.now()) {
        await transaction.commit();
        return false;
      }

      avatarIdToDelete = lockedUser.avatarId ?? null;
      playerIdToDelete = lockedUser.playerId ?? null;
      creatorIdToPurge =
        lockedUser.creatorId != null && lockedUser.creatorId > 0 ? lockedUser.creatorId : null;
      includeCreatorPurge = Boolean(lockedUser.deletionIncludeCreator);

      let passIdsForSearchIndex: number[] = [];
      let levelIdsAffected: number[] = [];
      let shiftedPassIds: number[] = [];
      if (playerIdToDelete) {
        const passRows = await Pass.findAll({
          where: { playerId: playerIdToDelete },
          attributes: ['id', 'levelId'],
          transaction,
        });
        passIdsForSearchIndex = passRows.map((p) => p.id);
        levelIdsAffected = [
          ...new Set(passRows.map((p) => p.levelId).filter((id): id is number => id != null)),
        ];
      }

      await transaction.commit();
      transaction = undefined;

      if (includeCreatorPurge && creatorIdToPurge != null) {
        await CreatorProfileDeletionService.getInstance().purgeCreatorProfile(creatorIdToPurge);
      }

      transaction = await sequelize.transaction();
      const lockedAgain = await User.findByPk(userId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!lockedAgain) {
        await transaction.commit();
        return false;
      }
      if (!lockedAgain.deletionExecuteAt || !lockedAgain.deletionScheduledAt) {
        await transaction.commit();
        return false;
      }
      if (lockedAgain.deletionExecuteAt.getTime() > Date.now()) {
        await transaction.commit();
        return false;
      }

      // Ensure creators are unlinked from this user (creator row may already be gone).
      await Creator.update(
        { userId: null },
        { where: { userId: lockedAgain.id }, transaction },
      );
      await Artist.update(
        { userId: null },
        { where: { userId: lockedAgain.id }, transaction },
      );

      await handleAccountDeletePieces(lockedAgain.id);

      // Delete user first (users->players FK blocks deleting player while user exists).
      await User.destroy({ where: { id: lockedAgain.id }, transaction });

      // Give up world's firsts before the clears cascade away with the player.
      if (playerIdToDelete) {
        await Player.update(
          { isBanned: true },
          { where: { id: playerIdToDelete }, transaction },
        );
        shiftedPassIds = await reassignPlayerWorldsFirstPasses(playerIdToDelete, transaction);
        await Player.destroy({ where: { id: playerIdToDelete }, transaction });
      }

      await transaction.commit();

      // External cleanup AFTER commit (best-effort).
      await this.cleanupExternalUserContent({
        userId,
        avatarId: avatarIdToDelete,
      });

      await this.syncSearchAndCacheAfterHardDelete({
        userId,
        playerId: playerIdToDelete,
        passIds: passIdsForSearchIndex,
        levelIds: levelIdsAffected,
      });

      const deletedPassIds = new Set(passIdsForSearchIndex);
      await reindexPassesForWorldsFirstChange(
        shiftedPassIds.filter((id) => !deletedPassIds.has(id)),
      );

      return true;
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('[AccountDeletion] Hard delete failed', {
        userId,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw error;
    }
  }
}

