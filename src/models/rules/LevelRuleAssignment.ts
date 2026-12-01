import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, NonAttribute, ForeignKey} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type Rule from './Rule.js';

const sequelize = getSequelizeForModelGroup('rules');

class LevelRuleAssignment extends Model<
  InferAttributes<LevelRuleAssignment>,
  InferCreationAttributes<LevelRuleAssignment>
> {
  declare id: CreationOptional<number>;
  declare levelId: number;
  declare ruleId: ForeignKey<Rule['id']>;
  declare actorUserId: CreationOptional<string | null>;
  declare snapshot: CreationOptional<Record<string, unknown> | null>;
  declare removedAt: CreationOptional<Date | null>;
  declare removedBy: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare rule?: NonAttribute<Rule>;
}

LevelRuleAssignment.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    levelId: {type: DataTypes.INTEGER, allowNull: false},
    ruleId: {type: DataTypes.INTEGER, allowNull: false},
    actorUserId: {type: DataTypes.UUID, allowNull: true},
    snapshot: {type: DataTypes.JSON, allowNull: true},
    removedAt: {type: DataTypes.DATE, allowNull: true},
    removedBy: {type: DataTypes.UUID, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'level_rule_assignments',
    indexes: [
      {unique: true, fields: ['levelId', 'ruleId'], name: 'uq_level_rule_assignments'},
      {fields: ['levelId', 'removedAt'], name: 'idx_level_rule_assignments_open'},
    ],
  },
);

export default LevelRuleAssignment;
