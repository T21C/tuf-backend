import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, NonAttribute} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type RuleIncident from './RuleIncident.js';

const sequelize = getSequelizeForModelGroup('rules');

class RuleAction extends Model<InferAttributes<RuleAction>, InferCreationAttributes<RuleAction>> {
  declare id: CreationOptional<number>;
  declare scope: string;
  declare playerId: CreationOptional<number | null>;
  declare submissionId: CreationOptional<number | null>;
  declare passId: CreationOptional<number | null>;
  declare actorUserId: CreationOptional<string | null>;
  declare note: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare incidents?: NonAttribute<RuleIncident[]>;
}

RuleAction.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    scope: {type: DataTypes.STRING(16), allowNull: false},
    playerId: {type: DataTypes.INTEGER, allowNull: true},
    submissionId: {type: DataTypes.INTEGER, allowNull: true},
    passId: {type: DataTypes.INTEGER, allowNull: true},
    actorUserId: {type: DataTypes.UUID, allowNull: true},
    note: {type: DataTypes.TEXT, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rule_actions',
    indexes: [
      {fields: ['playerId', 'createdAt'], name: 'idx_rule_actions_player'},
      {fields: ['submissionId'], name: 'idx_rule_actions_submission'},
    ],
  },
);

export default RuleAction;
