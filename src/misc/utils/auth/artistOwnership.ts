import type {NextFunction, Request, Response} from 'express';
import {Op, type Transaction} from 'sequelize';
import Artist from '@/models/artists/Artist.js';
import Song from '@/models/songs/Song.js';
import SongCredit from '@/models/songs/SongCredit.js';
import User from '@/models/auth/User.js';
import {hasFlag} from '@/misc/utils/auth/permissionUtils.js';
import {permissionFlags} from '@/config/constants.js';

const USER_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ASSIGNED_USER_ATTRIBUTES = ['id', 'username', 'nickname', 'avatarUrl'] as const;

export const ARTIST_STAFF_WRITE_KEYS = ['name', 'verificationState', 'tufVerified'] as const;
export const SONG_STAFF_WRITE_KEYS = [
  'name',
  'verificationState',
  'tufVerified',
  'dedupeClears',
  'durationMs',
] as const;

export async function loadOwnedArtistIds(userId: string): Promise<number[]> {
  const rows = await Artist.findAll({
    where: {userId},
    attributes: ['id'],
    order: [['id', 'ASC']],
  });
  return rows.map((row) => row.id);
}

export function artistOwnershipFields(artistIds: number[]): {
  artistIds: number[];
  artistId: number | null;
} {
  return {
    artistIds,
    artistId: artistIds.length > 0 ? artistIds[0] : null,
  };
}

export function isSuperAdminRequest(req: Request): boolean {
  return Boolean(req.user && hasFlag(req.user, permissionFlags.SUPER_ADMIN));
}

export function bodyHasKeys(body: unknown, keys: readonly string[]): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const rec = body as Record<string, unknown>;
  return keys.some((key) => Object.prototype.hasOwnProperty.call(rec, key));
}

export function parsePositiveIntParam(raw: string | undefined): number | null {
  const id = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  return id;
}

export async function findUserByUserOrPlayerId(
  userOrPlayerId: string,
  transaction?: Transaction,
): Promise<User | null> {
  const opts = transaction ? {transaction} : {};
  if (USER_UUID_RE.test(userOrPlayerId)) {
    return User.findByPk(userOrPlayerId, opts);
  }
  const playerId = Number.parseInt(userOrPlayerId, 10);
  if (!Number.isFinite(playerId) || playerId <= 0) return null;
  return User.findOne({where: {playerId}, ...opts});
}

export async function loadAssignedUser(userId: string | null | undefined) {
  if (!userId) return null;
  return User.findByPk(userId, {attributes: [...ASSIGNED_USER_ATTRIBUTES]});
}

export async function requireArtistOwnerOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.user?.id) {
    res.status(401).json({error: 'Unauthorized'});
    return;
  }
  if (isSuperAdminRequest(req)) {
    next();
    return;
  }
  const artistId = parsePositiveIntParam(req.params.id);
  if (artistId == null) {
    res.status(400).json({error: 'Invalid artist id'});
    return;
  }
  const artist = await Artist.findByPk(artistId, {attributes: ['id', 'userId']});
  if (!artist) {
    res.status(404).json({error: 'Artist not found'});
    return;
  }
  if (artist.userId !== req.user.id) {
    res.status(403).json({error: 'Forbidden'});
    return;
  }
  next();
}

export async function requireSongOwnerOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.user?.id) {
    res.status(401).json({error: 'Unauthorized'});
    return;
  }
  if (isSuperAdminRequest(req)) {
    next();
    return;
  }
  const songId = parsePositiveIntParam(req.params.id);
  if (songId == null) {
    res.status(400).json({error: 'Invalid song id'});
    return;
  }
  const song = await Song.findByPk(songId, {attributes: ['id']});
  if (!song) {
    res.status(404).json({error: 'Song not found'});
    return;
  }
  const ownedIds = await loadOwnedArtistIds(req.user.id);
  if (ownedIds.length === 0) {
    res.status(403).json({error: 'Forbidden'});
    return;
  }
  const credit = await SongCredit.findOne({
    where: {songId, artistId: {[Op.in]: ownedIds}},
    attributes: ['id'],
  });
  if (!credit) {
    res.status(403).json({error: 'Forbidden'});
    return;
  }
  next();
}
