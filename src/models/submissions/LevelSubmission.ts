import {DataTypes} from 'sequelize';
import BaseModel from '@/models/BaseModel.js';
import LevelSubmissionCreatorRequest from './LevelSubmissionCreatorRequest.js';
import LevelSubmissionTeamRequest from './LevelSubmissionTeamRequest.js';
import LevelSubmissionSongRequest from './LevelSubmissionSongRequest.js';
import LevelSubmissionArtistRequest from './LevelSubmissionArtistRequest.js';
import LevelSubmissionEvidence from './LevelSubmissionEvidence.js';
import User from '@/models/auth/User.js';
import Song from '@/models/songs/Song.js';
import Artist from '@/models/artists/Artist.js';
import { getSequelizeForModelGroup } from '@/config/db.js';
const sequelize = getSequelizeForModelGroup('submissions');

class LevelSubmission extends BaseModel {
  declare artist: string;
  declare charter: string;
  declare diff: string;
  declare song: string;
  declare suffix: string | null;
  declare team: string;
  declare vfxer: string;
  declare videoLink: string;
  declare directDL: string;
  declare wsLink: string;
  declare notes: string | null;
  /** Tag ids the submitter (or a manager) asked to assign when the chart is created. */
  declare requestedTagIds: number[] | null;
  declare submitterId: string;
  declare status: 'pending' | 'approved' | 'declined';
  declare isLocked: boolean;
  declare charterId: number | null;
  declare charterRequest: boolean;
  declare vfxerId: number | null;
  declare vfxerRequest: boolean;
  declare teamId: number | null;
  declare teamRequest: boolean;
  declare userId: string | null;
  /** Chart created when this submission was approved. */
  declare levelId: number | null;
  declare songId: number | null;
  declare artistId: number | null;
  declare songRequestId: number | null;
  declare artistRequestId: number | null;
  /** Submitter confirmed they followed credited artists' genAI rules. */
  declare genAiAcknowledged: boolean;
  declare announceAt: Date | null;
  declare skipAnnouncement: boolean;

  // Virtual fields from associations
  declare creatorRequests?: LevelSubmissionCreatorRequest[];
  declare teamRequestData?: LevelSubmissionTeamRequest;
  declare levelSubmitter?: User;
  declare songRequest?: LevelSubmissionSongRequest;
  declare artistRequests?: LevelSubmissionArtistRequest[];
  declare evidence?: LevelSubmissionEvidence[];
  declare songObject?: Song;
  declare artistObject?: Artist;
}

LevelSubmission.init(
  {
    artist: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    charter: {
      type: DataTypes.STRING(255),
      allowNull: false,
    },
    diff: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    song: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    suffix: {
      type: DataTypes.STRING(255),
      allowNull: true,
      defaultValue: null,
    },
    team: {
      type: DataTypes.TEXT,
      defaultValue: '',
    },
    vfxer: {
      type: DataTypes.TEXT,
      defaultValue: '',
    },
    videoLink: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    directDL: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    wsLink: {
      type: DataTypes.TEXT,
      defaultValue: '',
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
    },
    requestedTagIds: {
      type: DataTypes.JSON,
      allowNull: true,
      defaultValue: null,
    },
    status: {
      type: DataTypes.ENUM('pending', 'approved', 'declined'),
      defaultValue: 'pending',
    },
    isLocked: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    charterId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'creators',
        key: 'id',
      },
    },
    charterRequest: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    vfxerId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'creators',
        key: 'id',
      },
    },
    vfxerRequest: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    teamId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'teams',
        key: 'id',
      },
    },
    teamRequest: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    userId: {
      type: DataTypes.UUID,
      allowNull: true,
      references: {
        model: 'users',
        key: 'id',
      },
    },
    levelId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      defaultValue: null,
      references: {
        model: 'levels',
        key: 'id',
      },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    songId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'songs',
        key: 'id',
      },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    artistId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'artists',
        key: 'id',
      },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    songRequestId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'level_submission_song_requests',
        key: 'id',
      },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    artistRequestId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'level_submission_artist_requests',
        key: 'id',
      },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    genAiAcknowledged: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    announceAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
      comment: 'Submitter-requested Discord announcement time',
    },
    skipAnnouncement: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Submitter asked not to announce this chart',
    },
  },
  {
    sequelize,
    tableName: 'level_submissions',
    indexes: [
      {fields: ['charter']},
      {fields: ['artist']},
      {fields: ['status']},
      {fields: ['userId']},
      {fields: ['levelId'], unique: true, name: 'level_submissions_levelId_unique'},
      {fields: ['songId']},
      {fields: ['artistId']},
      {fields: ['songRequestId']},
      {fields: ['artistRequestId']},
    ],
  },
);

export default LevelSubmission;
