import {DataTypes, Model, InferAttributes, InferCreationAttributes, CreationOptional} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';

const sequelize = getSequelizeForModelGroup('rules');

class RulePolicy extends Model<InferAttributes<RulePolicy>, InferCreationAttributes<RulePolicy>> {
  declare id: CreationOptional<number>;
  declare scope: string;
  declare warningCap: number;
  declare warningTtlMonths: number;
  declare graceHours: number;
  declare banLadderMonths: Array<number | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
}

RulePolicy.init(
  {
    id: {type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true},
    scope: {type: DataTypes.STRING(16), allowNull: false, unique: true},
    warningCap: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 5},
    warningTtlMonths: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 2},
    graceHours: {type: DataTypes.INTEGER, allowNull: false, defaultValue: 24},
    banLadderMonths: {type: DataTypes.JSON, allowNull: false},
    createdAt: {type: DataTypes.DATE, allowNull: false},
    updatedAt: {type: DataTypes.DATE, allowNull: false},
  },
  {sequelize, tableName: 'rule_policies'},
);

export default RulePolicy;
