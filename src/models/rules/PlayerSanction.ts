import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';

const sequelize = getSequelizeForModelGroup('rules');

class PlayerSanction extends Model<InferAttributes<PlayerSanction>, InferCreationAttributes<PlayerSanction>> {
  declare id: CreationOptional<number>;
  declare playerId: number;
  declare kind: string;
  declare startsAt: Date;
  declare endsAt: CreationOptional<Date | null>;
  declare ladderStep: CreationOptional<number | null>;
  declare sourceActionId: CreationOptional<number | null>;
  declare appealEligible: CreationOptional<boolean>;
  declare createdBy: CreationOptional<string | null>;
  declare closedAt: CreationOptional<Date | null>;
  declare closeReason: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

PlayerSanction.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    playerId: {type: DataTypes.INTEGER, allowNull: false},
    kind: {type: DataTypes.STRING(16), allowNull: false},
    startsAt: {type: DataTypes.DATE, allowNull: false},
    endsAt: {type: DataTypes.DATE, allowNull: true},
    ladderStep: {type: DataTypes.INTEGER, allowNull: true},
    sourceActionId: {type: DataTypes.INTEGER, allowNull: true},
    appealEligible: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false},
    createdBy: {type: DataTypes.UUID, allowNull: true},
    closedAt: {type: DataTypes.DATE, allowNull: true},
    closeReason: {type: DataTypes.STRING(32), allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'player_sanctions',
    indexes: [
      {fields: ['playerId', 'closedAt'], name: 'idx_player_sanctions_open'},
      {fields: ['playerId', 'kind'], name: 'idx_player_sanctions_kind'},
    ],
  },
);

export default PlayerSanction;
