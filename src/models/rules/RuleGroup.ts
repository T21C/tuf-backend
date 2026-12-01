import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, NonAttribute} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type Rule from './Rule.js';
import type RuleGroupLocale from './RuleGroupLocale.js';

const sequelize = getSequelizeForModelGroup('rules');

class RuleGroup extends Model<InferAttributes<RuleGroup>, InferCreationAttributes<RuleGroup>> {
  declare id: CreationOptional<number>;
  declare scope: string;
  declare slug: string;
  declare sortOrder: CreationOptional<number>;
  declare enabled: CreationOptional<boolean>;
  declare role: string;
  declare punishmentKind: CreationOptional<string | null>;
  declare warningPoints: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare rules?: NonAttribute<Rule[]>;
  declare locales?: NonAttribute<RuleGroupLocale[]>;
}

RuleGroup.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    scope: {type: DataTypes.STRING(16), allowNull: false},
    slug: {type: DataTypes.STRING(64), allowNull: false},
    sortOrder: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 0},
    enabled: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true},
    role: {type: DataTypes.STRING(16), allowNull: false, defaultValue: 'prose'},
    punishmentKind: {type: DataTypes.STRING(32), allowNull: true},
    warningPoints: {type: DataTypes.INTEGER, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rule_groups',
    indexes: [
      {unique: true, fields: ['scope', 'slug'], name: 'uq_rule_groups_scope_slug'},
      {fields: ['scope', 'sortOrder'], name: 'idx_rule_groups_scope_sort'},
    ],
  },
);

export default RuleGroup;
