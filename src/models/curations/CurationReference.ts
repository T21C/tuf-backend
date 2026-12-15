import {DataTypes, Model} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';

const sequelize = getSequelizeForModelGroup('curations');

interface ICurationReference {
  id?: number;
  curationTypeId: number;
  levelId: number;
  type?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

class CurationReference extends Model<ICurationReference> implements ICurationReference {
  declare id: number;
  declare curationTypeId: number;
  declare levelId: number;
  declare type?: string | null;
  declare createdAt: Date;
  declare updatedAt: Date;
}

CurationReference.init(
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    curationTypeId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'curation_types',
        key: 'id',
      },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    levelId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'levels',
        key: 'id',
      },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    type: {
      type: DataTypes.STRING,
      allowNull: true,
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
    tableName: 'curation_references',
    indexes: [
      {
        unique: true,
        fields: ['curationTypeId', 'levelId'],
      },
    ],
  },
);

export default CurationReference;
