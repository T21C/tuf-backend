import { Transaction } from 'sequelize';
import { permissionFlags } from '@/config/constants.js';
import { hasFlag } from '@/misc/utils/auth/permissionUtils.js';
import LevelCredit, { CreditRole } from '@/models/levels/LevelCredit.js';

export interface OwnershipCheckResult {
  canEdit: boolean;
  errorMessage?: string;
}

export interface CreditManagementCheckResult {
  canManage: boolean;
  errorMessage?: string;
}

export const checkLevelOwnership = async (
  levelId: number,
  user: any,
  transaction: Transaction,
): Promise<OwnershipCheckResult> => {
  const isSuperAdmin = user && hasFlag(user, permissionFlags.SUPER_ADMIN);
  let isCreator = false;
  let charterCount = 0;
  let isOwner = false;

  if (!isSuperAdmin && user?.creatorId) {
    const levelCredits = await LevelCredit.findAll({
      where: { levelId },
      transaction,
    });

    charterCount = levelCredits.filter(
      (credit) => credit.role?.toLowerCase() === CreditRole.CHARTER,
    ).length;

    isCreator = levelCredits.some(
      (credit) =>
        credit.creatorId === user.creatorId && credit.role?.toLowerCase() === CreditRole.CHARTER,
    );

    isOwner = levelCredits.some((credit) => credit.creatorId === user.creatorId && credit.isOwner);
  }

  let canEdit = false;
  let errorMessage: string | undefined;
  if (isSuperAdmin || isOwner) {
    canEdit = true;
  } else if (isCreator && charterCount <= 2) {
    canEdit = true;
  } else if (isCreator && charterCount > 2) {
    canEdit = false;
    errorMessage =
      '(>2 CHARTERS) You must be the owner of this level to edit it. Contact admins if you believe that you should be the owner.';
  } else {
    canEdit = false;
    errorMessage = 'You are not authorized to edit this level';
  }
  return { canEdit, errorMessage };
};

/**
 * Explicit chart owner, or a charter on a level with at most two charters.
 * Super admins are not included unless they also match one of those credits.
 */
export const isLevelOwner = async (
  levelId: number,
  user: any,
  transaction?: Transaction,
): Promise<boolean> => {
  if (!user?.creatorId) return false;
  const credits = await LevelCredit.findAll({
    where: {levelId},
    transaction,
  });
  const sameCreator = (credit: LevelCredit) => credit.creatorId === user.creatorId;
  if (credits.some((credit) => sameCreator(credit) && credit.isOwner)) return true;
  const charters = credits.filter(
    (credit) => credit.role?.toLowerCase() === CreditRole.CHARTER,
  );
  return charters.length <= 2 && charters.some(sameCreator);
};

export const canManageLevelCredits = async (
  levelId: number,
  user: any,
  transaction: Transaction,
): Promise<CreditManagementCheckResult> => {
  if (user && hasFlag(user, permissionFlags.SUPER_ADMIN)) {
    return { canManage: true };
  }

  if (!user?.creatorId) {
    return {
      canManage: false,
      errorMessage: 'You are not authorized to manage credits for this level',
    };
  }

  const ownerCredit = await LevelCredit.findOne({
    where: {
      levelId,
      creatorId: user.creatorId,
      isOwner: true,
    },
    transaction,
  });

  if (ownerCredit) {
    return { canManage: true };
  }

  return {
    canManage: false,
    errorMessage: 'You are not authorized to manage credits for this level',
  };
};
