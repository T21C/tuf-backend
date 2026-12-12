import type {Transaction} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import LevelLinkGroup from '@/models/levels/LevelLinkGroup.js';
import LevelLinkMember from '@/models/levels/LevelLinkMember.js';

const sequelize = getSequelizeForModelGroup('levels');

export class LevelLinkError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'LevelLinkError';
    this.statusCode = statusCode;
  }
}

export type LinkedLevelDto = {
  id: number;
  song: string;
  artist: string;
  suffix: string | null;
  diffId: number;
  isDeleted: boolean;
  isHidden: boolean;
  chartSubgroup: number | null;
  vfxSubgroup: number | null;
  scoreSubgroup: number | null;
  difficulty: {
    id: number;
    name: string;
    icon: string;
    color: string;
    type: string;
  } | null;
};

export type LinkedLevelsResult = {
  groupId: number | null;
  levels: LinkedLevelDto[];
};

const emptyLinkedLevelsResult = (): LinkedLevelsResult => ({
  groupId: null,
  levels: [],
});

export type LinkSubgroups = {
  chartSubgroup: number | null;
  vfxSubgroup: number | null;
  scoreSubgroup: number | null;
};

function serializeLinkedLevel(level: Level, subgroups: LinkSubgroups): LinkedLevelDto {
  const diff = level.difficulty;
  return {
    id: level.id,
    song: level.song,
    artist: level.artist,
    suffix: level.suffix ?? null,
    diffId: level.diffId,
    isDeleted: Boolean(level.isDeleted),
    isHidden: Boolean(level.isHidden),
    chartSubgroup: subgroups.chartSubgroup,
    vfxSubgroup: subgroups.vfxSubgroup,
    scoreSubgroup: subgroups.scoreSubgroup,
    difficulty: diff
      ? {
          id: diff.id,
          name: diff.name,
          icon: diff.icon,
          color: diff.color,
          type: diff.type,
        }
      : null,
  };
}

async function withTransaction<T>(
  existing: Transaction | undefined,
  fn: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  if (existing) {
    return fn(existing);
  }
  return sequelize.transaction(fn);
}

const emptySubgroups = (): LinkSubgroups => ({
  chartSubgroup: null,
  vfxSubgroup: null,
  scoreSubgroup: null,
});

async function loadLinkedLevelDtos(
  members: Array<{
    levelId: number;
    chartSubgroup: number | null;
    vfxSubgroup: number | null;
    scoreSubgroup: number | null;
  }>,
  options: {includeHidden: boolean; transaction?: Transaction},
): Promise<LinkedLevelDto[]> {
  const levelIds = members.map((row) => row.levelId);
  if (levelIds.length === 0) {
    return [];
  }

  const subgroupByLevelId = new Map(
    members.map((row) => [
      row.levelId,
      {
        chartSubgroup: row.chartSubgroup ?? null,
        vfxSubgroup: row.vfxSubgroup ?? null,
        scoreSubgroup: row.scoreSubgroup ?? null,
      },
    ]),
  );

  const levels = await Level.findAll({
    where: {id: levelIds},
    attributes: ['id', 'song', 'artist', 'suffix', 'diffId', 'isDeleted', 'isHidden'],
    include: [
      {
        model: Difficulty,
        as: 'difficulty',
        attributes: ['id', 'name', 'icon', 'color', 'type'],
        required: false,
      },
    ],
    order: [['id', 'ASC']],
    transaction: options.transaction,
  });

  return levels
    .filter((level) => {
      if (options.includeHidden) {
        return true;
      }
      return !level.isDeleted && !level.isHidden;
    })
    .map((level) => serializeLinkedLevel(level, subgroupByLevelId.get(level.id) ?? emptySubgroups()));
}

function maxSubgroup(
  members: Array<LinkSubgroups>,
  field: keyof LinkSubgroups,
): number {
  let max = 0;
  for (const row of members) {
    const value = row[field];
    if (typeof value === 'number' && value > max) max = value;
  }
  return max;
}

export type SubgroupField = keyof LinkSubgroups;

/** Ranked 1 is always valid so a lone chart can opt out of song-default pooling. */
export function maxSubgroupOption(memberCount: number): number {
  return Math.max(1, memberCount);
}

export function hasAnySubgroup(row: LinkSubgroups): boolean {
  return row.chartSubgroup != null || row.vfxSubgroup != null || row.scoreSubgroup != null;
}

export function shouldKeepLinkGroup(members: Array<LinkSubgroups>): boolean {
  if (members.length >= 2) return true;
  if (members.length === 1) return hasAnySubgroup(members[0]);
  return false;
}

export function parseSubgroupValue(
  value: unknown,
  memberCount: number,
  field: string,
): number | null {
  const max = maxSubgroupOption(memberCount);
  if (value == null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new LevelLinkError(`${field} must be null or an integer 1–${max}`, 400);
  }
  if (value < 1 || value > max) {
    throw new LevelLinkError(`${field} must be null or an integer 1–${max}`, 400);
  }
  return value;
}

function offsetSubgroup(value: number | null, offset: number): number | null {
  return value == null ? null : value + offset;
}

export async function getLinkedLevels(
  levelId: number,
  options: {includeHidden: boolean} = {includeHidden: false},
): Promise<LinkedLevelsResult> {
  const member = await LevelLinkMember.findOne({where: {levelId}});
  if (!member) {
    return emptyLinkedLevelsResult();
  }

  const members = await LevelLinkMember.findAll({
    where: {groupId: member.groupId},
    attributes: ['levelId', 'chartSubgroup', 'vfxSubgroup', 'scoreSubgroup'],
  });
  const levels = await loadLinkedLevelDtos(members, {
    includeHidden: options.includeHidden,
  });

  if (levels.length < 2 && !options.includeHidden) {
    return emptyLinkedLevelsResult();
  }

  return {
    groupId: member.groupId,
    levels,
  };
}

export async function addLink(
  anchorLevelId: number,
  otherLevelId: number,
  existingTransaction?: Transaction,
): Promise<{groupId: number; merged: boolean; affectedLevelIds: number[]}> {
  if (anchorLevelId === otherLevelId) {
    throw new LevelLinkError('Cannot link a level to itself', 400);
  }

  return withTransaction(existingTransaction, async (transaction) => {
    const [anchor, other] = await Promise.all([
      Level.findByPk(anchorLevelId, {attributes: ['id'], transaction}),
      Level.findByPk(otherLevelId, {attributes: ['id'], transaction}),
    ]);
    if (!anchor || !other) {
      throw new LevelLinkError('Level not found', 404);
    }

    const [anchorMember, otherMember] = await Promise.all([
      LevelLinkMember.findOne({where: {levelId: anchorLevelId}, transaction}),
      LevelLinkMember.findOne({where: {levelId: otherLevelId}, transaction}),
    ]);

    const affectedLevelIds = new Set<number>([anchorLevelId, otherLevelId]);

    if (!anchorMember && !otherMember) {
      const group = await LevelLinkGroup.create({}, {transaction});
      await LevelLinkMember.bulkCreate(
        [
          {groupId: group.id, levelId: anchorLevelId},
          {groupId: group.id, levelId: otherLevelId},
        ],
        {transaction},
      );
      return {groupId: group.id, merged: false, affectedLevelIds: [...affectedLevelIds]};
    }

    if (anchorMember && otherMember) {
      if (anchorMember.groupId === otherMember.groupId) {
        return {
          groupId: anchorMember.groupId,
          merged: false,
          affectedLevelIds: [...affectedLevelIds],
        };
      }

      const [anchorMembers, otherMembers] = await Promise.all([
        LevelLinkMember.findAll({where: {groupId: anchorMember.groupId}, transaction}),
        LevelLinkMember.findAll({where: {groupId: otherMember.groupId}, transaction}),
      ]);
      for (const row of anchorMembers) affectedLevelIds.add(row.levelId);
      for (const row of otherMembers) affectedLevelIds.add(row.levelId);

      const oldGroupId = otherMember.groupId;
      const chartOffset = maxSubgroup(anchorMembers, 'chartSubgroup');
      const vfxOffset = maxSubgroup(anchorMembers, 'vfxSubgroup');
      const scoreOffset = maxSubgroup(anchorMembers, 'scoreSubgroup');
      for (const row of otherMembers) {
        await row.update(
          {
            groupId: anchorMember.groupId,
            chartSubgroup: offsetSubgroup(row.chartSubgroup, chartOffset),
            vfxSubgroup: offsetSubgroup(row.vfxSubgroup, vfxOffset),
            scoreSubgroup: offsetSubgroup(row.scoreSubgroup, scoreOffset),
          },
          {transaction},
        );
      }
      await LevelLinkGroup.destroy({where: {id: oldGroupId}, transaction});
      return {
        groupId: anchorMember.groupId,
        merged: true,
        affectedLevelIds: [...affectedLevelIds],
      };
    }

    const existing = (anchorMember ?? otherMember)!;
    const newLevelId = anchorMember ? otherLevelId : anchorLevelId;
    await LevelLinkMember.create(
      {groupId: existing.groupId, levelId: newLevelId},
      {transaction},
    );
    const allMembers = await LevelLinkMember.findAll({
      where: {groupId: existing.groupId},
      transaction,
    });
    for (const row of allMembers) affectedLevelIds.add(row.levelId);
    return {
      groupId: existing.groupId,
      merged: false,
      affectedLevelIds: [...affectedLevelIds],
    };
  });
}

export async function removeMember(
  anchorLevelId: number,
  memberLevelId: number,
  existingTransaction?: Transaction,
): Promise<{affectedLevelIds: number[]}> {
  return withTransaction(existingTransaction, async (transaction) => {
    const anchorMember = await LevelLinkMember.findOne({
      where: {levelId: anchorLevelId},
      transaction,
    });
    if (!anchorMember) {
      throw new LevelLinkError('Level is not in a link group', 404);
    }

    const member = await LevelLinkMember.findOne({
      where: {levelId: memberLevelId, groupId: anchorMember.groupId},
      transaction,
    });
    if (!member) {
      throw new LevelLinkError('Level is not in this link group', 404);
    }

    const allMembers = await LevelLinkMember.findAll({
      where: {groupId: anchorMember.groupId},
      transaction,
    });
    const affectedLevelIds = allMembers.map((row) => row.levelId);

    await member.destroy({transaction});

    const remaining = allMembers.filter((row) => row.levelId !== memberLevelId);
    if (!shouldKeepLinkGroup(remaining)) {
      await LevelLinkMember.destroy({
        where: {groupId: anchorMember.groupId},
        transaction,
      });
      await LevelLinkGroup.destroy({
        where: {id: anchorMember.groupId},
        transaction,
      });
    }

    return {affectedLevelIds};
  });
}

export async function unlinkLevelForDelete(
  levelId: number,
  transaction: Transaction,
): Promise<{affectedLevelIds: number[]}> {
  const member = await LevelLinkMember.findOne({where: {levelId}, transaction});
  if (!member) {
    return {affectedLevelIds: []};
  }
  return removeMember(levelId, levelId, transaction);
}

export async function updateMemberSubgroups(
  anchorLevelId: number,
  memberLevelId: number,
  flags: Partial<LinkSubgroups>,
): Promise<{affectedLevelIds: number[]}> {
  const fields = (['chartSubgroup', 'vfxSubgroup', 'scoreSubgroup'] as const).filter(
    (field) => Object.prototype.hasOwnProperty.call(flags, field),
  );
  if (fields.length === 0) {
    throw new LevelLinkError(
      'Request must include chartSubgroup, vfxSubgroup, and/or scoreSubgroup',
      400,
    );
  }

  return withTransaction(undefined, async (transaction) => {
    let anchorMember = await LevelLinkMember.findOne({
      where: {levelId: anchorLevelId},
      transaction,
    });
    if (!anchorMember) {
      if (memberLevelId !== anchorLevelId) {
        throw new LevelLinkError('Level is not in a link group', 404);
      }
      const group = await LevelLinkGroup.create({}, {transaction});
      anchorMember = await LevelLinkMember.create(
        {
          groupId: group.id,
          levelId: anchorLevelId,
          chartSubgroup: null,
          vfxSubgroup: null,
          scoreSubgroup: null,
        },
        {transaction},
      );
    }

    const members = await LevelLinkMember.findAll({
      where: {groupId: anchorMember.groupId},
      transaction,
    });
    const member = members.find((row) => row.levelId === memberLevelId);
    if (!member) {
      throw new LevelLinkError('Level is not in this link group', 404);
    }

    const memberCount = members.length;
    const updates: Partial<LinkSubgroups> = {};
    for (const field of fields) {
      updates[field] = parseSubgroupValue(flags[field], memberCount, field);
    }
    await member.update(updates, {transaction});

    const nextMembers = members.map((row) => (row.levelId === member.levelId ? member : row));
    if (!shouldKeepLinkGroup(nextMembers)) {
      await LevelLinkMember.destroy({
        where: {groupId: anchorMember.groupId},
        transaction,
      });
      await LevelLinkGroup.destroy({
        where: {id: anchorMember.groupId},
        transaction,
      });
    }

    return {affectedLevelIds: members.map((row) => row.levelId)};
  });
}
