import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, NonAttribute, ForeignKey} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type RuleGroup from './RuleGroup.js';
import type RuleLocale from './RuleLocale.js';

const sequelize = getSequelizeForModelGroup('rules');

class Rule extends Model<InferAttributes<Rule>, InferCreationAttributes<Rule>> {
  declare id: CreationOptional<number>;
  declare groupId: ForeignKey<RuleGroup['id']>;
  declare slug: string;
  declare sortOrder: CreationOptional<number>;
  declare enabled: CreationOptional<boolean>;
  declare punishmentKind: CreationOptional<string | null>;
  declare warningPoints: CreationOptional<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare group?: NonAttribute<RuleGroup>;
  declare locales?: NonAttribute<RuleLocale[]>;
}

Rule.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    groupId: {type: DataTypes.INTEGER, allowNull: false},
    slug: {type: DataTypes.STRING(64), allowNull: false, unique: true},
    sortOrder: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 0},
    enabled: {type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true},
    punishmentKind: {type: DataTypes.STRING(32), allowNull: true},
    warningPoints: {type: DataTypes.INTEGER, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rules',
    indexes: [
      {fields: ['groupId', 'sortOrder'], name: 'idx_rules_group_sort'},
      {fields: ['enabled'], name: 'idx_rules_enabled'},
    ],
  },
);

export default Rule;
