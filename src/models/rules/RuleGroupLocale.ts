import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, ForeignKey} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type RuleGroup from './RuleGroup.js';

const sequelize = getSequelizeForModelGroup('rules');

class RuleGroupLocale extends Model<
  InferAttributes<RuleGroupLocale>,
  InferCreationAttributes<RuleGroupLocale>
> {
  declare id: CreationOptional<number>;
  declare groupId: ForeignKey<RuleGroup['id']>;
  declare languageCode: string;
  declare title: string;
  declare summary: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

RuleGroupLocale.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    groupId: {type: DataTypes.INTEGER, allowNull: false},
    languageCode: {type: DataTypes.STRING(8), allowNull: false},
    title: {type: DataTypes.STRING(255), allowNull: false},
    summary: {type: DataTypes.TEXT, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rule_group_locales',
    indexes: [{unique: true, fields: ['groupId', 'languageCode'], name: 'uq_rule_group_locales'}],
  },
);

export default RuleGroupLocale;
