import {Router, Request, Response} from 'express';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import {Auth} from '@/server/middleware/auth.js';
import {permissionFlags} from '@/config/constants.js';
import {hasFlag} from '@/misc/utils/auth/permissionUtils.js';
import {respondMysqlClientError} from '@/misc/utils/db/mysqlClientError.js';
import {normalizeSiteLanguage} from '@/config/siteLanguages.js';
import {isRuleScope} from '@/server/services/rules/rulePolicy.js';
import {
  createCatalogRule,
  createRuleGroup,
  listAdminCatalog,
  reorderRuleGroups,
  reorderRules,
  RuleCatalogError,
  updateCatalogRule,
  updatePassPolicy,
  updateRuleGroup,
  upsertGroupLocale,
  upsertRuleLocale,
} from '@/server/services/rules/ruleCatalogService.js';
import {
  appealPermanentBan,
  applyPassRules,
  getPlayerRuleHistory,
  listLevelCensorReasons,
  RuleActionError,
  setLevelCensorReasons,
  withdrawRuleIncident,
} from '@/server/services/rules/ruleEnforcementService.js';
import {PlayerBanError} from '@/server/services/accounts/playerBanUtils.js';

const router: Router = Router();

function sendError(res: Response, error: unknown, label: string) {
  if (
    error instanceof RuleCatalogError
    || error instanceof RuleActionError
    || error instanceof PlayerBanError
  ) {
    return res.status(error.status).json({error: error.message});
  }
  return respondMysqlClientError(res, error, label, {logLabel: label});
}

function positiveId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function idList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 40);
}

router.get(
  '/',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'getAdminRuleCatalog',
    summary: 'Editable rule catalog',
    tags: ['Admin', 'Rules'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Groups, locales, and pass policy'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const scope = isRuleScope(req.query.scope) ? req.query.scope : 'pass';
      return res.json(await listAdminCatalog(scope));
    } catch (error) {
      return sendError(res, error, 'Failed to load the rule catalog');
    }
  },
);

router.put(
  '/policy',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putPassRulePolicy',
    summary: 'Update the pass warning and ban ladder',
    tags: ['Admin', 'Rules'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Updated policy'}},
  }),
  async (req: Request, res: Response) => {
    try {
      return res.json(await updatePassPolicy(req.body ?? {}));
    } catch (error) {
      return sendError(res, error, 'Failed to update the pass policy');
    }
  },
);

router.post(
  '/groups',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const group = await createRuleGroup(req.body ?? {});
      return res.status(201).json({id: group.id});
    } catch (error) {
      return sendError(res, error, 'Failed to create the group');
    }
  },
);

router.put(
  '/groups/reorder',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const scope = req.body?.scope;
      if (!isRuleScope(scope)) return res.status(400).json({error: 'Scope must be pass or level'});
      await reorderRuleGroups(scope, idList(req.body?.ids));
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to reorder groups');
    }
  },
);

router.patch(
  '/groups/:id',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return res.status(400).json({error: 'Invalid group id'});
      await updateRuleGroup(id, req.body ?? {});
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to update the group');
    }
  },
);

router.put(
  '/groups/:id/locales/:languageCode',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return res.status(400).json({error: 'Invalid group id'});
      await upsertGroupLocale(id, String(req.params.languageCode), req.body ?? {});
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to save the group translation');
    }
  },
);

router.put(
  '/rules/reorder',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const groupId = positiveId(req.body?.groupId);
      if (!groupId) return res.status(400).json({error: 'Invalid group id'});
      await reorderRules(groupId, idList(req.body?.ids));
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to reorder rules');
    }
  },
);

router.post(
  '/rules',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const rule = await createCatalogRule(req.body ?? {});
      return res.status(201).json({id: rule.id});
    } catch (error) {
      return sendError(res, error, 'Failed to create the rule');
    }
  },
);

router.patch(
  '/rules/:id',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return res.status(400).json({error: 'Invalid rule id'});
      await updateCatalogRule(id, req.body ?? {});
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to update the rule');
    }
  },
);

router.put(
  '/rules/:id/locales/:languageCode',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const id = positiveId(req.params.id);
      if (!id) return res.status(400).json({error: 'Invalid rule id'});
      await upsertRuleLocale(id, String(req.params.languageCode), req.body ?? {});
      return res.json({ok: true});
    } catch (error) {
      return sendError(res, error, 'Failed to save the rule translation');
    }
  },
);

router.get(
  '/players/:playerId',
  Auth.submissionReviewer(),
  async (req: Request, res: Response) => {
    try {
      const playerId = positiveId(req.params.playerId);
      if (!playerId) return res.status(400).json({error: 'Invalid player id'});
      const lang = typeof req.query.lang === 'string' ? normalizeSiteLanguage(req.query.lang) : 'en';
      return res.json(await getPlayerRuleHistory(playerId, lang));
    } catch (error) {
      return sendError(res, error, 'Failed to load player rule history');
    }
  },
);

router.post(
  '/players/:playerId/actions',
  Auth.submissionReviewer(),
  async (req: Request, res: Response) => {
    try {
      const playerId = positiveId(req.params.playerId);
      if (!playerId) return res.status(400).json({error: 'Invalid player id'});
      const applied = await applyPassRules({
        ruleIds: idList(req.body?.ruleIds),
        includeOther: req.body?.other === true,
        skipWarningPoints: req.body?.skipWarningPoints === true,
        playerId,
        actorId: req.user?.id ?? null,
        passId: positiveId(req.body?.passId),
        note: typeof req.body?.note === 'string' ? req.body.note : null,
      });
      const history = await getPlayerRuleHistory(playerId, 'en');
      return res.json({
        reasonText: applied.reasonText,
        warningsSkipped: applied.warningsSkipped,
        ...history,
      });
    } catch (error) {
      return sendError(res, error, 'Failed to apply rules');
    }
  },
);

router.post(
  '/players/:playerId/appeal',
  Auth.submissionReviewer(),
  async (req: Request, res: Response) => {
    try {
      const playerId = positiveId(req.params.playerId);
      if (!playerId) return res.status(400).json({error: 'Invalid player id'});
      await appealPermanentBan(playerId, req.user?.id ?? null);
      return res.json(await getPlayerRuleHistory(playerId, 'en'));
    } catch (error) {
      return sendError(res, error, 'Failed to appeal the ban');
    }
  },
);

router.post(
  '/incidents/:incidentId/withdraw',
  Auth.submissionReviewer(),
  async (req: Request, res: Response) => {
    try {
      const incidentId = positiveId(req.params.incidentId);
      if (!incidentId) return res.status(400).json({error: 'Invalid incident id'});
      const incident = await withdrawRuleIncident(
        incidentId,
        req.user?.id ?? null,
        typeof req.body?.reason === 'string' ? req.body.reason : null,
        hasFlag(req.user, permissionFlags.SUPER_ADMIN),
      );
      return res.json({id: incident.id, status: incident.status});
    } catch (error) {
      return sendError(res, error, 'Failed to withdraw the warning');
    }
  },
);

router.get(
  '/levels/:levelId',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const levelId = positiveId(req.params.levelId);
      if (!levelId) return res.status(400).json({error: 'Invalid level id'});
      return res.json(await listLevelCensorReasons(levelId, 'en', true));
    } catch (error) {
      return sendError(res, error, 'Failed to load censor reasons');
    }
  },
);

router.put(
  '/levels/:levelId',
  Auth.superAdmin(),
  async (req: Request, res: Response) => {
    try {
      const levelId = positiveId(req.params.levelId);
      if (!levelId) return res.status(400).json({error: 'Invalid level id'});
      return res.json(await setLevelCensorReasons(levelId, idList(req.body?.ruleIds), req.user?.id ?? null));
    } catch (error) {
      return sendError(res, error, 'Failed to save censor reasons');
    }
  },
);

export default router;
