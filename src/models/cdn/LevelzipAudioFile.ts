import { Model, DataTypes, type Transaction } from 'sequelize';
import { getSequelizeForModelGroup } from '@/config/db.js';

const sequelize = getSequelizeForModelGroup('cdn');

export type LevelzipAudioFileAttributes = {
  fileId: string;
  relativePath: string;
  byteSize: number;
  sha256: string;
  durationMs: number | null;
  sampleRate: number | null;
  channels: number | null;
  codec: string | null;
  isChosen: boolean;
};

class LevelzipAudioFile extends Model<LevelzipAudioFileAttributes, LevelzipAudioFileAttributes> {
  declare fileId: string;
  declare relativePath: string;
  declare byteSize: number;
  declare sha256: string;
  declare durationMs: number | null;
  declare sampleRate: number | null;
  declare channels: number | null;
  declare codec: string | null;
  declare isChosen: boolean;
}

LevelzipAudioFile.init(
  {
    fileId: {
      type: DataTypes.UUID,
      allowNull: false,
      primaryKey: true,
      references: { model: 'cdn_files', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    relativePath: {
      type: DataTypes.STRING(512),
      allowNull: false,
      primaryKey: true,
    },
    byteSize: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    sha256: {
      type: DataTypes.CHAR(64),
      allowNull: false,
    },
    durationMs: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    sampleRate: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    channels: {
      type: DataTypes.TINYINT,
      allowNull: true,
    },
    codec: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    isChosen: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
  },
  {
    sequelize,
    modelName: 'LevelzipAudioFile',
    tableName: 'levelzip_audio_files',
    timestamps: false,
  },
);

export async function replaceLevelzipAudioFiles(
  fileId: string,
  rows: LevelzipAudioFileAttributes[],
  transaction?: Transaction,
): Promise<void> {
  await LevelzipAudioFile.destroy({ where: { fileId }, transaction });
  if (rows.length === 0) return;
  await LevelzipAudioFile.bulkCreate(rows, { transaction });
}

export default LevelzipAudioFile;
