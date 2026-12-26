import {Router, Request, Response} from 'express';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import {Auth} from '@/server/middleware/auth.js';
import {Cache} from '@/server/middleware/cache.js';
import {respondMysqlClientError} from '@/misc/utils/db/mysqlClientError.js';
import {normalizeSiteLanguage} from '@/config/siteLanguages.js';
import {isRuleScope} from '@/server/services/rules/rulePolicy.js';
import {listPublicCatalog, RULES_CACHE_TAG, RuleCatalogError} from '@/server/services/rules/ruleCatalogService.js';
import {getPlayerRuleHistory, listLevelCensorReasons, RuleActionError} from '@/server/services/rules/ruleEnforcementService.js';
import {banAppealStandingFor} from '@/server/services/requests/levelRequestService.js';

const router: Router = Router();

function languageOf(req: Request): string {
  const query = typeof req.query.lang === 'string' ? req.query.lang : null;
  return normalizeSiteLanguage(query);
}

function sendError(res: Response, error: unknown, label: string) {
  if (error instanceof RuleCatalogError || error instanceof RuleActionError) {
    return res.status(error.status).json({error: error.message});
  }
  return respondMysqlClientError(res, error, label, {logLabel: label});
}

router.get(
  '/mine',
  Auth.user(),
  ApiDoc({
    operationId: 'getMyPassRuleStanding',
    summary: 'Warning and ban standing for the signed-in player',
    tags: ['Rules'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Standing'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const playerId = req.user?.playerId;
      if (!playerId) {
        return res.json({
          activePoints: 0,
          pendingPoints: 0,
          warningCap: 5,
          incidents: [],
          banKey: null,
          appeal: {eligible: false, used: false, pendingRequestId: null},
        });
      }
      const history = await getPlayerRuleHistory(playerId, languageOf(req));
      const appeal = req.user?.id
        ? await banAppealStandingFor(req.user.id, {
          id: playerId,
          isBanned: history.isBanned,
          bannedUntil: history.bannedUntil,
        })
        : {banKey: null, eligible: false, used: false, pendingRequestId: null};
      return res.json({
        activePoints: history.activePoints,
        pendingPoints: history.pendingPoints,
        warningCap: history.warningCap,
        warningBanCount: history.warningBanCount,
        isBanned: history.isBanned,
        bannedUntil: history.bannedUntil,
        banKey: appeal.banKey,
        appeal: {
          eligible: appeal.eligible,
          used: appeal.used,
          pendingRequestId: appeal.pendingRequestId,
        },
        incidents: history.incidents
          .filter((row) => row.status === 'pending' || row.status === 'active')
          .map((row) => ({
            id: row.id,
            title: row.title,
            status: row.status === 'pending' ? 'active' : row.status,
            pointsApplied: row.pointsApplied,
            expiresAt: row.expiresAt,
            createdAt: row.createdAt,
          })),
      });
    } catch (error) {
      return sendError(res, error, 'Failed to load pass standing');
    }
  },
);

router.get(
  '/levels/:levelId',
  ApiDoc({
    operationId: 'getLevelCensorReasons',
    summary: 'Censor reasons currently shown on a chart',
    tags: ['Rules'],
    responses: {200: {description: 'Reasons, empty unless the chart is censored'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const levelId = Number(req.params.levelId);
      if (!Number.isInteger(levelId) || levelId <= 0) {
        return res.status(400).json({error: 'Invalid level id'});
      }
      return res.json(await listLevelCensorReasons(levelId, languageOf(req), false));
    } catch (error) {
      return sendError(res, error, 'Failed to load censor reasons');
    }
  },
);

router.get(
  '/',
  Cache({ttl: 60, prefix: 'rules:catalog', tags: [RULES_CACHE_TAG]}),
  ApiDoc({
    operationId: 'getRuleCatalog',
    summary: 'Public pass or censor rule catalog',
    tags: ['Rules'],
    query: {
      scope: {schema: {type: 'string', enum: ['pass', 'level']}},
      lang: {schema: {type: 'string'}},
    },
    responses: {200: {description: 'Enabled groups and rules'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const scope = isRuleScope(req.query.scope) ? req.query.scope : 'pass';
      return res.json(await listPublicCatalog(scope, languageOf(req)));
    } catch (error) {
      return sendError(res, error, 'Failed to load rules');
    }
  },
);

export default router;
