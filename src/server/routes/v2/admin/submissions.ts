import {Request, Response, Router} from 'express';
import {Auth} from '@/server/middleware/auth.js';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import { standardErrorResponses, standardErrorResponses404500, standardErrorResponses500, stringIdParamSpec } from '@/server/schemas/v2/admin/index.js';
import {
  PassSubmission,
  PassSubmissionFlags,
  PassSubmissionJudgements,
} from '@/models/submissions/PassSubmission.js';
import Level from '@/models/levels/Level.js';
import Difficulty from '@/models/levels/Difficulty.js';
import {
  computePassScoreV2,
  PassScoreCalculationError,
} from '@/misc/utils/pass/scoreService.js';
import {deriveKeyFlags, normalizeKeyCount} from '@/misc/utils/pass/keyCount.js';
import sequelize from '@/config/db.js';
import {sseManager, SSE_SOURCES} from '@/misc/utils/server/sse.js';
import {IPassSubmissionJudgements} from '@/server/interfaces/models/index.js';
import LevelSubmission from '@/models/submissions/LevelSubmission.js';
import Player from '@/models/players/Player.js';
import Team from '@/models/credits/Team.js';
import LevelSubmissionCreatorRequest from '@/models/submissions/LevelSubmissionCreatorRequest.js';
import LevelSubmissionTeamRequest from '@/models/submissions/LevelSubmissionTeamRequest.js';
import Creator from '@/models/credits/Creator.js';
import LevelCredit from '@/models/levels/LevelCredit.js';
import User from '@/models/auth/User.js';
import { Op, fn, col, literal, type Includeable, type WhereOptions } from 'sequelize';
import { logger } from '@/server/services/core/LoggerService.js';
import { safeTransactionRollback } from '@/misc/utils/Utility.js';
import { appendSongSuffix } from '@/misc/utils/data/levelHelpers.js';
import {TeamAlias} from '@/models/credits/TeamAlias.js';
import { CreatorAlias } from '@/models/credits/CreatorAlias.js';
import LevelSubmissionSongRequest from '@/models/submissions/LevelSubmissionSongRequest.js';
import LevelSubmissionArtistRequest from '@/models/submissions/LevelSubmissionArtistRequest.js';
import LevelSubmissionEvidence from '@/models/submissions/LevelSubmissionEvidence.js';
import Song from '@/models/songs/Song.js';
import Artist from '@/models/artists/Artist.js';
import SongCredit from '@/models/songs/SongCredit.js';
import {
  createTeam,
  TeamMutationError,
} from '@/server/services/teams/teamMutations.js';
import {
  replaceCreatorAliasesForCreator,
  validateCreatorAliasListForSelf,
} from '@/server/services/creators/creatorSelfAliases.js';
import submissionSongArtistRoutes from './submissions-song-artist.js';
import submissionUploadRoutes from './submissions-upload.js';
import { sanitizeJudgementInt } from '@/misc/utils/pass/SanitizeJudgements.js';
import { unwrapJudgements } from '@/misc/utils/pass/CalcAcc.js';
import { parseAdofaiVersion } from '@/misc/utils/pass/adofaiVersion.js';
import { isAdofaiV2FromVersion } from '@/misc/utils/pass/adofaiVersion.js';
import { preparePassJudgementsForPersist } from '@/misc/utils/pass/passEraApply.js';
import { SubmissionJobService } from '@/server/services/submissions/SubmissionJobService.js';
import type { SubmissionAction, SubmissionKind } from '@/server/services/submissions/submissionJobTypes.js';
import { LARGE_TEXT_MAX } from '@/misc/utils/textLimits.js';
import { optionalReasonFromBody } from '@/server/routes/v2/misc/form/shared/sanitize.js';
import { ensurePassOtherRuleId } from '@/server/services/rules/ruleCatalogService.js';
import { assertPassRulesApplicable, RuleActionError } from '@/server/services/rules/ruleEnforcementService.js';
import { youtubeChannelService } from '@/server/services/accounts/YouTubeChannelService.js';
import {
  searchPendingSubmissionIds,
  searchPendingSubmissionQueue,
  SubmissionQueueSearchError,
} from '@/server/services/elasticsearch/search/submissions/submissionQueueSearch.js';
import { safeSyncPendingSubmissionDocument } from '@/server/services/elasticsearch/indexing/submissionQueueIndex.js';
import {
  parsePendingSubmissionListQuery,
  pendingQueueRevision,
} from '@/server/services/submissions/pendingSubmissionCursor.js';
import { pendingSortsFor, type PendingSubmissionSort, type PendingSubmissionSortDir } from '@/server/services/submissions/pendingSubmissionSort.js';
import type { PassDifficultySubtype } from '@/server/services/submissions/passDifficultySubtype.js';
import type { SubmissionQueueCursor } from '@/server/services/elasticsearch/search/submissions/submissionQueueQuery.js';
import { broadcastSubmissionQueueChange } from '@/server/services/submissions/submissionQueueEvents.js';

const router: Router = Router();

enum CreditRole {
  CHARTER = 'charter',
  VFXER = 'vfxer',
  SPECIAL_THANKS = 'specialThanks',
  TEAM = 'team'
}

function submissionQueueActor(req: Request): {
  id: string;
  username?: string | null;
  nickname?: string | null;
} {
  return {
    id: String(req.user?.id || ''),
    username: req.user?.username,
    nickname: req.user?.nickname,
  };
}

function levelSubmissionLabel(row: {
  song?: string | null;
  artist?: string | null;
  suffix?: string | null;
  id: number;
}): string {
  const song = appendSongSuffix(row.song, row.suffix);
  const artist = row.artist || '';
  if (song && artist) return `${song} — ${artist}`;
  return song || artist || `#${row.id}`;
}

function passSubmissionLabel(row: { title?: string | null; passer?: string | null; id: number }): string {
  return row.title || row.passer || `#${row.id}`;
}

const SUBMISSION_LOCKED_ERROR = 'Submission is locked';

async function attachYoutubeIdsToPassRows(
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const submitterIds = rows
    .map((row) => (row.passSubmitter as {id?: string} | undefined)?.id)
    .filter((id): id is string => Boolean(id));
  const playerIds = rows
    .map((row) => {
      const assigned = row.assignedPlayer as {id?: number} | undefined;
      const raw = assigned?.id ?? row.assignedPlayerId;
      const id = typeof raw === 'number' ? raw : Number(raw);
      return id;
    })
    .filter((id) => Number.isFinite(id) && id > 0);
  const [byUser, byPlayer] = await Promise.all([
    youtubeChannelService.listIdsByUserIds(submitterIds),
    youtubeChannelService.listIdsByPlayerIds(playerIds),
  ]);
  for (const row of rows) {
    const submitter = row.passSubmitter as {id?: string; youtubeChannelIds?: string[]} | undefined;
    if (submitter?.id) {
      submitter.youtubeChannelIds = byUser.get(submitter.id) ?? [];
    }
    const assigned = row.assignedPlayer as {id?: number; youtubeChannelIds?: string[]} | undefined;
    if (assigned?.id != null) {
      assigned.youtubeChannelIds = byPlayer.get(assigned.id) ?? [];
    }
  }
}

async function attachYoutubeIdsToLevelRows(
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const submitterIds = rows
    .map((row) => (row.levelSubmitter as {id?: string} | undefined)?.id)
    .filter((id): id is string => Boolean(id));
  const byUser = await youtubeChannelService.listIdsByUserIds(submitterIds);
  for (const row of rows) {
    const submitter = row.levelSubmitter as {id?: string; youtubeChannelIds?: string[]} | undefined;
    if (submitter?.id) {
      submitter.youtubeChannelIds = byUser.get(submitter.id) ?? [];
    }
  }
}

function parseIsLockedBody(body: unknown): boolean | null {
  if (!body || typeof body !== 'object') return null;
  const isLocked = (body as { isLocked?: unknown }).isLocked;
  return typeof isLocked === 'boolean' ? isLocked : null;
}

function rejectIfSubmissionLocked(
  submission: { isLocked?: boolean },
  res: Response,
): Response | null {
  if (!submission.isLocked) return null;
  return res.status(409).json({ error: SUBMISSION_LOCKED_ERROR });
}

function takePendingSubmission<T extends { id: number; status: string; isLocked?: boolean }>(
  res: Response,
  kind: SubmissionKind,
  row: T | null,
  notFoundError: string,
): { ok: true; row: T } | { ok: false; response: Response } {
  if (!row) {
    return { ok: false, response: res.status(404).json({ error: notFoundError }) };
  }
  if (row.status === 'pending') return { ok: true, row };
  return {
    ok: false,
    response: res.status(202).json({
      requestId: '',
      queued: false,
      alreadyCompletedIds: [row.id],
      addedItemIds: [],
      alreadyInFlightIds: [],
      items: [{
        kind,
        action: row.status === 'declined' ? 'decline' : 'approve',
        itemId: row.id,
        status: 'completed',
      }],
    }),
  };
}

async function setPendingSubmissionLock(
  req: Request,
  res: Response,
  kind: 'pass' | 'level',
): Promise<Response> {
  const id = parseInt(String(req.params.id), 10);
  if (Number.isNaN(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid submission id' });
  }
  const isLocked = parseIsLockedBody(req.body);
  if (isLocked === null) {
    return res.status(400).json({ error: 'isLocked must be a boolean' });
  }
  const submission = kind === 'pass'
    ? await PassSubmission.findByPk(id)
    : await LevelSubmission.findByPk(id);
  const found = takePendingSubmission(
    res,
    kind,
    submission,
    kind === 'pass' ? 'Submission not found or already processed' : 'Submission not found',
  );
  if (!found.ok) return found.response;
  await found.row.update({ isLocked });
  await safeSyncPendingSubmissionDocument(kind, id);
  broadcastSubmissionQueueChange({
    kind,
    id,
    change: isLocked ? 'locked' : 'unlocked',
    isLocked,
  });
  return res.json({ submission: found.row });
}

async function enqueueSubmissionItems(
  req: Request,
  res: Response,
  options: {
    kind: SubmissionKind;
    action: SubmissionAction;
    itemIds: number[];
    origin?: 'manual' | 'auto';
    labelsByItemId: Map<number, string>;
    levelIdsByItemId?: Map<number, number>;
    reason?: string | null;
    ruleIds?: number[];
    playerId?: number | null;
    skipWarningPoints?: boolean;
  },
): Promise<Response> {
  try {
    const result = await SubmissionJobService.createOrMergeRequest({
      kind: options.kind,
      action: options.action,
      itemIds: options.itemIds,
      labelsByItemId: options.labelsByItemId,
      levelIdsByItemId: options.levelIdsByItemId,
      origin: options.origin,
      reason: options.reason,
      ruleIds: options.ruleIds,
      playerId: options.playerId,
      skipWarningPoints: options.skipWarningPoints,
      user: submissionQueueActor(req),
    });
    const alreadyInFlight = result.alreadyInFlightIds.length > 0;
    return res.status(202).json({
      requestId: result.requestId,
      queued: result.addedItemCount > 0,
      alreadyInFlight: alreadyInFlight || undefined,
      addedItemIds: result.addedItemIds,
      alreadyInFlightIds: result.alreadyInFlightIds,
      alreadyCompletedIds: result.alreadyCompletedIds,
      items: result.items,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Failed to enqueue submission job', {
      kind: options.kind,
      action: options.action,
      itemIds: options.itemIds,
      error: message,
    });
    const unavailable = message.includes('Redis unavailable');
    return res.status(unavailable ? 503 : 500).json({
      error: unavailable ? 'Submission queue unavailable' : 'Failed to enqueue submission',
      details: message,
    });
  }
}

/**
 * Extracts meaningful error information from Sequelize/database errors
 */
function extractErrorDetails(error: unknown): {
  message: string;
  sql?: string;
  original?: string;
  fields?: Record<string, unknown>;
} {
  if (error instanceof Error) {
    const seqError = error as any;
    return {
      message: error.message,
      sql: seqError.sql,
      original: seqError.original?.message || seqError.parent?.message,
      fields: seqError.fields,
    };
  }
  return { message: String(error) };
}

/**
 * Validates a number is finite and not NaN
 */
function isValidNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && !Number.isNaN(value);
}

/** Full include for admin pass submission PATCH response (matches assign-player reload + passSubmitter) */
const PASS_SUBMISSION_ADMIN_PUT_INCLUDES = [
  {
    model: Player,
    as: 'assignedPlayer',
  },
  {
    model: Level,
    as: 'level',
    include: [
      { model: Difficulty, as: 'difficulty' },
      {
        model: LevelCredit,
        as: 'levelCredits',
        include: [{ model: Creator, as: 'creator' }],
      },
    ],
  },
  { model: PassSubmissionJudgements, as: 'judgements' },
  { model: PassSubmissionFlags, as: 'flags' },
  {
    model: User,
    as: 'passSubmitter',
    required: false,
    attributes: ['id', 'username', 'playerId'],
  },
];

const JUDGEMENT_FIELD_KEYS = [
  'earlyDouble',
  'earlySingle',
  'ePerfect',
  'perfectMinus',
  'perfect',
  'perfectPlus',
  'lPerfect',
  'lateSingle',
  'lateDouble',
] as const;

function validateSpeedFloatInput(input: unknown): number {
  const parsed = parseFloat(String(input ?? '1'));
  if (Number.isNaN(parsed)) return 1;
  return Math.max(1, Math.min(100, parsed));
}

function buildKeyCountUpdateFields(keyCountBody: unknown): {
  keyCount: number | null;
  is12K: boolean;
  is16K: boolean;
} {
  const keyCount = normalizeKeyCount(keyCountBody);
  const derived = deriveKeyFlags(keyCount);
  return { keyCount, is12K: derived.is12K, is16K: derived.is16K };
}

interface SubmitterRecordStats {
  accepted: number;
  declined: number;
}

interface SubmitterStatusCountRow {
  userId: string;
  status: string;
  count: string | number;
}

async function getSubmitterRecordStats(
  model: typeof LevelSubmission | typeof PassSubmission,
  userIds: Array<string | null | undefined>,
): Promise<Map<string, SubmitterRecordStats>> {
  const stats = new Map<string, SubmitterRecordStats>();
  const uniqueIds = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (uniqueIds.length === 0) {
    return stats;
  }

  for (const id of uniqueIds) {
    stats.set(id, { accepted: 0, declined: 0 });
  }

  const rows = (await (model as typeof LevelSubmission).findAll({
    where: {
      userId: { [Op.in]: uniqueIds },
      status: { [Op.in]: ['approved', 'declined'] },
    },
    attributes: [
      'userId',
      'status',
      [fn('COUNT', col('id')), 'count'],
    ],
    group: ['userId', 'status'],
    raw: true,
  })) as unknown as SubmitterStatusCountRow[];

  for (const row of rows) {
    const current = stats.get(row.userId);
    if (!current) continue;
    const count = Number(row.count) || 0;
    if (row.status === 'approved') current.accepted = count;
    else if (row.status === 'declined') current.declined = count;
  }

  return stats;
}

interface CreditStats {
  charterCount: number;
  vfxerCount: number;
  totalCredits: number;
}

interface CreatorCredit {
  role: string;
  levelId: number;
  creatorId: number;
  id: number;
}

interface CreatorWithCredits {
  credits?: CreatorCredit[];
  id: number;
  name: string;
}

interface CreatorRequest {
  creator?: CreatorWithCredits;
}

function orderRowsByIds<T extends { id: number }>(rows: T[], ids: number[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

function pendingQueueHttpError(error: unknown, fallback: string): { status: number; error: string } {
  if (error instanceof SubmissionQueueSearchError) {
    return { status: 503, error: 'Pending submission index is unavailable' };
  }
  logger.error(fallback, error);
  return { status: 500, error: fallback };
}

async function hydratePendingByIds(
  model: typeof LevelSubmission | typeof PassSubmission,
  ids: number[],
  include: Includeable[],
): Promise<Array<LevelSubmission | PassSubmission>> {
  if (ids.length === 0) return [];
  const finder = model as typeof LevelSubmission;
  const hydrated = await finder.findAll({
    where: { id: { [Op.in]: ids }, status: 'pending' },
    include,
  });
  return orderRowsByIds(hydrated, ids);
}

async function loadPendingFromIndex(
  model: typeof LevelSubmission | typeof PassSubmission,
  kind: 'level' | 'pass',
  include: Includeable[],
  paging: {
    sort: PendingSubmissionSort;
    dir: PendingSubmissionSortDir;
    cursor: SubmissionQueueCursor | null;
    limit: number;
    q: string;
    hide: PassDifficultySubtype[];
  },
): Promise<{
  rows: Array<LevelSubmission | PassSubmission>;
  hasMore: boolean;
  nextCursor: string | null;
  sortValues: Map<number, number | null>;
  sortTies: Map<number, number | null>;
  sortVolumes: Map<number, number | null>;
}> {
  const page = await searchPendingSubmissionQueue({
    kind,
    sort: paging.sort,
    dir: paging.dir,
    q: paging.q,
    hide: kind === 'pass' ? paging.hide : [],
    cursor: paging.cursor,
    limit: paging.limit,
  });
  const rows = await hydratePendingByIds(model, page.hits.map((hit) => hit.id), include);
  const byId = new Map(page.hits.map((hit) => [hit.id, hit]));
  const sortValues = new Map<number, number | null>();
  const sortTies = new Map<number, number | null>();
  const sortVolumes = new Map<number, number | null>();
  for (const row of rows) {
    const hit = byId.get(row.id);
    sortValues.set(row.id, hit?.sortValue ?? null);
    sortTies.set(row.id, hit?.sortTie ?? null);
    sortVolumes.set(row.id, hit?.sortVolume ?? null);
  }
  return {
    rows,
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    sortValues,
    sortTies,
    sortVolumes,
  };
}

async function pendingRevision(
  model: {
    count: (options: { where: WhereOptions }) => Promise<number>;
    max: (field: string, options: { where: WhereOptions }) => Promise<unknown>;
  },
  where: WhereOptions,
): Promise<{ total: number; revision: string }> {
  const [total, latest] = await Promise.all([
    model.count({ where }),
    model.max('updatedAt', { where }),
  ]);
  return {
    total,
    revision: pendingQueueRevision(total, latest as Date | string | number | null | undefined),
  };
}

// Get all level submissions
router.get(
  '/levels',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminLevelSubmissions',
    summary: 'List level submissions',
    description: 'List all level submissions. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Level submissions' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const levelSubmissions = await LevelSubmission.findAll();
      return res.json(levelSubmissions);
    } catch (error) {
      logger.error('Error fetching level submissions:', error);
      return res.status(500).json({error: 'Failed to fetch level submissions'});
    }
  }
);

// Get pending level submissions
router.get(
  '/levels/pending',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminLevelSubmissionsPending',
    summary: 'List pending level submissions',
    description:
      'Page pending level submissions with full includes. Query: limit (default 15, max 30), cursor (keyset), q (same search as the pending search endpoint), sort (submitted, difficulty, or ratio), dir (asc or desc). ids reloads specific pending rows and skips paging. Unlocked rows stay ahead of locked rows. submitted is the submit time. difficulty matches the submitted difficulty name to chart difficulty order, and a range uses its higher end. ratio is the submitter accept count divided by accept plus decline. Equal ratios break by accepted count, then by the number of decided submissions, in the same direction. Submitters with no decided submissions sort last. Default is newest submit time. Concurrent create, lock, and remove events are applied to the loaded window. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    query: {
      limit: { schema: { type: 'integer' } },
      cursor: { schema: { type: 'string' } },
      q: { schema: { type: 'string' } },
      ids: { schema: { type: 'string' } },
      sort: { schema: { type: 'string', enum: ['submitted', 'difficulty', 'ratio'] } },
      dir: { schema: { type: 'string', enum: ['asc', 'desc'] } },
    },
    responses: { 200: { description: 'Pending level submission page' }, 503: { description: 'Search index unavailable' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const parsed = parsePendingSubmissionListQuery(req.query);
    if ('error' in parsed) {
      return res.status(400).json({ error: parsed.error });
    }
    if (!pendingSortsFor('level').includes(parsed.sort)) {
      return res.status(400).json({ error: 'Invalid sort' });
    }

    const pendingIncludes: Includeable[] = [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests',
          include: [
            {
              model: Creator,
              as: 'creator',
              include: [
                {
                  model: LevelCredit,
                  as: 'credits',
                  required: false
                }
              ]
            }
          ]
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData',
          include: [
            {
              model: Team,
              as: 'team',
              include: [
                {
                  model: Level,
                  as: 'levels',
                  required: false
                },
                {
                  model: TeamAlias,
                  as: 'teamAliases',
                  required: false
                }
              ]
            }
          ]
        },
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest',
          include: [
            {
              model: Song,
              as: 'song'
            }
          ]
        },
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist'
            }
          ]
        },
        {
          model: LevelSubmissionEvidence,
          as: 'evidence'
        },
        {
          model: Song,
          as: 'songObject',
          include: [
            {
              model: SongCredit,
              as: 'credits',
              include: [
                {
                  model: Artist,
                  as: 'artist',
                  attributes: ['id', 'name']
                }
              ],
              required: false
            }
          ]
        },
        {
          model: Artist,
          as: 'artistObject'
        },
        {
          model: User,
          as: 'levelSubmitter',
          required: false,
          attributes: ['id', 'username', 'playerId', 'creatorId'],
          include: [
            {
              model: Creator,
              as: 'creator',
              required: false,
              attributes: ['id', 'name', 'verificationStatus']
            }
          ]
        }
      ];
    const summaryPromise = parsed.ids
      ? Promise.resolve({ total: 0, revision: '' })
      : pendingRevision(LevelSubmission, { status: 'pending' });
    const loadedLevels = parsed.ids
      ? {
          rows: await hydratePendingByIds(LevelSubmission, parsed.ids, pendingIncludes),
          hasMore: false,
          nextCursor: null as string | null,
          sortValues: new Map<number, number | null>(),
          sortTies: new Map<number, number | null>(),
          sortVolumes: new Map<number, number | null>(),
        }
      : await loadPendingFromIndex(LevelSubmission, 'level', pendingIncludes, {
          sort: parsed.sort,
          dir: parsed.dir,
          cursor: parsed.cursor,
          limit: parsed.limit,
          q: parsed.q,
          hide: [],
        });
    const summary = await summaryPromise;
    const pendingLevelSubmissions = loadedLevels.rows as LevelSubmission[];

    const recordStats = await getSubmitterRecordStats(
      LevelSubmission,
      pendingLevelSubmissions.map((submission) => submission.userId),
    );

    const submissionsWithStats = pendingLevelSubmissions.map(submission => {
      const submissionData = submission.toJSON();
      submissionData.sortValue = loadedLevels.sortValues.get(submission.id) ?? null;
      submissionData.sortTie = loadedLevels.sortTies.get(submission.id) ?? null;
      submissionData.sortVolume = loadedLevels.sortVolumes.get(submission.id) ?? null;

      // Process creator requests
      submissionData.creatorRequests = submissionData.creatorRequests?.map((request: CreatorRequest) => {
        if (request.creator?.credits) {
          const credits = request.creator.credits;
          const creditStats: CreditStats = {
            charterCount: credits.filter((credit: CreatorCredit) => credit.role === 'charter').length,
            vfxerCount: credits.filter((credit: CreatorCredit) => credit.role === 'vfxer').length,
            totalCredits: credits.length
          };
          (request.creator as any).credits = creditStats;
        }
        return request;
      });

      // Process team request data
      if (submissionData.teamRequestData?.team) {
        const team = submissionData.teamRequestData.team;
        team.credits = {
          totalLevels: team.levels?.length || 0,
          memberCount: team.members?.length || 0
        };
        // Clean up levels array to avoid sending too much data
        delete team.levels;
      }

      if (submissionData.levelSubmitter) {
        (submissionData.levelSubmitter as { submissionStats?: SubmitterRecordStats }).submissionStats =
          recordStats.get(submissionData.levelSubmitter.id) || { accepted: 0, declined: 0 };
      }

      return submissionData;
    });

    await attachYoutubeIdsToLevelRows(submissionsWithStats as Array<Record<string, unknown>>);

    return res.json({
      items: submissionsWithStats,
      page: {
        limit: parsed.ids ? submissionsWithStats.length : parsed.limit,
        hasMore: parsed.ids ? false : loadedLevels.hasMore,
        nextCursor: parsed.ids ? null : loadedLevels.nextCursor,
        total: parsed.ids ? submissionsWithStats.length : summary.total,
        revision: parsed.ids ? '' : summary.revision,
      },
    });
  } catch (error) {
    const mapped = pendingQueueHttpError(error, 'Failed to fetch pending level submissions');
    return res.status(mapped.status).json({ error: mapped.error });
  }
  }
);

router.get(
  '/levels/pending/search',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminLevelSubmissionsPendingSearch',
    summary: 'Search pending level submissions',
    description:
      'Returns pending level submission ids matching q from the submission queue index.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    query: { q: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Matching pending level submission ids' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const ids = await searchPendingSubmissionIds({ kind: 'level', q });
      return res.json({ ids });
    } catch (error) {
      const mapped = pendingQueueHttpError(error, 'Failed to search pending level submissions');
      return res.status(mapped.status).json({ error: mapped.error });
    }
  },
);

// Get all pass submissions
router.get(
  '/passes',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminPassSubmissions',
    summary: 'List pass submissions',
    description: 'List all pass submissions. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Pass submissions' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const passSubmissions = await PassSubmission.findAll({
        include: [
          {
            model: PassSubmissionJudgements,
            as: 'judgements',
          },
          {
            model: PassSubmissionFlags,
            as: 'flags',
          },
        ],
      });
      return res.json(passSubmissions);
    } catch (error) {
      logger.error('Error fetching pass submissions:', error);
      return res.status(500).json({error: 'Failed to fetch pass submissions'});
    }
  }
);

// Get pending pass submissions
router.get(
  '/passes/pending',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminPassSubmissionsPending',
    summary: 'List pending pass submissions',
    description:
      'Page pending pass submissions with includes. Query: limit (default 15, max 30), cursor (search_after), q (searchText), hide (comma-separated P,G,U,GQ,UQ,QQ,Etc.), sort (submitted, difficulty, or ratio), dir (asc or desc). ids reloads specific pending rows and skips paging. Unlocked rows stay ahead of locked rows. submitted is the submit time. difficulty is the chart difficulty order. ratio is the pass submitter accept count divided by accept plus decline. Equal ratios break by accepted count, then by the number of decided submissions, in the same direction. Submitters with no decided submissions sort last. Default is newest submit time. Concurrent create, lock, and remove events are applied to the loaded window. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    query: {
      limit: { schema: { type: 'integer' } },
      cursor: { schema: { type: 'string' } },
      q: { schema: { type: 'string' } },
      ids: { schema: { type: 'string' } },
      sort: { schema: { type: 'string', enum: ['submitted', 'difficulty', 'ratio'] } },
      dir: { schema: { type: 'string', enum: ['asc', 'desc'] } },
      hide: { schema: { type: 'string' } },
    },
    responses: { 200: { description: 'Pending pass submission page' }, 503: { description: 'Search index unavailable' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const parsed = parsePendingSubmissionListQuery(req.query);
      if ('error' in parsed) {
        return res.status(400).json({ error: parsed.error });
      }
      if (!pendingSortsFor('pass').includes(parsed.sort)) {
        return res.status(400).json({ error: 'Invalid sort' });
      }

      const pendingIncludes: Includeable[] = [
          {
            model: Player,
            as: 'assignedPlayer',
          },
          {
            model: PassSubmissionJudgements,
            as: 'judgements',
          },
          {
            model: PassSubmissionFlags,
            as: 'flags',
          },
          {
            model: Level,
            as: 'level',
            include: [
              {
                model: Difficulty,
                as: 'difficulty',
              },
            ],
          },
          {
            model: User,
            as: 'passSubmitter',
            required: false,
            attributes: ['id', 'username', 'playerId']
          }
        ];
      const summaryPromise = parsed.ids
        ? Promise.resolve({ total: 0, revision: '' })
        : pendingRevision(PassSubmission, { status: 'pending' });
      const loadedPasses = parsed.ids
        ? {
            rows: await hydratePendingByIds(PassSubmission, parsed.ids, pendingIncludes),
            hasMore: false,
            nextCursor: null as string | null,
            sortValues: new Map<number, number | null>(),
            sortTies: new Map<number, number | null>(),
            sortVolumes: new Map<number, number | null>(),
          }
        : await loadPendingFromIndex(PassSubmission, 'pass', pendingIncludes, {
            sort: parsed.sort,
            dir: parsed.dir,
            cursor: parsed.cursor,
            limit: parsed.limit,
            q: parsed.q,
            hide: parsed.hide,
          });
      const summary = await summaryPromise;
      const submissions = loadedPasses.rows as PassSubmission[];

      const recordStats = await getSubmitterRecordStats(
        PassSubmission,
        submissions.map((submission) => submission.userId),
      );

      const submissionsWithStats = submissions.map((submission) => {
        const submissionData = submission.toJSON() as {
          sortValue?: number | null;
          sortTie?: number | null;
          sortVolume?: number | null;
          passSubmitter?: { id: string; submissionStats?: SubmitterRecordStats };
        };
        submissionData.sortValue = loadedPasses.sortValues.get(submission.id) ?? null;
        submissionData.sortTie = loadedPasses.sortTies.get(submission.id) ?? null;
        submissionData.sortVolume = loadedPasses.sortVolumes.get(submission.id) ?? null;
        if (submissionData.passSubmitter) {
          submissionData.passSubmitter.submissionStats =
            recordStats.get(submissionData.passSubmitter.id) || { accepted: 0, declined: 0 };
        }
        return submissionData;
      });

      await attachYoutubeIdsToPassRows(submissionsWithStats as Array<Record<string, unknown>>);

      return res.json({
        items: submissionsWithStats,
        page: {
          limit: parsed.ids ? submissionsWithStats.length : parsed.limit,
          hasMore: parsed.ids ? false : loadedPasses.hasMore,
          nextCursor: parsed.ids ? null : loadedPasses.nextCursor,
          total: parsed.ids ? submissionsWithStats.length : summary.total,
          revision: parsed.ids ? '' : summary.revision,
        },
      });
    } catch (error) {
      const mapped = pendingQueueHttpError(error, 'Failed to fetch pending pass submissions');
      return res.status(mapped.status).json({ error: mapped.error });
    }
  }
);

router.get(
  '/passes/pending/search',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminPassSubmissionsPendingSearch',
    summary: 'Search pending pass submissions',
    description:
      'Returns pending pass submission ids matching q from the submission queue index.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    query: { q: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Matching pending pass submission ids' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const ids = await searchPendingSubmissionIds({ kind: 'pass', q });
      return res.json({ ids });
    } catch (error) {
      const mapped = pendingQueueHttpError(error, 'Failed to search pending pass submissions');
      return res.status(mapped.status).json({ error: mapped.error });
    }
  },
);

router.get(
  '/jobs',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminSubmissionJobs',
    summary: 'Get submission job snapshot',
    description: 'Open and recent sequential submission processing jobs. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    responses: { 200: { description: 'Snapshot' }, ...standardErrorResponses500 },
  }),
  async (_req: Request, res: Response) => {
    try {
      const snapshot = await SubmissionJobService.getSnapshot();
      return res.json(snapshot);
    } catch (error) {
      logger.error('Error fetching submission jobs:', error);
      return res.status(500).json({ error: 'Failed to fetch submission jobs' });
    }
  },
);

router.put(
  '/levels/:id/approve',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionApprove',
    summary: 'Approve level submission',
    description: 'Enqueue pending level submission approval. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    responses: { 202: { description: 'Queued' }, 409: { description: 'Submission is locked' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    const id = parseInt(String(req.params.id), 10);
    const found = takePendingSubmission(
      res,
      'level',
      await LevelSubmission.findByPk(id),
      'Submission not found',
    );
    if (!found.ok) return found.response;
    const locked = rejectIfSubmissionLocked(found.row, res);
    if (locked) return locked;
    return enqueueSubmissionItems(req, res, {
      kind: 'level',
      action: 'approve',
      itemIds: [id],
      labelsByItemId: new Map([[id, levelSubmissionLabel(found.row)]]),
    });
  },
);

router.put(
  '/levels/:id/decline',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionDecline',
    summary: 'Decline level submission',
    description: 'Enqueue pending level submission decline. Super admin. Optional body: { reason } included in the submitter notification.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'Optional reason shown to the submitter.',
      schema: {
        type: 'object',
        properties: { reason: { type: 'string', maxLength: LARGE_TEXT_MAX } },
      },
    },
    responses: { 202: { description: 'Queued' }, 409: { description: 'Submission is locked' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    const id = parseInt(String(req.params.id), 10);
    const found = takePendingSubmission(
      res,
      'level',
      await LevelSubmission.findByPk(id),
      'Submission not found',
    );
    if (!found.ok) return found.response;
    const locked = rejectIfSubmissionLocked(found.row, res);
    if (locked) return locked;
    return enqueueSubmissionItems(req, res, {
      kind: 'level',
      action: 'decline',
      itemIds: [id],
      labelsByItemId: new Map([[id, levelSubmissionLabel(found.row)]]),
      reason: optionalReasonFromBody(req.body),
    });
  },
);

router.put(
  '/passes/:id/approve',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminPassSubmissionApprove',
    summary: 'Approve pass submission',
    description: 'Enqueue pending pass submission approval. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    responses: { 202: { description: 'Queued' }, 409: { description: 'Submission is locked' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    const id = parseInt(String(req.params.id), 10);
    const found = takePendingSubmission(
      res,
      'pass',
      await PassSubmission.findByPk(id),
      'Submission not found or already processed',
    );
    if (!found.ok) return found.response;
    const locked = rejectIfSubmissionLocked(found.row, res);
    if (locked) return locked;
    return enqueueSubmissionItems(req, res, {
      kind: 'pass',
      action: 'approve',
      itemIds: [id],
      labelsByItemId: new Map([[id, passSubmissionLabel(found.row)]]),
      levelIdsByItemId: found.row.levelId
        ? new Map([[id, found.row.levelId]])
        : undefined,
    });
  },
);

router.put(
  '/passes/:id/decline',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminPassSubmissionDecline',
    summary: 'Decline pass submission',
    description: 'Enqueue pending pass submission decline. Super admin. Optional body: { reason } included in the submitter notification.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'Optional note, rule ids, and the player those rules apply to.',
      schema: {
        type: 'object',
        properties: {
          reason: { type: 'string', maxLength: LARGE_TEXT_MAX },
          note: { type: 'string', maxLength: LARGE_TEXT_MAX },
          ruleIds: { type: 'array', items: { type: 'integer' } },
          playerId: { type: 'integer' },
          other: { type: 'boolean' },
          skipWarningPoints: { type: 'boolean' },
        },
      },
    },
    responses: { 202: { description: 'Queued' }, 409: { description: 'Submission is locked' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    const id = parseInt(String(req.params.id), 10);
    const found = takePendingSubmission(
      res,
      'pass',
      await PassSubmission.findByPk(id),
      'Submission not found or already processed',
    );
    if (!found.ok) return found.response;
    const locked = rejectIfSubmissionLocked(found.row, res);
    if (locked) return locked;
    const ruleIds: number[] = [];
    if (Array.isArray(req.body?.ruleIds)) {
      for (const item of req.body.ruleIds) {
        const parsed = Number(item);
        if (Number.isInteger(parsed) && parsed > 0 && !ruleIds.includes(parsed)) ruleIds.push(parsed);
        if (ruleIds.length >= 30) break;
      }
    }
    const bodyPlayer = Number(req.body?.playerId);
    const playerId = Number.isInteger(bodyPlayer) && bodyPlayer > 0
      ? bodyPlayer
      : found.row.assignedPlayerId ?? null;
    const note = optionalReasonFromBody(req.body?.note ? { reason: req.body.note } : req.body);
    const includeOther = req.body?.other === true;
    const skipWarningPoints = req.body?.skipWarningPoints === true;
    let resolvedRuleIds = ruleIds;
    try {
      if (includeOther) resolvedRuleIds = await ensurePassOtherRuleId(ruleIds.slice(0, 29));
      if (resolvedRuleIds.length) {
        await assertPassRulesApplicable(resolvedRuleIds, playerId, note, skipWarningPoints);
      }
    } catch (error) {
      if (error instanceof RuleActionError) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    return enqueueSubmissionItems(req, res, {
      kind: 'pass',
      action: 'decline',
      itemIds: [id],
      labelsByItemId: new Map([[id, passSubmissionLabel(found.row)]]),
      levelIdsByItemId: found.row.levelId
        ? new Map([[id, found.row.levelId]])
        : undefined,
      reason: note,
      ruleIds: resolvedRuleIds,
      playerId,
      skipWarningPoints,
    });
  },
);

router.put(
  '/levels/:id/lock',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionLock',
    summary: 'Lock or unlock a pending level submission',
    description:
      'Park a pending level submission at the bottom of the review queue. Super admin. Body: { isLocked: boolean }.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'isLocked',
      schema: {
        type: 'object',
        properties: { isLocked: { type: 'boolean' } },
        required: ['isLocked'],
      },
      required: true,
    },
    responses: {
      200: { description: 'Lock updated' },
      ...standardErrorResponses,
    },
  }),
  async (req: Request, res: Response) => {
    return setPendingSubmissionLock(req, res, 'level');
  },
);

router.put(
  '/passes/:id/lock',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminPassSubmissionLock',
    summary: 'Lock or unlock a pending pass submission',
    description:
      'Park a pending pass submission at the bottom of the review queue. Super admin. Body: { isLocked: boolean }.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'isLocked',
      schema: {
        type: 'object',
        properties: { isLocked: { type: 'boolean' } },
        required: ['isLocked'],
      },
      required: true,
    },
    responses: {
      200: { description: 'Lock updated' },
      ...standardErrorResponses,
    },
  }),
  async (req: Request, res: Response) => {
    return setPendingSubmissionLock(req, res, 'pass');
  },
);

router.put(
  '/passes/:id([0-9]{1,20})',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminPassSubmissionPartial',
    summary: 'Partially update pending pass submission',
    description:
      'Update levelId, speed, judgements, keyCount, flags, and/or videoLink on a pending pass submission. Omitted nested keys are unchanged. keyCount syncs is12K/is16K flags. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description:
        'Partial fields: levelId (number), speed (number), keyCount (number|null), judgements (partial object), flags (partial object), videoLink (string). At least one required.',
      schema: {
        type: 'object',
        properties: {
          levelId: { type: 'number' },
          speed: { type: 'number' },
          keyCount: { type: 'integer', nullable: true },
          videoLink: { type: 'string' },
          judgements: {
            type: 'object',
            properties: {
              earlyDouble: { type: 'integer' },
              earlySingle: { type: 'integer' },
              ePerfect: { type: 'integer' },
              perfectMinus: { type: 'integer' },
              perfect: { type: 'integer' },
              perfectPlus: { type: 'integer' },
              lPerfect: { type: 'integer' },
              lateSingle: { type: 'integer' },
              lateDouble: { type: 'integer' },
            },
          },
          flags: {
            type: 'object',
            properties: {
              is12K: { type: 'boolean' },
              isNoHoldTap: { type: 'boolean' },
              is16K: { type: 'boolean' },
              isAdofaiV2: { type: 'boolean' },
              adofaiVersion: { type: 'integer' },
              isXPerfectMode: { type: 'boolean' },
              isXPerfectCombined: { type: 'boolean' },
            },
          },
        },
      },
      required: false,
    },
    responses: { 200: { description: 'Submission updated' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const submissionId = parseInt(req.params.id);
      if (Number.isNaN(submissionId) || submissionId <= 0) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Invalid submission id' });
      }

      const body = req.body as {
        levelId?: unknown;
        speed?: unknown;
        keyCount?: unknown;
        videoLink?: unknown;
        judgements?: Record<string, unknown>;
        flags?: Record<string, unknown>;
      };

      const hasLevelId = Object.prototype.hasOwnProperty.call(body, 'levelId');
      const hasSpeed = Object.prototype.hasOwnProperty.call(body, 'speed');
      const hasKeyCount = Object.prototype.hasOwnProperty.call(body, 'keyCount');
      const hasJudgements = Object.prototype.hasOwnProperty.call(body, 'judgements');
      const hasFlags = Object.prototype.hasOwnProperty.call(body, 'flags');
      const hasVideoLink = Object.prototype.hasOwnProperty.call(body, 'videoLink');

      if (!hasLevelId && !hasSpeed && !hasKeyCount && !hasJudgements && !hasFlags && !hasVideoLink) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({
          error:
            'Request body must include at least one of: levelId, speed, keyCount, judgements, flags, videoLink',
        });
      }

      const submission = await PassSubmission.findByPk(submissionId, {
        include: [...PASS_SUBMISSION_ADMIN_PUT_INCLUDES],
        transaction,
      });

      if (!submission) {
        await safeTransactionRollback(transaction, logger);
        return res.status(404).json({ error: 'Submission not found' });
      }

      if (submission.status !== 'pending') {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Only pending pass submissions can be edited' });
      }

      if (!submission.judgements || !submission.flags) {
        await safeTransactionRollback(transaction, logger);
        return res.status(500).json({ error: 'Submission judgements or flags missing' });
      }

      let touchedScoreInputs = false;

      if (hasLevelId) {
        const levelId = typeof body.levelId === 'number' ? body.levelId : parseInt(String(body.levelId), 10);
        if (Number.isNaN(levelId) || levelId <= 0) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: 'Invalid levelId' });
        }
        const levelExists = await Level.findByPk(levelId, { transaction });
        if (!levelExists) {
          await safeTransactionRollback(transaction, logger);
          return res.status(404).json({ error: 'Level not found' });
        }
        await submission.update({ levelId }, { transaction });
        touchedScoreInputs = true;
      }

      if (hasSpeed) {
        const speed = validateSpeedFloatInput(body.speed);
        await submission.update({ speed }, { transaction });
        touchedScoreInputs = true;
      }

      if (hasVideoLink) {
        const normalized =
          typeof body.videoLink === 'string' ? body.videoLink.trim() : '';
        if (!normalized) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: 'videoLink must be a non-empty string' });
        }
        await submission.update({ videoLink: normalized }, { transaction });
      }

      if (hasKeyCount) {
        const keyCountFields = buildKeyCountUpdateFields(body.keyCount);
        await submission.update({ keyCount: keyCountFields.keyCount }, { transaction });
        await submission.flags.update(
          { is12K: keyCountFields.is12K, is16K: keyCountFields.is16K },
          { transaction },
        );
      }

      if (hasJudgements && body.judgements && typeof body.judgements === 'object') {
        const j = body.judgements;
        const patch: Partial<Record<(typeof JUDGEMENT_FIELD_KEYS)[number], number>> = {};
        for (const key of JUDGEMENT_FIELD_KEYS) {
          if (Object.prototype.hasOwnProperty.call(j, key)) {
            patch[key] = sanitizeJudgementInt(j[key]);
          }
        }
        if (Object.keys(patch).length > 0) {
          await submission.judgements.update(patch, { transaction });
          touchedScoreInputs = true;
        }
      }

      if (hasFlags && body.flags && typeof body.flags === 'object') {
        const f = body.flags;
        const patch: Partial<{
          is12K: boolean;
          isNoHoldTap: boolean;
          is16K: boolean;
          isAdofaiV2: boolean;
          adofaiVersion: number;
          isXPerfectMode: boolean;
          isXPerfectCombined: boolean;
        }> = {};
        if (Object.prototype.hasOwnProperty.call(f, 'is12K')) {
          patch.is12K = f.is12K === true || f.is12K === 'true';
        }
        if (Object.prototype.hasOwnProperty.call(f, 'isNoHoldTap')) {
          patch.isNoHoldTap = f.isNoHoldTap === true || f.isNoHoldTap === 'true';
        }
        if (Object.prototype.hasOwnProperty.call(f, 'is16K')) {
          patch.is16K = f.is16K === true || f.is16K === 'true';
        }
        if (Object.prototype.hasOwnProperty.call(f, 'adofaiVersion')) {
          patch.adofaiVersion = parseAdofaiVersion(f.adofaiVersion);
          patch.isAdofaiV2 = isAdofaiV2FromVersion(patch.adofaiVersion);
        } else if (Object.prototype.hasOwnProperty.call(f, 'isAdofaiV2')) {
          patch.isAdofaiV2 = f.isAdofaiV2 === true || f.isAdofaiV2 === 'true';
          patch.adofaiVersion = patch.isAdofaiV2 ? 1 : parseAdofaiVersion(submission.flags.adofaiVersion);
        }
        if (Object.prototype.hasOwnProperty.call(f, 'isXPerfectCombined')) {
          patch.isXPerfectCombined = f.isXPerfectCombined === true || f.isXPerfectCombined === 'true';
        }
        if (Object.prototype.hasOwnProperty.call(f, 'isXPerfectMode')) {
          patch.isXPerfectMode = f.isXPerfectMode === true || f.isXPerfectMode === 'true';
          if (!patch.isXPerfectMode) patch.isXPerfectCombined = false;
        }
        if (Object.keys(patch).length > 0) {
          await submission.flags.update(patch, { transaction });
          touchedScoreInputs = true;
        }
      }

      if (touchedScoreInputs) {
        await submission.reload({
          include: [...PASS_SUBMISSION_ADMIN_PUT_INCLUDES],
          transaction,
        });

        const level = submission.level;
        const judgements = submission.judgements;
        const flags = submission.flags;

        if (!level?.difficulty || !judgements || !flags) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({
            error: 'Cannot recalculate score: level difficulty or judgements/flags missing',
          });
        }

        const prepared = preparePassJudgementsForPersist({
          judgements: unwrapJudgements(judgements),
          adofaiVersion: parseAdofaiVersion(flags.adofaiVersion),
          isXPerfectMode: !!flags.isXPerfectMode,
          isXPerfectCombined: !!flags.isXPerfectCombined,
          passMetaFlags: flags.passMetaFlags,
          midspinCount: (level as { midspinCount?: unknown }).midspinCount,
        });
        await judgements.update({ ...prepared.judgements }, { transaction });
        await flags.update(
          {
            isAdofaiV2: prepared.isAdofaiV2,
            isXPerfectMode: prepared.isXPerfectMode,
            isXPerfectCombined: prepared.isXPerfectCombined,
            passMetaFlags: prepared.passMetaFlagsDb,
          },
          { transaction },
        );

        const judgementData = prepared.judgements;

        const speed = submission.speed ?? 1;
        let accuracy: number;
        let scoreV2: number;
        try {
          ({ accuracy, scoreV2 } = computePassScoreV2(
            {
              speed,
              judgements: judgementData as IPassSubmissionJudgements,
              isNoHoldTap: flags.isNoHoldTap || false,
            },
            level,
          ));
        } catch (err) {
          await safeTransactionRollback(transaction, logger);
          if (err instanceof PassScoreCalculationError) {
            return res.status(400).json({ error: err.message });
          }
          throw err;
        }

        if (!isValidNumber(accuracy)) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: 'Invalid judgements — could not calculate accuracy' });
        }
        if (!isValidNumber(scoreV2)) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: 'Invalid score — check level and judgements' });
        }

        await submission.update({ scoreV2, accuracy }, { transaction });
      }

      await submission.reload({
        include: [...PASS_SUBMISSION_ADMIN_PUT_INCLUDES],
        transaction,
      });

      sseManager.broadcastToSources([SSE_SOURCES.admin], {
        type: 'submissionUpdate',
        data: {
          action: 'update',
          submissionId: String(submissionId),
          submissionType: 'pass',
        },
      });

      await transaction.commit();
      await safeSyncPendingSubmissionDocument('pass', submissionId);

      const passJson = submission.get({plain: true}) as Record<string, unknown>;
      await attachYoutubeIdsToPassRows([passJson]);

      return res.json({
        message: 'Pass submission updated successfully',
        submission: passJson,
      });
    } catch (error) {
      await safeTransactionRollback(transaction, logger);
      const errorDetails = extractErrorDetails(error);
      logger.error('Error updating pass submission:', {
        submissionId: req.params.id,
        errorMessage: errorDetails.message,
        sqlQuery: errorDetails.sql,
        originalError: errorDetails.original,
      });
      return res.status(500).json({
        error: 'Failed to update pass submission',
        details: errorDetails.message,
      });
    }
  },
);

router.put(
  '/passes/:id/assign-player',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminPassSubmissionAssignPlayer',
    summary: 'Assign player to pass submission',
    description: 'Assign a player to a pending pass submission. Body: playerId. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'playerId', schema: { type: 'object', properties: { playerId: { type: 'number' } }, required: ['playerId'] }, required: true },
    responses: { 200: { description: 'Player assigned' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const {playerId} = req.body;
      const submission = await PassSubmission.findByPk(parseInt(req.params.id), {
        include: [...PASS_SUBMISSION_ADMIN_PUT_INCLUDES],
        transaction,
      });

      if (!submission) {
        await safeTransactionRollback(transaction, logger);
        return res.status(404).json({error: 'Submission not found'});
      }

      await submission.update({assignedPlayerId: playerId}, {transaction});

      await submission.reload({
        include: [...PASS_SUBMISSION_ADMIN_PUT_INCLUDES],
        transaction,
      });

      sseManager.broadcastToSources([SSE_SOURCES.admin], {
        type: 'submissionUpdate',
        data: {
          action: 'assign-player',
          submissionId: req.params.id,
          submissionType: 'pass',
        },
      });

      await transaction.commit();
      await safeSyncPendingSubmissionDocument('pass', submission.id);

      const assignedJson = submission.get({plain: true}) as Record<string, unknown>;
      await attachYoutubeIdsToPassRows([assignedJson]);

      return res.json({
        message: 'Player assigned successfully',
        submission: assignedJson,
      });
    } catch (error) {
      await safeTransactionRollback(transaction, logger);
      const errorDetails = extractErrorDetails(error);
      logger.error('Error assigning player:', {
        submissionId: req.params.id,
        playerId: req.body.playerId,
        errorMessage: errorDetails.message,
        sqlQuery: errorDetails.sql,
        originalError: errorDetails.original,
      });
      return res.status(500).json({
        error: 'Failed to assign player',
        details: errorDetails.message,
      });
    }
  }
);

// Auto-approve pass submissions
/* DISABLED
router.post(
  '/auto-approve/passes',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminAutoApprovePasses',
    summary: 'Auto-approve pass submissions',
    description: 'Enqueue all pending pass submissions that have an assigned player. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    responses: { 202: { description: 'Queued' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const pendingSubmissions = await PassSubmission.findAll({
        where: { status: 'pending', isLocked: false, assignedPlayerId: { [Op.ne]: null } },
        attributes: ['id', 'title', 'passer', 'levelId'],
      });
      if (pendingSubmissions.length === 0) {
        return res.status(202).json({
          requestId: null,
          queued: false,
          addedItemIds: [],
        });
      }
      const labelsByItemId = new Map<number, string>();
      const levelIdsByItemId = new Map<number, number>();
      for (const row of pendingSubmissions) {
        labelsByItemId.set(row.id, passSubmissionLabel(row));
        if (row.levelId) levelIdsByItemId.set(row.id, row.levelId);
      }
      return enqueueSubmissionItems(req, res, {
        kind: 'pass',
        action: 'approve',
        origin: 'auto',
        itemIds: pendingSubmissions.map(row => row.id),
        labelsByItemId,
        levelIdsByItemId,
      });
    } catch (error) {
      const errorDetails = extractErrorDetails(error);
      logger.error('Error in auto-approve enqueue:', {
        errorMessage: errorDetails.message,
      });
      return res.status(500).json({
        error: 'Failed to auto-approve submissions',
        details: errorDetails.message,
      });
    }
  },
);
*/


// Add endpoint to update profiles
router.put(
  '/levels/:id/profiles',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionProfiles',
    summary: 'Update level submission profiles',
    description: 'Update creator requests and team request data for a submission. Body: creatorRequests?, teamRequestData?.',
    tags: ['Admin', 'Submissions'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'creatorRequests, teamRequestData', schema: { type: 'object' }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;

  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { creatorRequests, teamRequestData } = req.body;

    // Simple updates without complex logic
    if (creatorRequests) {
      await Promise.all(creatorRequests.map(async (request: any) => {
        if (!request.id) return;

        await LevelSubmissionCreatorRequest.update({
          creatorId: request.creatorId,
          creatorName: request.creatorName,
          role: request.role,
          isNewRequest: false
        }, {
          where: {
            id: request.id,
            submissionId: id
          },
          transaction
        });
      }));
    }

    if (teamRequestData) {
      await LevelSubmissionTeamRequest.update({
        teamId: teamRequestData.teamId,
        teamName: teamRequestData.teamName,
        isNewRequest: false
      }, {
        where: { submissionId: id },
        transaction
      });
    }

    await transaction.commit();

    // Fetch fresh complete object with all associations AFTER committing the transaction
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests',
          include: [{
            model: Creator,
            as: 'creator',
            include: [
              {
                model: User,
                as: 'user',
                attributes: ['id', 'username']
              },
              {
                model: LevelCredit,
                as: 'credits',
                attributes: ['id', 'role']
              }
            ]
          }]
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData',
          include: [{
            model: Team,
            as: 'team',
            include: [
              {
                model: Creator,
                as: 'teamCreators',
                through: { attributes: [] },
                required: false
              }
            ]
          }]
        }
      ]
    });

    if (!updatedSubmission) {
      return res.status(404).json({ error: 'Submission not found' });
    }

    // Process the submission data to match the format used in pending submissions
    const submissionData = updatedSubmission.toJSON();

    // Process creator requests
    submissionData.creatorRequests = submissionData.creatorRequests?.map((request: any) => {
      if (request.creator?.credits) {
        const credits = request.creator.credits;
        const creditStats = {
          charterCount: credits.filter((credit: any) => credit.role === 'charter').length,
          vfxerCount: credits.filter((credit: any) => credit.role === 'vfxer').length,
          totalCredits: credits.length
        };
        request.creator.credits = creditStats;
      }
      return request;
    });

    // Process team request data
    if (submissionData.teamRequestData?.team) {
      const team = submissionData.teamRequestData.team;
      team.credits = {
        totalLevels: team.levels?.length || 0,
        memberCount: team.members?.length || 0
      };
      // Clean up levels array to avoid sending too much data
      delete team.levels;
    }

    return res.json(submissionData);

  } catch (error) {
    await safeTransactionRollback(transaction, logger);
    logger.error('Error updating submission profiles:', error);
    return res.status(500).json({ error: 'Failed to update submission profiles' });
  }
});

// Assign creator to submission
router.put(
  '/levels/:id/assign-creator',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionAssignCreator',
    summary: 'Assign creator to submission',
    description: 'Assign existing creator to a creator request. Body: creatorId, role, creditRequestId. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'creatorId, role, creditRequestId', schema: { type: 'object', properties: { creatorId: { type: 'number' }, role: { type: 'string' }, creditRequestId: { type: 'number' } }, required: ['creatorId', 'role', 'creditRequestId'] }, required: true },
    responses: { 200: { description: 'Creator assigned' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;

    try {
      transaction = await sequelize.transaction();
      const { id } = req.params;
      const { creatorId, role, creditRequestId } = req.body;

      if (!creatorId || !role || !creditRequestId) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Creator ID, role, and credit request ID are required' });
      }

      // Verify submission exists
      const submission = await LevelSubmission.findOne({
        where: { id },
        include: [
          {
            model: LevelSubmissionCreatorRequest,
            as: 'creatorRequests'
          }
        ],
        transaction
      });

      if (!submission) {
        await safeTransactionRollback(transaction, logger);
        return res.status(404).json({ error: 'Submission not found' });
      }

      // Verify creator exists and get their name
      const creator = await Creator.findByPk(creatorId, { transaction });
      if (!creator) {
        await safeTransactionRollback(transaction, logger);
        return res.status(404).json({ error: 'Creator not found' });
      }

      // Find and update the specific creator request
      const creatorRequest = await LevelSubmissionCreatorRequest.findOne({
        where: {
          id: creditRequestId,
          submissionId: parseInt(id),
          role
        },
        transaction
      });

      if (!creatorRequest) {
        await safeTransactionRollback(transaction, logger);
        return res.status(404).json({ error: 'Credit request not found' });
      }

      // Update the request
      await creatorRequest.update({
        creatorId,
        creatorName: creator.name,
        isNewRequest: false
      }, { transaction });

      await transaction.commit();

      return res.json({
        message: 'Creator assigned successfully',
        creatorRequest
      });
    } catch (error) {
      await safeTransactionRollback(transaction, logger);
      logger.error('Error assigning creator:', error);
      return res.status(500).json({ error: 'Failed to assign creator' });
    }
  }
);

// Add endpoint to create and assign creator in one step
router.post(
  '/levels/:id/creators',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionCreators',
    summary: 'Create and assign creator',
    description: 'Create creator/team and assign to submission. Body: name, aliases?, role, creditRequestId.',
    tags: ['Admin', 'Submissions'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'name, aliases, role, creditRequestId', schema: { type: 'object', properties: { name: { type: 'string' }, aliases: { type: 'array', items: { type: 'string' } }, role: { type: 'string' }, creditRequestId: { type: 'number' } }, required: ['name', 'role', 'creditRequestId'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;

  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { name, aliases, role, creditRequestId } = req.body;

    if (!name || !role || !creditRequestId) {
      await safeTransactionRollback(transaction, logger);
      return res.status(400).json({ error: 'Name, role, and credit request ID are required' });
    }

    // Find the submission with both creator and team requests
    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests'
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction, logger);
      return res.status(404).json({ error: 'Submission not found' });
    }

    const trimmedName = String(name).trim();
    const submissionId = parseInt(id, 10);
    const requestId = parseInt(creditRequestId, 10);
    if (!Number.isFinite(requestId)) {
      await safeTransactionRollback(transaction, logger);
      return res.status(400).json({ error: 'Name, role, and credit request ID are required' });
    }

    const lowerEq = literal(`LOWER(name) = LOWER(${sequelize.escape(trimmedName)})`);

    if (role === 'team') {
      const teamRequest = submission.teamRequestData;
      if (!teamRequest) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Team request not found for this submission' });
      }
      if (Number(teamRequest.id) !== requestId) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Credit request ID does not match the team request' });
      }

      const existingTeam = await Team.findOne({
        where: { [Op.and]: lowerEq },
        transaction,
      });
      const existingTeamAlias = await TeamAlias.findOne({
        where: { [Op.and]: lowerEq },
        transaction,
      });
      if (existingTeam || existingTeamAlias) {
        await safeTransactionRollback(transaction, logger);
        return res.status(409).json({
          error: 'A team with this name already exists. Assign them instead.',
        });
      }

      let team;
      try {
        team = await createTeam(
          {
            name: trimmedName,
            aliases: Array.isArray(aliases) ? aliases : [],
          },
          transaction,
        );
      } catch (error) {
        if (error instanceof TeamMutationError) {
          await safeTransactionRollback(transaction, logger);
          const isNameTaken = /already exists/i.test(error.message);
          return res.status(isNameTaken ? 409 : error.status).json({ error: error.message });
        }
        throw error;
      }

      await LevelSubmissionTeamRequest.update({
        teamId: team.id,
        teamName: team.name,
        isNewRequest: false
      }, {
        where: { id: teamRequest.id, submissionId },
        transaction
      });
    } else {
      const creatorRoles: string[] = [CreditRole.CHARTER, CreditRole.VFXER, CreditRole.SPECIAL_THANKS];
      if (!creatorRoles.includes(role)) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Invalid role' });
      }

      const creatorRequest = submission.creatorRequests?.find(
        (request) => Number(request.id) === requestId
      );
      if (!creatorRequest) {
        await safeTransactionRollback(transaction, logger);
        return res.status(400).json({ error: 'Credit request not found for this submission' });
      }

      const existingCreator = await Creator.findOne({
        where: { [Op.and]: lowerEq },
        transaction,
      });
      const existingCreatorAlias = await CreatorAlias.findOne({
        where: { [Op.and]: lowerEq },
        transaction,
      });
      if (existingCreator || existingCreatorAlias) {
        await safeTransactionRollback(transaction, logger);
        return res.status(409).json({
          error: 'A creator with this name already exists. Assign them instead.',
        });
      }

      const creator = await Creator.create({
        name: trimmedName,
        verificationStatus: 'pending',
      }, { transaction });

      if (aliases && Array.isArray(aliases) && aliases.length > 0) {
        const aliasResult = await validateCreatorAliasListForSelf(
          sequelize,
          creator.id,
          creator.name,
          aliases,
        );
        if (!aliasResult.ok) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: aliasResult.error });
        }
        await replaceCreatorAliasesForCreator(creator.id, aliasResult.names, transaction);
      }

      await LevelSubmissionCreatorRequest.update({
        creatorId: creator.id,
        creatorName: creator.name,
        isNewRequest: false
      }, {
        where: {
          id: requestId,
          submissionId
        },
        transaction
      });
    }

    await transaction.commit();

    // Fetch fresh complete object with all associations AFTER committing the transaction
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests',
          include: [{
            model: Creator,
            as: 'creator',
            include: [
              {
                model: User,
                as: 'user',
                attributes: ['id', 'username']
              },
              {
                model: LevelCredit,
                as: 'credits',
                attributes: ['id', 'role']
              }
            ]
          }]
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData',
          include: [{
            model: Team,
            as: 'team',
            include: [
              {
                model: Creator,
                as: 'teamCreators',
                through: { attributes: [] },
                required: false
              }
            ]
          }]
        }
      ]
    });

    if (!updatedSubmission) {
      return res.status(404).json({ error: 'Submission not found' });
    }

    // Process the submission data to match the format used in pending submissions
    const submissionData = updatedSubmission.toJSON();

    // Process creator requests
    submissionData.creatorRequests = submissionData.creatorRequests?.map((request: any) => {
      if (request.creator?.credits) {
        const credits = request.creator.credits;
        const creditStats = {
          charterCount: credits.filter((credit: any) => credit.role === 'charter').length,
          vfxerCount: credits.filter((credit: any) => credit.role === 'vfxer').length,
          totalCredits: credits.length
        };
        request.creator.credits = creditStats;
      }
      return request;
    });

    // Process team request data
    if (submissionData.teamRequestData?.team) {
      const team = submissionData.teamRequestData.team;
      team.credits = {
        totalLevels: team.levels?.length || 0,
        memberCount: team.members?.length || 0
      };
      // Clean up levels array to avoid sending too much data
      delete team.levels;
    }

    return res.json(submissionData);

  } catch (error) {
    await safeTransactionRollback(transaction, logger);
    logger.error('Error creating and assigning creator:', error);
    return res.status(500).json({ error: 'Failed to create and assign creator' });
  }
});

// Add a new creator request
router.post(
  '/levels/:id/creator-requests',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionCreatorRequests',
    summary: 'Add creator request',
    description: 'Add a new creator/team request to submission. Body: role.',
    tags: ['Admin', 'Submissions'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'role', schema: { type: 'object', properties: { role: { type: 'string' } }, required: ['role'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;

  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { role } = req.body;

    if (!role) {
      await safeTransactionRollback(transaction, logger);
      return res.status(400).json({ error: 'Role is required' });
    }

    // Find the submission
    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction, logger);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // Create a new creator request with a placeholder name
    const roleKey = typeof role === 'string' ? role : '';
    const rolePlaceholderLabels: Record<string, string> = {
      charter: 'Charter',
      vfxer: 'Vfxer',
      specialThanks: 'Special Thanks',
      team: 'Team',
    };
    const placeholderLabel =
      rolePlaceholderLabels[roleKey] ||
      (roleKey ? roleKey.charAt(0).toUpperCase() + roleKey.slice(1) : 'Creator');
    const placeholderName = `New ${placeholderLabel}`;

    if (role === 'team') {
      await LevelSubmissionTeamRequest.create({
      submissionId: parseInt(id),
      teamName: placeholderName,
      isNewRequest: true
    }, { transaction })
    } else {
      await LevelSubmissionCreatorRequest.create({
      submissionId: parseInt(id),
      role,
      creatorName: placeholderName,
      isNewRequest: true
    }, { transaction });
    }

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests',
          include: [{
            model: Creator,
            as: 'creator',
            include: [
              {
                model: User,
                as: 'user',
                attributes: ['id', 'username']
              },
              {
                model: LevelCredit,
                as: 'credits',
                attributes: ['id', 'role']
              }
            ]
          }]
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData',
          include: [{
            model: Team,
            as: 'team',
            include: [
              {
                model: Creator,
                as: 'teamCreators',
                through: { attributes: [] },
                required: false
              }
            ]
          }]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction, logger);
    logger.error('Error adding creator request:', error);
    return res.status(500).json({ error: 'Failed to add creator request' });
  }
});

// Remove a creator request
router.delete(
  '/levels/:id/creator-requests/:requestId',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'deleteAdminLevelSubmissionCreatorRequest',
    summary: 'Remove creator request',
    description: 'Remove a creator or team request from submission.',
    tags: ['Admin', 'Submissions'],
    params: { id: stringIdParamSpec, requestId: stringIdParamSpec },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;

  try {
    transaction = await sequelize.transaction();
    const { id, requestId } = req.params;

    // Find the submission
    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests'
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData'
        }
      ],
      transaction
    });

    if (!submission || !submission.creatorRequests) {
      await safeTransactionRollback(transaction, logger);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // First check if this is a team request
    const teamRequest = await LevelSubmissionTeamRequest.findOne({
      where: { id: parseInt(requestId), submissionId: id },
      transaction
    });

    if (teamRequest) {
      // Handle team request deletion
      await LevelSubmissionTeamRequest.destroy({
        where: {
          id: requestId,
          submissionId: id
        },
        transaction
      });
    } else {
      // Handle creator request deletion
      const request = submission.creatorRequests.find(r => r.id === parseInt(requestId));
      const isCharter = request?.role === CreditRole.CHARTER;

      if (isCharter) {
        const charterCount = submission.creatorRequests.filter(r => r.role === CreditRole.CHARTER).length;
        if (charterCount <= 1) {
          await safeTransactionRollback(transaction, logger);
          return res.status(400).json({ error: 'Cannot remove the last charter' });
        }
      }

      // Delete the creator request
      await LevelSubmissionCreatorRequest.destroy({
        where: {
          id: requestId,
          submissionId: id
        },
        transaction
      });
    }

    await transaction.commit();

    // Return the updated submission
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionCreatorRequest,
          as: 'creatorRequests'
        },
        {
          model: LevelSubmissionTeamRequest,
          as: 'teamRequestData'
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction, logger);
    logger.error('Error removing creator request:', error);
    return res.status(500).json({ error: 'Failed to remove creator request' });
  }
});

// Mount song/artist management routes (submissions-song-artist.ts)
router.use('/', submissionSongArtistRoutes);
router.use('/', submissionUploadRoutes);

export default router;
