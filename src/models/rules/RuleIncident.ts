import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, NonAttribute, ForeignKey} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type Rule from './Rule.js';
import type RuleAction from './RuleAction.js';
import type PlayerSanction from './PlayerSanction.js';

const sequelize = getSequelizeForModelGroup('rules');

class RuleIncident extends Model<InferAttributes<RuleIncident>, InferCreationAttributes<RuleIncident>> {
  declare id: CreationOptional<number>;
  declare actionId: ForeignKey<RuleAction['id']>;
  declare playerId: CreationOptional<number | null>;
  declare ruleId: ForeignKey<Rule['id']>;
  declare submissionId: CreationOptional<number | null>;
  declare passId: CreationOptional<number | null>;
  declare actorUserId: CreationOptional<string | null>;
  declare snapshot: CreationOptional<Record<string, unknown> | null>;
  declare pointsApplied: CreationOptional<number>;
  declare status: string;
  declare activatesAt: CreationOptional<Date | null>;
  declare expiresAt: CreationOptional<Date | null>;
  declare withdrawnAt: CreationOptional<Date | null>;
  declare withdrawnBy: CreationOptional<string | null>;
  declare withdrawReason: CreationOptional<string | null>;
  declare sanctionId: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare rule?: NonAttribute<Rule>;
  declare action?: NonAttribute<RuleAction>;
}

RuleIncident.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    actionId: {type: DataTypes.INTEGER, allowNull: false},
    playerId: {type: DataTypes.INTEGER, allowNull: true},
    ruleId: {type: DataTypes.INTEGER, allowNull: false},
    submissionId: {type: DataTypes.INTEGER, allowNull: true},
    passId: {type: DataTypes.INTEGER, allowNull: true},
    actorUserId: {type: DataTypes.UUID, allowNull: true},
    snapshot: {type: DataTypes.JSON, allowNull: true},
    pointsApplied: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 0},
    status: {type: DataTypes.STRING(16), allowNull: false},
    activatesAt: {type: DataTypes.DATE, allowNull: true},
    expiresAt: {type: DataTypes.DATE, allowNull: true},
    withdrawnAt: {type: DataTypes.DATE, allowNull: true},
    withdrawnBy: {type: DataTypes.UUID, allowNull: true},
    withdrawReason: {type: DataTypes.TEXT, allowNull: true},
    sanctionId: {type: DataTypes.INTEGER, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rule_incidents',
    indexes: [
      {fields: ['playerId', 'status'], name: 'idx_rule_incidents_player_status'},
      {fields: ['status', 'activatesAt'], name: 'idx_rule_incidents_activate'},
      {fields: ['status', 'expiresAt'], name: 'idx_rule_incidents_expire'},
      {fields: ['actionId'], name: 'idx_rule_incidents_action'},
    ],
  },
);

export default RuleIncident;
