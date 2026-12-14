import {DataTypes, Model, Optional} from 'sequelize';
import {IPass} from '@/server/interfaces/models/index.js';
import Level from '@/models/levels/Level.js';
import Player from '@/models/players/Player.js';
import Judgement from './Judgement.js';
import { getSequelizeForModelGroup } from '@/config/db.js';
const sequelize = getSequelizeForModelGroup('passes');

type PassAttributes = IPass;
type PassCreationAttributes = Optional<
  PassAttributes,
  | 'id'
  | 'createdAt'
  | 'updatedAt'
  | 'isWrongJudgement'
  | 'isDuplicateOverridden'
  | 'likes'
  | 'announceAt'
  | 'announcementHold'
  | 'announcementScheduledBy'
>;

class Pass
  extends Model<PassAttributes, PassCreationAttributes>
  implements PassAttributes
{
  declare id: number;
  declare levelId: number;
  declare speed: number | null;
  declare playerId: number;
  declare feelingRating: string | null;
  declare expectedRating: string | null;
  declare details: string | null;
  declare feelingExplanation: string | null;
  declare keyCount: number | null;
  declare submissionSource: 'video' | 'auto_submission';
  declare autoSubmissionRunId: string | null;
  declare vidTitle: string | null;
  declare videoLink: string | null;
  declare vidUploadTime: Date;
  declare is12K: boolean | null;
  declare is16K: boolean | null;
  declare isNoHoldTap: boolean | null;
  declare isWorldsFirst: boolean | null;
  declare isWorldsFirstPP: boolean | null;
  declare accuracy: number | null;
  declare xaccuracy: number | null;
  declare scoreV2: number | null;
  declare isHidden: boolean | null;
  declare isDeleted: boolean | null;
  declare isAnnounced: boolean | null;
  declare announceAt: Date | null;
  declare announcementHold: boolean;
  declare announcementScheduledBy: string | null;
  declare isDuplicate: boolean | null;
  declare isDuplicateOverridden: boolean;
  declare isAdofaiV2: boolean | null;
  declare adofaiVersion: number;
  declare passMetaFlags: bigint | number | string;
  declare isXPerfectMode: boolean;
  declare isXPerfectCombined: boolean;
  declare isWrongJudgement: boolean;
  declare likes: number;
  declare createdAt: Date;
  declare updatedAt: Date;

  // Virtual fields from associations
  declare level?: Level;
  declare player?: Player;
  declare judgements?: Judgement;
}

Pass.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    levelId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'levels',
        key: 'id',
      },
    },
    speed: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    playerId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'players',
        key: 'id',
      },
    },
    feelingRating: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    expectedRating: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    details: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
      comment: 'Optional website-only plain-text details of the pass',
    },
    feelingExplanation: {
      type: DataTypes.TEXT,
      allowNull: true,
      defaultValue: null,
      comment: 'Optional explanation of the feeling rating, used for GQ/UQ clears',
    },
    submissionSource: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'video',
    },
    autoSubmissionRunId: {
      type: DataTypes.UUID,
      allowNull: true,
    },
    keyCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    vidTitle: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    videoLink: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    vidUploadTime: {
      type: DataTypes.DATE,
      get() {
        const date = this.getDataValue('vidUploadTime');
        return date instanceof Date && !isNaN(date.getTime()) ? date : null;
      },
      set(value: any) {
        if (!value) {
          const defaultDate = new Date('2023-07-27 07:27:27');
          this.setDataValue('vidUploadTime', defaultDate);
          return;
        }

        const date = new Date(value);
        if (date instanceof Date && !isNaN(date.getTime())) {
          this.setDataValue('vidUploadTime', date);
        } else {
          const defaultDate = new Date('2023-01-01 07:27:27');
          this.setDataValue('vidUploadTime', defaultDate);
        }
      },
    },
    is12K: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    is16K: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    isNoHoldTap: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    isWorldsFirst: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    isWorldsFirstPP: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    accuracy: {
      type: DataTypes.DOUBLE,
      allowNull: true,
      defaultValue: null,
    },
    xaccuracy: {
      type: DataTypes.DOUBLE,
      allowNull: true,
      defaultValue: null,
    },
    scoreV2: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    isHidden: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
    },
    isDeleted: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
    },
    isAnnounced: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
    },
    announceAt: {
      type: DataTypes.DATE,
      allowNull: true,
      defaultValue: null,
      comment: 'Requested Discord announcement time',
    },
    announcementHold: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'True while waiting in the delayed announcement list',
    },
    announcementScheduledBy: {
      type: DataTypes.UUID,
      allowNull: true,
      defaultValue: null,
      references: {
        model: 'users',
        key: 'id',
      },
      comment: 'Admin who moved this pass onto the delayed announcement list',
    },
    isDuplicate: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
      comment: 'Indicates if this pass is a duplicate clear of another level',
    },
    isDuplicateOverridden: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Admin changed isDuplicate; skip chart-link duplicate guesses',
    },
    isAdofaiV2: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Clear recorded on ADOFAI v2 (pre-v3 release timing)',
    },
    adofaiVersion: {
      type: DataTypes.SMALLINT,
      allowNull: false,
      defaultValue: 2,
      comment: 'Frozen ADOFAI era: 1=v2, 2=pre-3.4.0, 3=3.4.0+',
    },
    passMetaFlags: {
      type: DataTypes.BIGINT,
      allowNull: false,
      defaultValue: 0,
      comment: 'Processing bitfield; bit0=midspin perfects removed',
    },
    isXPerfectMode: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    isXPerfectCombined: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Intermediate X-Perfect screen: one Perfect count stored in perfectMinus',
    },
    isWrongJudgement: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Hit total does not match chart tilecount minus auto tiles',
    },
    likes: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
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
    tableName: 'passes',
    indexes: [
      {fields: ['playerId']},
      {fields: ['levelId']},
      {fields: ['isWorldsFirst']},
      {fields: ['isWorldsFirstPP']},
      {fields: ['isDuplicate']},
      {fields: ['isDeleted']},
      {fields: ['scoreV2']},
      {fields: ['accuracy']},
      {fields: ['adofaiVersion']},
      {fields: ['announcementHold', 'announceAt']},
      //{fields: ['isHidden']},
    ],
  },
);

Pass.prototype.toJSON = function toJSON() {
  const {xaccuracy: _xaccuracy, ...rest} = this.get() as any;
  const judgements = rest.judgements;
  if (judgements && typeof judgements === 'object') {
    const plain =
      typeof judgements.toJSON === 'function' ? judgements.toJSON() : judgements;
    if (plain && typeof plain === 'object') {
      const {xaccuracy: _jx, ...judgementRest} = plain;
      rest.judgements = judgementRest;
    }
  }
  return rest;
};

export default Pass;
