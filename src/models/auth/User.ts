import {Model, DataTypes} from 'sequelize';
import Player from '@/models/players/Player.js';
import OAuthProvider from './OAuthProvider.js';
import Creator from '@/models/credits/Creator.js';
import { getSequelizeForModelGroup } from '@/config/db.js';
import UserTufStellarBilling from '../billing/UserTufStellarBilling.js';
const sequelize = getSequelizeForModelGroup('auth');

export interface UserAttributes {
  id: string;
  username: string;
  /** Verified email only. Unverified claims live in pendingEmail. */
  email?: string | null;
  /** Unverified email claim (registration or change-in-progress). */
  pendingEmail?: string | null;
  password?: string;
  /** @deprecated Legacy plaintext token; prefer purpose-split SHA-256 columns. */
  passwordResetToken?: string | null;
  /** @deprecated Prefer passwordResetTokenHash + passwordResetExpires. */
  passwordResetExpires?: Date | null;
  emailVerifyTokenHash?: string | null;
  emailVerifyExpires?: Date | null;
  passwordResetTokenHash?: string | null;
  totpSecretEnc?: string | null;
  totpPendingSecretEnc?: string | null;
  totpEnabled?: boolean;
  totpLastAcceptedStep?: string | number | null;
  /** @deprecated Boolean flag; use permissionFlags.EMAIL_VERIFIED. */
  isEmailVerified: boolean;
  isRater: boolean;
  isSuperAdmin: boolean;
  isRatingBanned: boolean;
  isTagVoteBanned: boolean;
  status: 'active' | 'suspended' | 'banned';
  playerId?: number;
  creatorId?: number | null;
  lastLogin?: Date;
  nickname?: string | null;
  avatarId?: string | null;
  avatarUrl?: string | null;
  permissionFlags: bigint | number;
  permissionVersion: number;
  deletionScheduledAt?: Date | null;
  deletionExecuteAt?: Date | null;
  /** When true, scheduled hard-delete also purges the linked creator profile (solo levels removed). */
  deletionIncludeCreator?: boolean;
  deletionSnapshotPermissionFlags?: bigint | number | null;
  /** True when the uploaded profile image is animated (GIF or APNG). CDN also stores stills for expiry fallback. */
  avatarIsGif?: boolean;
  lastUsernameChange?: Date | null;
  previousUsername?: string | null;
  /** When false, this account’s follows are hidden on other people’s follower lists. */
  publicFollows?: boolean;
  createdAt: Date;
  updatedAt: Date;
  providers?: OAuthProvider[];
  player?: Player;
  creator?: Creator;
  tufStellarBilling?: UserTufStellarBilling;
}

class User extends Model<UserAttributes> implements UserAttributes {
  declare id: string;
  declare username: string;
  declare email?: string | null;
  declare pendingEmail?: string | null;
  declare password?: string;
  declare passwordResetToken?: string | null;
  declare passwordResetExpires?: Date | null;
  declare emailVerifyTokenHash?: string | null;
  declare emailVerifyExpires?: Date | null;
  declare passwordResetTokenHash?: string | null;
  declare totpSecretEnc?: string | null;
  declare totpPendingSecretEnc?: string | null;
  declare totpEnabled?: boolean;
  declare totpLastAcceptedStep?: string | number | null;
  declare isEmailVerified: boolean;
  declare isRater: boolean;
  declare isSuperAdmin: boolean;
  declare isRatingBanned: boolean;
  declare isTagVoteBanned: boolean;
  declare status: 'active' | 'suspended' | 'banned';
  declare playerId?: number;
  declare creatorId?: number | null;
  declare lastLogin?: Date;
  declare nickname?: string | null;
  declare avatarId?: string | null;
  declare avatarUrl?: string | null;
  declare permissionFlags: bigint | number;
  declare permissionVersion: number;
  declare deletionScheduledAt?: Date | null;
  declare deletionExecuteAt?: Date | null;
  declare deletionIncludeCreator?: boolean;
  declare deletionSnapshotPermissionFlags?: bigint | number | null;
  declare avatarIsGif?: boolean;
  declare lastUsernameChange?: Date | null;
  declare previousUsername?: string | null;
  declare publicFollows?: boolean;
  declare createdAt: Date;
  declare updatedAt: Date;

  // Virtual fields
  declare player?: Player;
  declare creator?: Creator;
  declare providers?: OAuthProvider[];
  declare tufStellarBilling?: UserTufStellarBilling;
}

User.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    username: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    email: {
      type: DataTypes.STRING,
      unique: true,
      allowNull: true,
      validate: {
        isEmail: true,
      },
    },
    pendingEmail: {
      type: DataTypes.STRING,
      unique: true,
      allowNull: true,
      defaultValue: null,
      validate: {
        isEmail: true,
      },
    },
    password: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    passwordResetToken: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    passwordResetExpires: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    emailVerifyTokenHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
      defaultValue: null,
    },
    emailVerifyExpires: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    passwordResetTokenHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
      defaultValue: null,
    },
    totpSecretEnc: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    totpPendingSecretEnc: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    totpEnabled: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    totpLastAcceptedStep: {
      type: DataTypes.BIGINT,
      allowNull: true,
      defaultValue: null,
    },
    isEmailVerified: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    isRater: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    isSuperAdmin: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    isRatingBanned: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    isTagVoteBanned: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    status: {
      type: DataTypes.ENUM('active', 'suspended', 'banned'),
      defaultValue: 'active',
    },
    playerId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      unique: true,
      references: {
        model: 'players',
        key: 'id',
      },
    },
    creatorId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      unique: true,
      references: {
        model: 'creators',
        key: 'id',
      },
    },
    lastLogin: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    nickname: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    permissionFlags: {
      type: DataTypes.BIGINT,
      allowNull: true,
      defaultValue: 0,
    },
    avatarId: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    avatarUrl: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    permissionVersion: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    deletionScheduledAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    deletionExecuteAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    deletionSnapshotPermissionFlags: {
      type: DataTypes.BIGINT,
      allowNull: true,
      defaultValue: null,
    },
    deletionIncludeCreator: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    avatarIsGif: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    lastUsernameChange: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
    },
    previousUsername: {
      type: DataTypes.STRING,
      allowNull: true,
      defaultValue: null,
    },
    publicFollows: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'users',
    indexes: [
      {unique: true, fields: ['email']},
      {unique: true, fields: ['pendingEmail']},
      {unique: true, fields: ['username']},
      {fields: ['playerId']},
    ],
  },
);

export default User;
