import {Op, Transaction} from 'sequelize';
import sequelize from '@/config/db.js';
import Player from '@/models/players/Player.js';
import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import Rule from '@/models/rules/Rule.js';
import RuleGroup from '@/models/rules/RuleGroup.js';
import RuleGroupLocale from '@/models/rules/RuleGroupLocale.js';
import RuleLocale from '@/models/rules/RuleLocale.js';
import RuleAction from '@/models/rules/RuleAction.js';
import RuleIncident from '@/models/rules/RuleIncident.js';
import PlayerSanction from '@/models/rules/PlayerSanction.js';
import LevelRuleAssignment from '@/models/rules/LevelRuleAssignment.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {
  finalizePlayerBanSideEffects,
  setPlayerBanStatus,
  type SanctionCloseReason,
} from '@/server/services/accounts/PlayerBanService.js';
import {safeTransactionRollback} from '@/misc/utils/Utility.js';
import {ensurePassOtherRuleId, loadPassPolicy} from '@/server/services/rules/ruleCatalogService.js';
import {
  addMonths,
  banStateOf,
  composeActionReason,
  countActivePoints,
  decideThreshold,
  hasWarningStackingLock,
  incidentReasonLine,
  otherReasonNeedsExplanation,
  pickLocale,
  resolvePunishment,
  warningWindow,
  type PunishmentKind,
  type ResolvedPunishment,
} from '@/server/services/rules/rulePolicy.js';

export class RuleActionError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'RuleActionError';
    this.status = status;
  }
}

type LoadedRule = {
  id: number;
  slug: string;
  title: string;
  body: string;
  groupSlug: string;
  groupTitle: string;
  punishment: ResolvedPunishment;
};

type RuleWithText = Rule & {
  group?: RuleGroup & {locales?: RuleGroupLocale[]};
  locales?: RuleLocale[];
};

function localePair(locales: Array<{languageCode: string; title: string; body?: string | null}> | undefined, fallback: string) {
  const locale = pickLocale(locales ?? [], 'en');
  return {
    title: locale?.title || fallback,
    body: 'body' in (locale ?? {}) ? (locale as {body?: string | null})?.body || '' : '',
  };
}

async function loadPassOffenseRules(ruleIds: number[]): Promise<LoadedRule[]> {
  const unique = [...new Set(ruleIds)];
  if (!unique.length) return [];
  const rows = await Rule.findAll({
    where: {id: {[Op.in]: unique}},
    include: [
      {model: RuleGroup, as: 'group', include: [{model: RuleGroupLocale, as: 'locales'}]},
      {model: RuleLocale, as: 'locales'},
    ],
  }) as RuleWithText[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return unique.map((id) => {
    const row = byId.get(id);
    const group = row?.group;
    if (!row || !group || !row.enabled || !group.enabled || group.scope !== 'pass' || group.role !== 'offense') {
      throw new RuleActionError(400, 'One or more rules cannot be applied to a clear');
    }
    const text = localePair(row.locales, row.slug);
    const groupText = localePair(group.locales, group.slug);
    return {
      id: row.id,
      slug: row.slug,
      title: text.title,
      body: text.body,
      groupSlug: group.slug,
      groupTitle: groupText.title,
      punishment: resolvePunishment(group, row),
    };
  });
}

function actionNeedsPlayer(kind: PunishmentKind, skipWarningPoints: boolean): boolean {
  if (kind === 'permanent') return true;
  return kind === 'warnings' && !skipWarningPoints;
}

export async function assertPassRulesApplicable(
  ruleIds: number[],
  playerId: number | null,
  note: string | null = null,
  skipWarningPoints = false,
): Promise<void> {
  const rules = await loadPassOffenseRules(ruleIds);
  if (otherReasonNeedsExplanation(rules.map((rule) => rule.slug), note)) {
    throw new RuleActionError(400, 'Explain the other reason in the note');
  }
  if (rules.some((rule) => actionNeedsPlayer(rule.punishment.kind, skipWarningPoints)) && !playerId) {
    throw new RuleActionError(400, 'Assign a player before applying a warning or ban');
  }
  if (playerId) {
    const player = await Player.findByPk(playerId, {attributes: ['id']});
    if (!player) throw new RuleActionError(404, 'Player not found');
  }
}

async function banUntil(now: Date, months: number | null, from = now): Promise<Date | null> {
  if (months == null) return null;
  return addMonths(from, months);
}

export type WarningsSkippedReason = 'opt_out' | 'cooldown' | null;

export async function applyPassRules(input: {
  ruleIds: number[];
  playerId: number | null;
  actorId: string | null;
  submissionId?: number | null;
  passId?: number | null;
  note?: string | null;
  includeOther?: boolean;
  skipWarningPoints?: boolean;
  transaction?: Transaction;
}): Promise<{reasonText: string; banPlayer: Player | null; warningsSkipped: WarningsSkippedReason}> {
  const ruleIds = input.includeOther
    ? await ensurePassOtherRuleId(input.ruleIds.slice(0, 39))
    : input.ruleIds;
  const skipWarningPoints = input.skipWarningPoints === true;
  const external = input.transaction;
  const transaction = external ?? await sequelize.transaction();
  let banPlayer: Player | null = null;
  try {
    const rules = await loadPassOffenseRules(ruleIds);
    if (!rules.length) throw new RuleActionError(400, 'Choose at least one rule');
    if (otherReasonNeedsExplanation(rules.map((rule) => rule.slug), input.note)) {
      throw new RuleActionError(400, 'Explain the other reason in the note');
    }
    const needsPlayer = rules.some((rule) => actionNeedsPlayer(rule.punishment.kind, skipWarningPoints));
    if (needsPlayer && !input.playerId) {
      throw new RuleActionError(400, 'Assign a player before applying a warning or ban');
    }
    const player = input.playerId
      ? await Player.findByPk(input.playerId, {transaction, lock: transaction.LOCK.UPDATE})
      : null;
    if (input.playerId && !player) throw new RuleActionError(404, 'Player not found');

    const policy = await loadPassPolicy();
    const now = new Date();
    const hasPermanent = rules.some((rule) => rule.punishment.kind === 'permanent');
    const hasWarningRules = rules.some((rule) => rule.punishment.kind === 'warnings');
    const existing = player
      ? await RuleIncident.findAll({
        where: {playerId: player.id, status: {[Op.in]: ['pending', 'active']}},
        attributes: ['status', 'pointsApplied', 'activatesAt'],
        transaction,
      })
      : [];
    const stackingLock = hasWarningStackingLock(existing, now);
    const skipPoints = !hasPermanent && hasWarningRules && (skipWarningPoints || stackingLock);
    let warningsSkipped: WarningsSkippedReason = null;
    if (skipPoints) {
      warningsSkipped = skipWarningPoints ? 'opt_out' : 'cooldown';
    }
    const action = await RuleAction.create({
      scope: 'pass',
      playerId: player?.id ?? null,
      submissionId: input.submissionId ?? null,
      passId: input.passId ?? null,
      actorUserId: input.actorId,
      note: input.note?.trim() || null,
    }, {transaction});

    let appliedPoints = 0;
    for (const rule of rules) {
      const kind = rule.punishment.kind;
      const wantsWarning = kind === 'warnings' && !hasPermanent;
      const counts = wantsWarning && !skipPoints;
      const window = counts ? warningWindow(now, policy.graceHours, policy.warningTtlMonths) : null;
      if (counts) appliedPoints += rule.punishment.warningPoints;
      await RuleIncident.create({
        actionId: action.id,
        playerId: player?.id ?? null,
        ruleId: rule.id,
        submissionId: input.submissionId ?? null,
        passId: input.passId ?? null,
        actorUserId: input.actorId,
        pointsApplied: counts ? rule.punishment.warningPoints : 0,
        status: counts ? 'active' : kind === 'permanent' ? 'spent' : 'recorded',
        activatesAt: window?.activatesAt ?? null,
        expiresAt: window?.expiresAt ?? null,
        snapshot: {
          slug: rule.slug,
          title: rule.title,
          body: rule.body,
          groupSlug: rule.groupSlug,
          groupTitle: rule.groupTitle,
          punishmentKind: kind,
          warningPoints: rule.punishment.warningPoints,
          policy,
        },
      }, {transaction});
    }

    if (hasPermanent && player) {
      banPlayer = await applyImmediateBan(player, action.id, input.actorId, now, transaction);
    }

    const counting = player
      ? await RuleIncident.findAll({
        where: {playerId: player.id, status: {[Op.in]: ['pending', 'active']}},
        attributes: ['status', 'pointsApplied'],
        transaction,
      })
      : [];
    const activePoints = countActivePoints(counting);
    const lines = rules.map((rule) => {
      if (hasPermanent && rule.punishment.kind === 'warnings') {
        return `${rule.title} (included with the permanent ban)`;
      }
      if (rule.punishment.kind === 'warnings' && skipPoints) {
        return incidentReasonLine(rule.title, 'decline_only', 0);
      }
      return incidentReasonLine(rule.title, rule.punishment.kind, rule.punishment.warningPoints);
    });
    if (appliedPoints > 0) {
      lines.push('', `Active warnings: ${activePoints}/${policy.warningCap}.`);
    }
    if (hasPermanent) lines.push('', 'This resulted in a permanent ban.');
    if (!hasPermanent && player && appliedPoints > 0) {
      const warningBan = await evaluatePlayerWarningsInTransaction(player, now, transaction);
      if (warningBan) {
        banPlayer = warningBan;
        lines.push('', 'This resulted in a ban.');
      }
    }
    const reasonText = composeActionReason(lines, input.note);

    if (!external) {
      await transaction.commit();
      if (banPlayer) await finalizePlayerBanSideEffects(banPlayer).catch((error) => {
        logger.warn('Failed to refresh leaderboards after a rule ban', error);
      });
    }
    return {reasonText, banPlayer: external ? banPlayer : null, warningsSkipped};
  } catch (error) {
    if (!external) await safeTransactionRollback(transaction);
    throw error;
  }
}

async function applyImmediateBan(
  player: Player,
  actionId: number,
  actorId: string | null,
  now: Date,
  transaction: Transaction,
): Promise<Player> {
  await PlayerSanction.update(
    {closedAt: now, closeReason: 'superseded'},
    {where: {playerId: player.id, closedAt: null}, transaction},
  );
  await RuleIncident.update(
    {status: 'spent'},
    {where: {playerId: player.id, status: {[Op.in]: ['pending', 'active']}}, transaction},
  );
  const sanction = await PlayerSanction.create({
    playerId: player.id,
    kind: 'permanent',
    startsAt: now,
    endsAt: null,
    sourceActionId: actionId,
    appealEligible: !player.passPermanentAppealUsed,
    createdBy: actorId,
  }, {transaction});
  await RuleIncident.update(
    {sanctionId: sanction.id},
    {where: {actionId, playerId: player.id, status: 'spent'}, transaction},
  );
  return setPlayerBanStatus(
    player.id,
    {isBanned: true, bannedUntil: null},
    transaction,
    {recordManualSanction: false, actorId},
  );
}

async function openQueuedSanction(playerId: number, transaction: Transaction) {
  return PlayerSanction.findOne({
    where: {playerId, kind: 'queued', closedAt: null},
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
}

async function evaluatePlayerWarningsInTransaction(
  player: Player,
  now: Date,
  transaction: Transaction,
): Promise<Player | null> {
  const incidents = await RuleIncident.findAll({
    where: {playerId: player.id, status: {[Op.in]: ['pending', 'active']}},
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const policy = await loadPassPolicy();
  const queued = await openQueuedSanction(player.id, transaction);
  const decision = decideThreshold({
    activePoints: countActivePoints(incidents),
    cap: policy.warningCap,
    banCount: player.passWarningBanCount ?? 0,
    ladder: policy.banLadderMonths,
    banState: banStateOf(player, now),
    hasQueuedSanction: Boolean(queued),
  });
  if (decision.type !== 'start' && decision.type !== 'queue') return null;
  const from = decision.type === 'queue' && player.bannedUntil
    ? new Date(player.bannedUntil)
    : now;
  const endsAt = await banUntil(now, decision.months, from);
  const sanction = await PlayerSanction.create({
    playerId: player.id,
    kind: decision.type === 'queue' ? 'queued' : 'ladder',
    startsAt: from,
    endsAt,
    ladderStep: decision.step,
    appealEligible: decision.months == null && !player.passPermanentAppealUsed,
    createdBy: null,
  }, {transaction});
  if (incidents.length) {
    await RuleIncident.update(
      {status: 'spent', sanctionId: sanction.id},
      {where: {id: {[Op.in]: incidents.map((row) => row.id)}}, transaction},
    );
  }
  await player.update({
    passWarningBanCount: (player.passWarningBanCount ?? 0) + 1,
  }, {transaction});
  if (decision.type !== 'start') return null;
  return setPlayerBanStatus(
    player.id,
    {isBanned: true, bannedUntil: endsAt},
    transaction,
    {recordManualSanction: false},
  );
}

export async function evaluatePlayerWarnings(playerId: number, now = new Date()): Promise<Player | null> {
  const transaction = await sequelize.transaction();
  let banPlayer: Player | null = null;
  try {
    const player = await Player.findByPk(playerId, {transaction, lock: transaction.LOCK.UPDATE});
    if (!player) {
      await transaction.commit();
      return null;
    }
    banPlayer = await evaluatePlayerWarningsInTransaction(player, now, transaction);
    await transaction.commit();
    if (banPlayer) {
      await finalizePlayerBanSideEffects(banPlayer).catch((error) => {
        logger.warn('Failed to refresh leaderboards after a warning ban', error);
      });
    }
    return banPlayer;
  } catch (error) {
    await safeTransactionRollback(transaction);
    throw error;
  }
}

export async function promoteDueRuleIncidents(now = new Date()): Promise<number> {
  const [expired, due, counting] = await Promise.all([
    RuleIncident.findAll({
      where: {status: 'active', expiresAt: {[Op.lte]: now}},
      attributes: ['id', 'playerId'],
    }),
    RuleIncident.findAll({
      where: {status: 'pending', activatesAt: {[Op.lte]: now}},
      attributes: ['id', 'playerId'],
    }),
    RuleIncident.findAll({
      where: {status: {[Op.in]: ['pending', 'active']}},
      attributes: ['playerId', 'pointsApplied', 'status'],
    }),
  ]);
  if (expired.length) {
    await RuleIncident.update(
      {status: 'expired'},
      {where: {id: {[Op.in]: expired.map((row) => row.id)}, status: 'active'}},
    );
  }
  if (due.length) {
    await RuleIncident.update(
      {status: 'active'},
      {where: {id: {[Op.in]: due.map((row) => row.id)}, status: 'pending'}},
    );
  }
  const playerIds = new Set<number>();
  for (const row of [...expired, ...due]) {
    if (row.playerId) playerIds.add(row.playerId);
  }
  const policy = await loadPassPolicy();
  const pointsByPlayer = new Map<number, number>();
  for (const row of counting) {
    if (!row.playerId) continue;
    pointsByPlayer.set(row.playerId, (pointsByPlayer.get(row.playerId) || 0) + (Number(row.pointsApplied) || 0));
  }
  for (const [playerId, points] of pointsByPlayer) {
    if (points >= policy.warningCap) playerIds.add(playerId);
  }
  for (const playerId of playerIds) {
    await evaluatePlayerWarnings(playerId, now);
  }
  return playerIds.size;
}

export async function releaseExpiredPlayerBan(playerId: number, now = new Date()): Promise<void> {
  const transaction = await sequelize.transaction();
  let banPlayer: Player | null = null;
  try {
    const player = await Player.findByPk(playerId, {transaction, lock: transaction.LOCK.UPDATE});
    if (!player?.isBanned || !player.bannedUntil || new Date(player.bannedUntil).getTime() > now.getTime()) {
      await transaction.commit();
      return;
    }
    const queued = await openQueuedSanction(playerId, transaction);
    if (queued) {
      await queued.update({kind: 'ladder'}, {transaction});
      await PlayerSanction.update(
        {closedAt: now, closeReason: 'expired'},
        {
          where: {
            playerId,
            closedAt: null,
            id: {[Op.ne]: queued.id},
            kind: {[Op.in]: ['ladder', 'manual']},
          },
          transaction,
        },
      );
      banPlayer = await setPlayerBanStatus(
        playerId,
        {isBanned: true, bannedUntil: queued.endsAt},
        transaction,
        {recordManualSanction: false, sanctionCloseReason: 'expired'},
      );
    } else {
      banPlayer = await setPlayerBanStatus(
        playerId,
        {isBanned: false},
        transaction,
        {recordManualSanction: false, sanctionCloseReason: 'expired'},
      );
    }
    await transaction.commit();
    if (banPlayer) {
      await finalizePlayerBanSideEffects(banPlayer).catch((error) => {
        logger.warn('Failed to refresh leaderboards after a ban expiry', error);
      });
    }
  } catch (error) {
    await safeTransactionRollback(transaction);
    throw error;
  }
  if (banPlayer?.isBanned) await evaluatePlayerWarnings(playerId, now);
}

export type PardonPlayerBanOptions = {
  actorId: string | null;
  closeReason?: SanctionCloseReason;
  resetLadder?: boolean;
  setPermanentAppealUsed?: boolean;
  transaction?: Transaction;
};

/** Close the open sanction, spend counting warnings, and clear the account ban. */
export async function pardonPlayerBan(
  playerId: number,
  options: PardonPlayerBanOptions,
): Promise<Player> {
  const transaction = options.transaction ?? await sequelize.transaction();
  const ownsTransaction = !options.transaction;
  const closeReason = options.closeReason ?? 'pardon';
  try {
    const player = await Player.findByPk(playerId, {transaction, lock: transaction.LOCK.UPDATE});
    if (!player) throw new RuleActionError(404, 'Player not found');
    await RuleIncident.update(
      {status: 'spent'},
      {where: {playerId, status: {[Op.in]: ['pending', 'active']}}, transaction},
    );
    const playerPatch: Record<string, unknown> = {};
    if (options.resetLadder) playerPatch.passWarningBanCount = 0;
    if (options.setPermanentAppealUsed) playerPatch.passPermanentAppealUsed = true;
    if (Object.keys(playerPatch).length) {
      await player.update(playerPatch, {transaction});
    }
    const updated = await setPlayerBanStatus(
      playerId,
      {isBanned: false},
      transaction,
      {recordManualSanction: false, sanctionCloseReason: closeReason, actorId: options.actorId},
    );
    if (ownsTransaction) {
      await transaction.commit();
      await finalizePlayerBanSideEffects(updated).catch((error) => {
        logger.warn('Failed to refresh leaderboards after a ban pardon', error);
      });
    }
    return updated;
  } catch (error) {
    if (ownsTransaction) await safeTransactionRollback(transaction);
    throw error;
  }
}

export async function appealPermanentBan(playerId: number, actorId: string | null): Promise<Player> {
  const transaction = await sequelize.transaction();
  try {
    const player = await Player.findByPk(playerId, {transaction, lock: transaction.LOCK.UPDATE});
    if (!player) throw new RuleActionError(404, 'Player not found');
    if (player.passPermanentAppealUsed) {
      throw new RuleActionError(403, 'This permanent ban cannot be appealed');
    }
    if (banStateOf(player) !== 'permanent') {
      throw new RuleActionError(400, 'Only a permanent ban can be appealed');
    }
    const sanction = await PlayerSanction.findOne({
      where: {
        playerId,
        closedAt: null,
        appealEligible: true,
        [Op.or]: [{kind: 'permanent'}, {kind: 'ladder', endsAt: null}],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!sanction) throw new RuleActionError(400, 'This ban has no appeal');
    const updated = await pardonPlayerBan(playerId, {
      actorId,
      closeReason: 'appeal',
      resetLadder: true,
      setPermanentAppealUsed: true,
      transaction,
    });
    await transaction.commit();
    await finalizePlayerBanSideEffects(updated).catch((error) => {
      logger.warn('Failed to refresh leaderboards after a ban appeal', error);
    });
    return updated;
  } catch (error) {
    await safeTransactionRollback(transaction);
    throw error;
  }
}

function incidentStillInStackingLock(incident: RuleIncident, now = new Date()): boolean {
  if (!incident.activatesAt) return false;
  const at = new Date(incident.activatesAt).getTime();
  return Number.isFinite(at) && at > now.getTime();
}

export async function withdrawRuleIncident(
  incidentId: number,
  actorId: string | null,
  reason: string | null,
  allowActive: boolean,
): Promise<RuleIncident> {
  const incident = await RuleIncident.findByPk(incidentId);
  if (!incident) throw new RuleActionError(404, 'Warning not found');
  const inLock = incident.status === 'active' && incidentStillInStackingLock(incident);
  if (incident.status === 'active' && !allowActive && !inLock) {
    throw new RuleActionError(403, 'Only a super admin can withdraw a warning that has started counting');
  }
  const allowed = incident.status === 'pending'
    || inLock
    || (allowActive && incident.status === 'active');
  if (!allowed) throw new RuleActionError(400, 'This warning can no longer be withdrawn');
  await incident.update({
    status: 'withdrawn',
    withdrawnAt: new Date(),
    withdrawnBy: actorId,
    withdrawReason: reason?.trim() || null,
    pointsApplied: 0,
  });
  return incident;
}

function incidentJson(row: RuleIncident, language: string | null) {
  const snapshot = (row.snapshot ?? {}) as {title?: string; punishmentKind?: string};
  const locales = (row.rule as RuleWithText | undefined)?.locales;
  const title = pickLocale(locales ?? [], language)?.title || snapshot.title || 'Rule';
  return {
    id: row.id,
    actionId: row.actionId,
    ruleId: row.ruleId,
    title,
    status: row.status,
    pointsApplied: row.pointsApplied,
    punishmentKind: snapshot.punishmentKind ?? null,
    activatesAt: row.activatesAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    withdrawnAt: row.withdrawnAt,
    withdrawReason: row.withdrawReason,
    submissionId: row.submissionId,
    passId: row.passId,
    actorUserId: row.actorUserId,
  };
}

export type PlayerRuleHistory = {
  playerId: number;
  activePoints: number;
  pendingPoints: number;
  warningCap: number;
  warningBanCount: number;
  appealUsed: boolean;
  isBanned: boolean;
  bannedUntil: Date | null;
  banLadderMonths: Array<number | null>;
  incidents: Array<{
    id: number;
    actionId: number;
    ruleId: number;
    title: string;
    status: string;
    pointsApplied: number;
    punishmentKind: string | null;
    activatesAt: Date | null;
    expiresAt: Date | null;
    createdAt: Date;
    withdrawnAt: Date | null;
    withdrawReason: string | null;
    submissionId: number | null;
    passId: number | null;
    actorUserId: string | null;
  }>;
  sanctions: Array<{
    id: number;
    kind: string;
    startsAt: Date;
    endsAt: Date | null;
    ladderStep: number | null;
    appealEligible: boolean;
    closedAt: Date | null;
    closeReason: string | null;
  }>;
};

export async function getPlayerRuleHistory(playerId: number, language: string | null): Promise<PlayerRuleHistory> {
  const player = await Player.findByPk(playerId, {
    attributes: ['id', 'isBanned', 'bannedUntil', 'passWarningBanCount', 'passPermanentAppealUsed'],
  });
  if (!player) throw new RuleActionError(404, 'Player not found');
  const policy = await loadPassPolicy();
  const [incidents, sanctions] = await Promise.all([
    RuleIncident.findAll({
      where: {playerId},
      include: [{model: Rule, as: 'rule', include: [{model: RuleLocale, as: 'locales'}]}],
      order: [['createdAt', 'DESC']],
      limit: 100,
    }),
    PlayerSanction.findAll({
      where: {playerId},
      order: [['createdAt', 'DESC']],
      limit: 20,
    }),
  ]);
  const activePoints = countActivePoints(incidents);
  return {
    playerId,
    activePoints,
    pendingPoints: 0,
    warningCap: policy.warningCap,
    warningBanCount: player.passWarningBanCount ?? 0,
    appealUsed: Boolean(player.passPermanentAppealUsed),
    isBanned: player.isBanned,
    bannedUntil: player.bannedUntil,
    banLadderMonths: policy.banLadderMonths,
    incidents: incidents.map((row) => incidentJson(row, language)),
    sanctions: sanctions.map((row) => ({
      id: row.id,
      kind: row.kind,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      ladderStep: row.ladderStep,
      appealEligible: row.appealEligible,
      closedAt: row.closedAt,
      closeReason: row.closeReason,
    })),
  };
}

export type LevelCensorReasonList = {
  censored: boolean;
  reasons: Array<{id: number; ruleId: number; title: string; body: string}>;
};

export async function listLevelCensorReasons(
  levelId: number,
  language: string | null,
  staff = false,
): Promise<LevelCensorReasonList> {
  const level = await Level.findByPk(levelId, {
    attributes: ['id', 'diffId'],
    include: [{model: Difficulty, as: 'difficulty', attributes: ['id', 'name'], required: false}],
  });
  if (!level) throw new RuleActionError(404, 'Level not found');
  const censored = /^censored$/i.test(level.difficulty?.name ?? '');
  if (!staff && !censored) return {censored: false, reasons: []};
  const rows = await LevelRuleAssignment.findAll({
    where: {levelId, removedAt: null},
    include: [{
      model: Rule,
      as: 'rule',
      include: [
        {model: RuleLocale, as: 'locales'},
        {model: RuleGroup, as: 'group'},
      ],
    }],
  }) as Array<LevelRuleAssignment & {rule?: RuleWithText}>;
  return {
    censored,
    reasons: rows
      .filter((row) => row.rule?.group?.scope === 'level')
      .map((row) => {
        const locale = pickLocale(row.rule?.locales ?? [], language);
        const snapshot = (row.snapshot ?? {}) as {title?: string; body?: string};
        return {
          id: row.id,
          ruleId: row.ruleId,
          title: locale?.title || snapshot.title || row.rule?.slug || 'Reason',
          body: locale?.body || snapshot.body || '',
        };
      }),
  };
}

export async function setLevelCensorReasons(
  levelId: number,
  ruleIds: number[],
  actorId: string | null,
): Promise<LevelCensorReasonList> {
  const level = await Level.findByPk(levelId, {attributes: ['id']});
  if (!level) throw new RuleActionError(404, 'Level not found');
  const unique = [...new Set(ruleIds)];
  const rules = unique.length
    ? await Rule.findAll({
      where: {id: {[Op.in]: unique}},
      include: [
        {model: RuleGroup, as: 'group'},
        {model: RuleLocale, as: 'locales'},
      ],
    }) as RuleWithText[]
    : [];
  if (rules.length !== unique.length) throw new RuleActionError(400, 'Unknown censor reason');
  for (const rule of rules) {
    if (!rule.enabled || rule.group?.scope !== 'level' || !rule.group.enabled) {
      throw new RuleActionError(400, 'One or more censor reasons are unavailable');
    }
  }
  const existing = await LevelRuleAssignment.findAll({where: {levelId}});
  const wanted = new Set(unique);
  const now = new Date();
  for (const row of existing) {
    if (!wanted.has(row.ruleId) && !row.removedAt) {
      await row.update({removedAt: now, removedBy: actorId});
    }
  }
  for (const rule of rules) {
    const text = localePair(rule.locales, rule.slug);
    const current = existing.find((row) => row.ruleId === rule.id);
    const snapshot = {title: text.title, body: text.body, slug: rule.slug};
    if (current) {
      await current.update({
        removedAt: null,
        removedBy: null,
        actorUserId: actorId,
        snapshot,
      });
    } else {
      await LevelRuleAssignment.create({
        levelId,
        ruleId: rule.id,
        actorUserId: actorId,
        snapshot,
      });
    }
  }
  return listLevelCensorReasons(levelId, 'en', true);
}
