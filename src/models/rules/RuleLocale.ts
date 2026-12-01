import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional, ForeignKey} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import type Rule from './Rule.js';

const sequelize = getSequelizeForModelGroup('rules');

class RuleLocale extends Model<InferAttributes<RuleLocale>, InferCreationAttributes<RuleLocale>> {
  declare id: CreationOptional<number>;
  declare ruleId: ForeignKey<Rule['id']>;
  declare languageCode: string;
  declare title: string;
  declare body: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

RuleLocale.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    ruleId: {type: DataTypes.INTEGER, allowNull: false},
    languageCode: {type: DataTypes.STRING(8), allowNull: false},
    title: {type: DataTypes.STRING(255), allowNull: false},
    body: {type: DataTypes.TEXT, allowNull: true},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {
    sequelize,
    tableName: 'rule_locales',
    indexes: [{unique: true, fields: ['ruleId', 'languageCode'], name: 'uq_rule_locales'}],
  },
);

export default RuleLocale;
