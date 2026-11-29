import {QueryTypes, type Transaction} from 'sequelize';
import {getSequelizeForModelGroup} from '@/config/db.js';
import {BadgeAwardRequest, BadgeDefinition, BadgeState} from '@/models/badges/index.js';
import Creator from '@/models/credits/Creator.js';
import Player from '@/models/players/Player.js';
import User from '@/models/auth/User.js';
import {permissionFlags} from '@/config/constants.js';
import {hasFlag} from '@/misc/utils/auth/permissionUtils.js';
import {parseLargeText} from '@/misc/utils/textLimits.js';
import {isBannedUntilExpired, isPermissionBanActive} from '@/server/services/accounts/playerBanUtils.js';
import { getVideoProvider } from '@/misc/utils/data/videoLinkParts.js';
import {
  cleanVideoUrl,
  resolveSubmissionVideoUrl,
} from '@/server/routes/v2/misc/form/shared/videoUrl.js';
import {definitionFromRow, type DefinitionRow} from '../jobs/definitions.js';
import {nextAwardState, undoAwardState, type StoredBadge} from '../engine/grant.js';
import {evaluateOwnerManuals, ownerMatchesManual} from '../present/match.js';
import {echoBadgeAwardRequest} from './echo.js';
import type {BadgeDraft} from '../engine/params.js';

export class BadgeAwardRequestError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'BadgeAwardRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Viewer = {
  id: string;
  playerId?: number | null;
  permissionFlags?: bigint | number | string | null;
};

type EvidencePass = {
  id: number;
  videoLink: string | null;
  playerId: number;
  levelId: number;
  song: string;
  artist: string;
};

const AWARD_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
type AwardStatus = (typeof AWARD_STATUSES)[number];

function db() {
  return getSequelizeForModelGroup('badges');
}

function viewerFlags(user: Viewer | null | undefined): bigint {
  if (user?.permissionFlags == null || user.permissionFlags === '') return 0n;
  try {
    return BigInt(user.permissionFlags);
  } catch {
    return 0n;
  }
}

function asId(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function readReason(raw: unknown): string {
  const parsed = parseLargeText(raw, { required: true, label: 'Reason' });
  if (!parsed.ok) {
    throw new BadgeAwardRequestError(
      400,
      parsed.code === 'length' ? 'reason_length' : 'reason',
      parsed.message,
      { max: parsed.max },
    );
  }
  return parsed.value;
}

function readNote(raw: unknown): string | null {
  if (raw == null) return null;
  const parsed = parseLargeText(raw, { required: false, label: 'Note' });
  if (!parsed.ok) {
    throw new BadgeAwardRequestError(400, 'note', parsed.message, { max: parsed.max });
  }
  return parsed.value || null;
}

async function loadViewerPlayer(user: Viewer): Promise<Player | null> {
  if (!user.playerId) return null;
  return Player.findByPk(user.playerId, { attributes: ['id', 'bannedUntil', 'rerateRequestBannedUntil', 'isBanned'] });
}

function assertAccountAllowed(user: Viewer, player: Player | null) {
  if (!hasFlag(viewerFlags(user), permissionFlags.EMAIL_VERIFIED)) {
    throw new BadgeAwardRequestError(403, 'email', 'Email verification is required');
  }
  if (isPermissionBanActive(viewerFlags(user), player?.bannedUntil ?? null)) {
    throw new BadgeAwardRequestError(403, 'account_ban', 'This account is banned');
  }
}

function assertRerateBanClear(user: Viewer, player: Player | null) {
  if (!hasFlag(viewerFlags(user), permissionFlags.RERATE_REQUEST_BANNED)) return;
  if (isBannedUntilExpired(player?.rerateRequestBannedUntil ?? null)) return;
  throw new BadgeAwardRequestError(403, 'rerate_ban', 'This account cannot submit rerate requests');
}

async function assertOwnsOwner(user: Viewer, audience: 'player' | 'creator', ownerId: number) {
  if (audience === 'player') {
    if (Number(user.playerId) !== ownerId) {
      throw new BadgeAwardRequestError(403, 'forbidden', 'You can only request awards for your own player');
    }
    return;
  }
  const creator = await Creator.findOne({ where: { id: ownerId, userId: user.id }, attributes: ['id'] });
  if (!creator) {
    throw new BadgeAwardRequestError(403, 'forbidden', 'You can only request awards for your own creator');
  }
}

async function loadManualDefinition(definitionId: number, audience: 'player' | 'creator'): Promise<BadgeDraft> {
  const row = await BadgeDefinition.findByPk(definitionId);
  if (!row || !row.enabled) {
    throw new BadgeAwardRequestError(404, 'missing_badge', 'Badge not found');
  }
  if (row.audience !== audience) {
    throw new BadgeAwardRequestError(400, 'audience', 'This badge is for a different audience');
  }
  if (row.grantMode !== 'manualLock') {
    throw new BadgeAwardRequestError(400, 'grant', 'This badge is not awarded by request');
  }
  const def = definitionFromRow(row.get({ plain: true }) as DefinitionRow);
  if (!def?.id) {
    throw new BadgeAwardRequestError(400, 'badge', 'This badge cannot be requested');
  }
  return def;
}

export async function ownerMatchesBadge(
  audience: 'player' | 'creator',
  ownerId: number,
  def: BadgeDraft,
): Promise<boolean> {
  const results = await evaluateOwnerManuals(audience, ownerId, [def]);
  const result = def.id ? results.get(def.id) : undefined;
  return result ? ownerMatchesManual(result) : false;
}

async function assertExpressionMatches(
  audience: 'player' | 'creator',
  ownerId: number,
  def: BadgeDraft,
) {
  if (await ownerMatchesBadge(audience, ownerId, def)) return;
  throw new BadgeAwardRequestError(400, 'unmatched', 'This player does not match the badge yet');
}

async function resolveVideo(raw: unknown): Promise<string | null> {
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    throw new BadgeAwardRequestError(400, 'video', 'Video URL is invalid');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const { url } = await resolveSubmissionVideoUrl(trimmed);
    const cleaned = cleanVideoUrl(url);
    if (!cleaned || !getVideoProvider(cleaned)) {
      throw new BadgeAwardRequestError(400, 'video', 'Video URL must be a YouTube, Bilibili, or Douyin link');
    }
    return cleaned;
  } catch (error) {
    if (error instanceof BadgeAwardRequestError) throw error;
    throw new BadgeAwardRequestError(400, 'video', 'Video URL must be a YouTube, Bilibili, or Douyin link');
  }
}

async function loadEvidencePass(
  passId: number,
  audience: 'player' | 'creator',
  ownerId: number,
): Promise<EvidencePass> {
  const rows = await db().query<EvidencePass>(
    `SELECT p.id, p.videoLink, p.playerId, p.levelId, l.song, l.artist
     FROM passes p
     INNER JOIN levels l ON l.id = p.levelId AND l.isDeleted = 0 AND l.isHidden = 0
     WHERE p.id = :passId AND IFNULL(p.isDeleted, 0) = 0 AND IFNULL(p.isHidden, 0) = 0`,
    { replacements: { passId }, type: QueryTypes.SELECT },
  );
  const pass = rows[0];
  if (!pass) {
    throw new BadgeAwardRequestError(400, 'pass', 'Pass not found');
  }
  if (audience === 'player' && Number(pass.playerId) !== ownerId) {
    throw new BadgeAwardRequestError(400, 'pass_owner', 'That pass does not belong to this player');
  }
  if (audience === 'creator') {
    const credit = await db().query<{ creatorId: number }>(
      `SELECT creatorId FROM level_credits
       WHERE levelId = :levelId AND creatorId = :ownerId AND role IN ('charter', 'vfxer')
       LIMIT 1`,
      { replacements: { levelId: pass.levelId, ownerId }, type: QueryTypes.SELECT },
    );
    if (!credit[0]) {
      throw new BadgeAwardRequestError(400, 'pass_credit', 'That pass is not on a chart this creator credited');
    }
  }
  return {
    id: Number(pass.id),
    videoLink: pass.videoLink || null,
    playerId: Number(pass.playerId),
    levelId: Number(pass.levelId),
    song: pass.song || '',
    artist: pass.artist || '',
  };
}

async function parseEvidence(
  body: Record<string, unknown>,
  audience: 'player' | 'creator',
  ownerId: number,
  options: { required?: boolean } = {},
): Promise<{ passId: number | null; videoUrl: string | null; pass: EvidencePass | null }> {
  const passId = body.passId == null || body.passId === '' ? null : asId(body.passId);
  if (body.passId != null && body.passId !== '' && passId == null) {
    throw new BadgeAwardRequestError(400, 'pass', 'Pass is invalid');
  }
  const videoUrl = await resolveVideo(body.videoUrl);
  if (options.required !== false && !passId && !videoUrl) {
    throw new BadgeAwardRequestError(400, 'evidence', 'Choose a pass, a video, or both');
  }
  const pass = passId ? await loadEvidencePass(passId, audience, ownerId) : null;
  return { passId, videoUrl, pass };
}

async function assertOwnerExists(audience: 'player' | 'creator', ownerId: number) {
  if (audience === 'player') {
    const row = await Player.findByPk(ownerId, { attributes: ['id'] });
    if (!row) throw new BadgeAwardRequestError(404, 'missing_owner', 'Player not found');
    return;
  }
  const row = await Creator.findByPk(ownerId, { attributes: ['id'] });
  if (!row) throw new BadgeAwardRequestError(404, 'missing_owner', 'Creator not found');
}

function readStaffReason(raw: unknown): string {
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return 'Staff grant';
  return readReason(raw);
}

function parseDecision(raw: unknown): AwardStatus | null {
  if (raw == null || raw === '') return null;
  if (AWARD_STATUSES.includes(raw as AwardStatus)) return raw as AwardStatus;
  throw new BadgeAwardRequestError(400, 'decision', 'Decision must be pending, approved, rejected, or withdrawn');
}

function displayVideoUrl(videoUrl: string | null | undefined, pass: EvidencePass | null): string {
  return (videoUrl || '').trim() || (pass?.videoLink || '').trim();
}

async function ownerLabel(audience: 'player' | 'creator', ownerId: number): Promise<string> {
  if (audience === 'player') {
    const row = await Player.findByPk(ownerId, { attributes: ['name'] });
    return row?.name || `Player #${ownerId}`;
  }
  const row = await Creator.findByPk(ownerId, { attributes: ['name'] });
  return row?.name || `Creator #${ownerId}`;
}

async function requesterName(userId: string): Promise<string> {
  const row = await User.findByPk(userId, { attributes: ['nickname', 'username'] });
  return row?.nickname || row?.username || 'TUF user';
}

function asIso(value: Date | string | null | undefined): string | null {
  if (value == null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function asIdList(value: unknown): number[] {
  if (Array.isArray(value)) return value.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (typeof value === 'string') {
    try {
      return asIdList(JSON.parse(value));
    } catch {
      return [];
    }
  }
  return [];
}

function asStored(row: BadgeState | null): StoredBadge | null {
  if (!row) return null;
  return {
    tier: Number(row.tier) || 0,
    credit: Number(row.credit) || 0,
    barFrom: Number(row.barFrom) || 0,
    barTo: Number(row.barTo) || 0,
    barValue: Number(row.barValue) || 0,
    provingPassIds: asIdList(row.provingPassIds),
    earnedAt: asIso(row.earnedAt),
    tierLabel: row.tierLabel,
    snapshotIds: row.snapshotIds == null ? null : asIdList(row.snapshotIds),
  };
}

function readBadgeDescription(display: unknown): string | null {
  if (!display || typeof display !== 'object') return null;
  const value = (display as { description?: unknown }).description;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text || null;
}

export type SerializedAwardRequest = {
  id: number;
  definitionId: number;
  badgeName: string;
  badgeDescription: string | null;
  ownerType: 'player' | 'creator';
  ownerId: number;
  ownerName: string;
  requesterUserId: string;
  requesterName: string;
  passId: number | null;
  pass: { id: number; videoLink: string | null; level: { id: number; song: string; artist: string } } | null;
  videoUrl: string;
  embedUrl: string;
  reason: string;
  status: AwardStatus;
  publicNote: string | null;
  internalNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  lastActorUserId: string | null;
};

async function serializeAwardRequest(
  request: BadgeAwardRequest,
  options: { includeInternal: boolean },
): Promise<SerializedAwardRequest> {
  const def = await BadgeDefinition.findByPk(request.definitionId, { attributes: ['name', 'display'] });
  const pass = request.passId
    ? await loadEvidencePass(request.passId, request.ownerType, request.ownerId).catch(() => null)
    : null;
  const videoUrl = request.videoUrl || '';
  return {
    id: request.id,
    definitionId: request.definitionId,
    badgeName: def?.name || `Badge #${request.definitionId}`,
    badgeDescription: readBadgeDescription(def?.display),
    ownerType: request.ownerType,
    ownerId: request.ownerId,
    ownerName: await ownerLabel(request.ownerType, request.ownerId),
    requesterUserId: request.requesterUserId,
    requesterName: await requesterName(request.requesterUserId),
    passId: request.passId,
    pass: pass
      ? {
          id: pass.id,
          videoLink: pass.videoLink,
          level: { id: pass.levelId, song: pass.song, artist: pass.artist },
        }
      : null,
    videoUrl,
    embedUrl: displayVideoUrl(videoUrl, pass),
    reason: request.reason,
    status: request.status,
    publicNote: request.publicNote,
    internalNote: options.includeInternal ? request.internalNote : null,
    createdAt: asIso(request.createdAt) || new Date().toISOString(),
    resolvedAt: asIso(request.resolvedAt),
    lastActorUserId: request.lastActorUserId,
  };
}

export async function createAwardRequest(
  user: Viewer,
  audience: 'player' | 'creator',
  ownerId: number,
  body: Record<string, unknown>,
): Promise<SerializedAwardRequest> {
  const player = await loadViewerPlayer(user);
  assertAccountAllowed(user, player);
  assertRerateBanClear(user, player);
  await assertOwnsOwner(user, audience, ownerId);
  const definitionId = asId(body.definitionId);
  if (!definitionId) {
    throw new BadgeAwardRequestError(400, 'badge', 'Badge is required');
  }
  const def = await loadManualDefinition(definitionId, audience);
  await assertExpressionMatches(audience, ownerId, def);
  const evidence = await parseEvidence(body, audience, ownerId);
  const request = await BadgeAwardRequest.create({
    definitionId,
    requesterUserId: user.id,
    ownerType: audience,
    ownerId,
    passId: evidence.passId,
    videoUrl: evidence.videoUrl,
    reason: readReason(body.reason),
    status: 'pending',
  });
  await echoBadgeAwardRequest({
    request,
    badgeName: def.name,
    ownerLabel: await ownerLabel(audience, ownerId),
    videoUrl: displayVideoUrl(evidence.videoUrl, evidence.pass),
  });
  return serializeAwardRequest(request, { includeInternal: false });
}

export async function updateOwnAwardRequest(
  user: Viewer,
  requestId: number,
  body: Record<string, unknown>,
): Promise<SerializedAwardRequest> {
  const request = await BadgeAwardRequest.findByPk(requestId);
  if (!request) throw new BadgeAwardRequestError(404, 'missing', 'Request not found');
  if (request.requesterUserId !== user.id) {
    throw new BadgeAwardRequestError(403, 'forbidden', 'You cannot edit this request');
  }
  if (request.status !== 'pending') {
    throw new BadgeAwardRequestError(409, 'locked', 'Only a pending request can be edited');
  }
  const player = await loadViewerPlayer(user);
  assertAccountAllowed(user, player);
  assertRerateBanClear(user, player);
  const def = await loadManualDefinition(request.definitionId, request.ownerType);
  await assertExpressionMatches(request.ownerType, request.ownerId, def);
  const evidence = await parseEvidence(
    {
      passId: body.passId === undefined ? request.passId : body.passId,
      videoUrl: body.videoUrl === undefined ? request.videoUrl : body.videoUrl,
    },
    request.ownerType,
    request.ownerId,
  );
  await request.update({
    passId: evidence.passId,
    videoUrl: evidence.videoUrl,
    reason: body.reason === undefined ? request.reason : readReason(body.reason),
  });
  return serializeAwardRequest(request, { includeInternal: false });
}

export async function withdrawOwnAwardRequest(user: Viewer, requestId: number): Promise<SerializedAwardRequest> {
  const request = await BadgeAwardRequest.findByPk(requestId);
  if (!request) throw new BadgeAwardRequestError(404, 'missing', 'Request not found');
  if (request.requesterUserId !== user.id) {
    throw new BadgeAwardRequestError(403, 'forbidden', 'You cannot withdraw this request');
  }
  if (request.status !== 'pending') {
    throw new BadgeAwardRequestError(409, 'locked', 'Only a pending request can be withdrawn');
  }
  await request.update({
    status: 'withdrawn',
    lastActorUserId: user.id,
    resolvedAt: new Date(),
  });
  return serializeAwardRequest(request, { includeInternal: false });
}

export async function listAwardRequests(query: {
  status?: string;
}): Promise<SerializedAwardRequest[]> {
  const status = query.status === 'all' || query.status === ''
    ? null
    : AWARD_STATUSES.includes(query.status as AwardStatus)
      ? (query.status as AwardStatus)
      : 'pending';
  const requests = await BadgeAwardRequest.findAll({
    ...(status ? { where: { status } } : {}),
    order: [['id', 'DESC']],
    limit: 200,
  });
  return Promise.all(requests.map((request) => serializeAwardRequest(request, { includeInternal: true })));
}

async function writeAward(
  def: BadgeDraft,
  ownerType: 'player' | 'creator',
  ownerId: number,
  passId: number | null,
  transaction: Transaction,
) {
  const existing = await BadgeState.findOne({
    where: { ownerType, ownerId, definitionId: def.id },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const next = nextAwardState(
    asStored(existing),
    def.tierLabels,
    passId,
    new Date().toISOString(),
  );
  const fields = {
    tier: next.tier,
    credit: next.credit,
    barFrom: next.barFrom,
    barTo: next.barTo,
    barValue: next.barValue,
    provingPassIds: next.provingPassIds,
    earnedAt: next.earnedAt ? new Date(next.earnedAt) : new Date(),
    tierLabel: next.tierLabel,
    snapshotIds: next.snapshotIds,
  };
  if (existing) {
    await existing.update(fields, { transaction });
    return;
  }
  await BadgeState.create({
    ownerType,
    ownerId,
    definitionId: def.id,
    ...fields,
  }, { transaction });
}

async function undoAward(
  def: BadgeDraft,
  ownerType: 'player' | 'creator',
  ownerId: number,
  transaction: Transaction,
) {
  const existing = await BadgeState.findOne({
    where: { ownerType, ownerId, definitionId: def.id },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!existing) return;
  const next = undoAwardState(asStored(existing), def.tierLabels);
  await existing.update({
    tier: next.tier,
    credit: next.credit,
    barFrom: next.barFrom,
    barTo: next.barTo,
    barValue: next.barValue,
    provingPassIds: next.provingPassIds,
    earnedAt: next.earnedAt ? new Date(next.earnedAt) : null,
    tierLabel: next.tierLabel,
    snapshotIds: next.snapshotIds,
  }, { transaction });
}

export async function decideAwardRequest(
  user: Viewer,
  requestId: number,
  body: Record<string, unknown>,
): Promise<SerializedAwardRequest> {
  const decided = await db().transaction(async (transaction) => {
    const request = await BadgeAwardRequest.findByPk(requestId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!request) throw new BadgeAwardRequestError(404, 'missing', 'Request not found');
    const decision = parseDecision(body.decision) ?? request.status;
    const publicNote = body.publicNote === undefined ? request.publicNote : readNote(body.publicNote);
    const internalNote = body.internalNote === undefined ? request.internalNote : readNote(body.internalNote);
    const reason = body.reason === undefined
      ? request.reason
      : (typeof body.reason === 'string' && !body.reason.trim()
        ? request.reason
        : readReason(body.reason));
    const evidence = (body.passId !== undefined || body.videoUrl !== undefined)
      ? await parseEvidence(
        {
          passId: body.passId === undefined ? request.passId : body.passId,
          videoUrl: body.videoUrl === undefined ? request.videoUrl : body.videoUrl,
        },
        request.ownerType,
        request.ownerId,
        { required: false },
      )
      : null;
    const wasApproved = request.status === 'approved';
    const willApprove = decision === 'approved';
    if (wasApproved !== willApprove) {
      const def = await loadManualDefinition(request.definitionId, request.ownerType);
      if (willApprove) {
        await writeAward(def, request.ownerType, request.ownerId, evidence?.passId ?? request.passId, transaction);
      } else {
        await undoAward(def, request.ownerType, request.ownerId, transaction);
      }
    }
    await request.update({
      status: decision,
      publicNote,
      internalNote,
      reason,
      ...(evidence
        ? { passId: evidence.passId, videoUrl: evidence.videoUrl }
        : {}),
      lastActorUserId: user.id,
      resolvedAt: decision === 'pending' ? null : (request.resolvedAt || new Date()),
    }, { transaction });
    return request;
  });
  return serializeAwardRequest(decided, { includeInternal: true });
}

export async function createStaffGrant(
  user: Viewer,
  body: Record<string, unknown>,
): Promise<SerializedAwardRequest> {
  const audience = body.ownerType === 'creator' ? 'creator' : 'player';
  const ownerId = asId(body.ownerId);
  const definitionId = asId(body.definitionId);
  if (!ownerId) throw new BadgeAwardRequestError(400, 'owner', 'Owner is required');
  if (!definitionId) throw new BadgeAwardRequestError(400, 'badge', 'Badge is required');
  await assertOwnerExists(audience, ownerId);
  const def = await loadManualDefinition(definitionId, audience);
  const evidence = await parseEvidence(body, audience, ownerId, { required: false });
  const created = await db().transaction(async (transaction) => {
    const request = await BadgeAwardRequest.create({
      definitionId,
      requesterUserId: user.id,
      ownerType: audience,
      ownerId,
      passId: evidence.passId,
      videoUrl: evidence.videoUrl,
      reason: readStaffReason(body.reason),
      status: 'pending',
      publicNote: readNote(body.publicNote),
      internalNote: readNote(body.internalNote),
    }, { transaction });
    const decision = parseDecision(body.decision) ?? 'approved';
    if (decision === 'approved') {
      await writeAward(def, audience, ownerId, evidence.passId, transaction);
    }
    await request.update({
      status: decision,
      lastActorUserId: user.id,
      resolvedAt: decision === 'pending' ? null : new Date(),
    }, { transaction });
    return request;
  });
  return serializeAwardRequest(created, { includeInternal: true });
}

export async function getStaffAwardRequest(requestId: number): Promise<SerializedAwardRequest> {
  const request = await BadgeAwardRequest.findByPk(requestId);
  if (!request) throw new BadgeAwardRequestError(404, 'missing', 'Request not found');
  return serializeAwardRequest(request, { includeInternal: true });
}

export async function getOwnAwardRequest(user: Viewer, requestId: number): Promise<SerializedAwardRequest> {
  const request = await BadgeAwardRequest.findByPk(requestId);
  if (!request) throw new BadgeAwardRequestError(404, 'missing', 'Request not found');
  if (request.requesterUserId !== user.id) {
    throw new BadgeAwardRequestError(403, 'forbidden', 'You cannot view this request');
  }
  return serializeAwardRequest(request, { includeInternal: false });
}

export async function listEvidencePasses(
  user: Viewer,
  audience: 'player' | 'creator',
  ownerId: number,
  query: string,
  options: { requireOwner?: boolean } = {},
): Promise<EvidencePass[]> {
  if (options.requireOwner !== false) await assertOwnsOwner(user, audience, ownerId);
  const needle = query.trim();
  const replacements: Record<string, unknown> = { ownerId };
  const search = needle
    ? 'AND (l.song LIKE :needle OR l.artist LIKE :needle OR CAST(p.id AS CHAR) = :exact)'
    : '';
  if (needle) {
    replacements.needle = `%${needle.replace(/[%_]/g, '')}%`;
    replacements.exact = needle;
  }
  const ownerClause = audience === 'player'
    ? 'p.playerId = :ownerId'
    : `EXISTS (
        SELECT 1 FROM level_credits c
        WHERE c.levelId = p.levelId AND c.creatorId = :ownerId AND c.role IN ('charter', 'vfxer')
      )`;
  const rows = await db().query<EvidencePass>(
    `SELECT p.id, p.videoLink, p.playerId, p.levelId, l.song, l.artist
     FROM passes p
     INNER JOIN levels l ON l.id = p.levelId AND l.isDeleted = 0 AND l.isHidden = 0
     WHERE ${ownerClause}
       AND IFNULL(p.isDeleted, 0) = 0 AND IFNULL(p.isHidden, 0) = 0
       ${search}
     ORDER BY p.id DESC
     LIMIT 30`,
    { replacements, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: Number(row.id),
    videoLink: row.videoLink || null,
    playerId: Number(row.playerId),
    levelId: Number(row.levelId),
    song: row.song || '',
    artist: row.artist || '',
  }));
}
