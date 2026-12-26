import {Router, Request, Response, NextFunction} from 'express';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import {Auth} from '@/server/middleware/auth.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {LevelRequestError} from '@/server/services/requests/levelRequestService.js';
import {REPORT_EVIDENCE_MAX_FILES} from '@/misc/utils/data/levelRequestValidation.js';
import {safeParseJSON} from '@/server/routes/v2/misc/form/shared/json.js';
import {
  reportEvidenceMultipart,
  cleanupEvidenceTempfiles,
} from '@/server/routes/v2/misc/form/shared/evidenceMultipart.js';
import {
  createBanAppealRequest,
  createLevelRequest,
  getLevelRequestForViewer,
  levelRequestEligibility,
  countOpenLevelRequests,
  listLevelRequests,
  listOwnLevelRequests,
  applyLevelRequestAction,
  applyLevelRequestBulkAction,
  postLevelRequestDiscord,
  updateLevelRequestStaff,
  updateOwnLevelRequest,
  withdrawLevelRequest,
  selectLevelRequestChart,
} from '@/server/services/requests/levelRequestService.js';

const router = Router();

function viewer(req: Request) {
  const user = req.user;
  if (!user?.id) return null;
  return {
    id: user.id,
    playerId: user.playerId ?? null,
    permissionFlags: user.permissionFlags,
  };
}

function parseLevelRequestBody(req: Request): Record<string, unknown> {
  if (req.is('multipart/form-data')) {
    const parsed = safeParseJSON<Record<string, unknown>>(
      req.body?.meta as string | object | null | undefined,
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new LevelRequestError(400, 'meta', 'Missing or invalid meta field');
    }
    return parsed;
  }
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

function uploadedEvidenceFiles(req: Request): Express.Multer.File[] {
  return Array.isArray(req.files) ? req.files : [];
}

function reportEvidenceUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }
  reportEvidenceMultipart(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    void cleanupEvidenceTempfiles(uploadedEvidenceFiles(req));
    const code = err && typeof err === 'object' && 'code' in err ? String((err as {code: string}).code) : '';
    if (code === 'LIMIT_FILE_SIZE') {
      sendError(res, new LevelRequestError(400, 'evidence_size', 'Each evidence image must be under 10 MB', {maxMb: 10}), 'Failed to upload evidence');
      return;
    }
    if (code === 'LIMIT_FILE_COUNT' || code === 'LIMIT_UNEXPECTED_FILE') {
      sendError(res, new LevelRequestError(
        400,
        'evidence_max',
        `You can attach up to ${REPORT_EVIDENCE_MAX_FILES} images`,
        {max: REPORT_EVIDENCE_MAX_FILES},
      ), 'Failed to upload evidence');
      return;
    }
    const message = err instanceof Error ? err.message : 'Evidence upload failed';
    const isType = /invalid file type/i.test(message);
    sendError(res, new LevelRequestError(400, isType ? 'evidence_type' : 'evidence', message), 'Failed to upload evidence');
  });
}

function sendError(res: Response, error: unknown, fallback: string) {
  if (error instanceof LevelRequestError) {
    return res.status(error.status).json({
      error: error.message,
      code: error.code,
      ...(error.details ? {details: error.details} : {}),
    });
  }
  logger.error(fallback, error);
  return res.status(500).json({error: fallback});
}

router.get(
  '/eligibility/:levelId([0-9]+)',
  Auth.verified(),
  ApiDoc({
    operationId: 'getLevelRequestEligibility',
    summary: 'Whether the current user can submit each request type for a level',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Eligibility by type'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const passIdRaw = Number(req.query.passId);
      const result = await levelRequestEligibility(user, Number(req.params.levelId), {
        passId: Number.isInteger(passIdRaw) && passIdRaw > 0 ? passIdRaw : undefined,
      });
      return res.json(result);
    } catch (error) {
      return sendError(res, error, 'Failed to check request eligibility');
    }
  },
);

router.get(
  '/mine',
  Auth.verified(),
  ApiDoc({
    operationId: 'listOwnLevelRequests',
    summary: 'List the current user level requests',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Paged requests'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const page = await listOwnLevelRequests(user, req.query as Record<string, unknown>);
      return res.json(page);
    } catch (error) {
      return sendError(res, error, 'Failed to list requests');
    }
  },
);

router.get(
  '/for-rating/:ratingId([0-9]+)',
  Auth.verified(),
  ApiDoc({
    operationId: 'getLevelRequestForRating',
    summary: 'Request linked to a rating, if one exists',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Linked request or null'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const {levelRequestForRating} = await import('@/server/services/requests/levelRequestService.js');
      const request = await levelRequestForRating(Number(req.params.ratingId));
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to load linked request');
    }
  },
);

router.get(
  '/:id([0-9]+)',
  Auth.verified(),
  ApiDoc({
    operationId: 'getLevelRequest',
    summary: 'Get one level request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await getLevelRequestForViewer(user, Number(req.params.id));
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to load request');
    }
  },
);

router.post(
  '/ban-appeal',
  Auth.verified(),
  reportEvidenceUpload,
  ApiDoc({
    operationId: 'createBanAppealRequest',
    summary: 'Submit a ban appeal',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {201: {description: 'Created appeal'}},
  }),
  async (req: Request, res: Response) => {
    const evidenceFiles = uploadedEvidenceFiles(req);
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const result = await createBanAppealRequest(
        user,
        parseLevelRequestBody(req),
        evidenceFiles,
      );
      return res.status(201).json(result);
    } catch (error) {
      return sendError(res, error, 'Failed to create ban appeal');
    } finally {
      await cleanupEvidenceTempfiles(evidenceFiles);
    }
  },
);

router.post(
  '/level/:levelId([0-9]+)',
  Auth.verified(),
  reportEvidenceUpload,
  ApiDoc({
    operationId: 'createLevelRequest',
    summary: 'Submit a level request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {201: {description: 'Created request'}},
  }),
  async (req: Request, res: Response) => {
    const evidenceFiles = uploadedEvidenceFiles(req);
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const result = await createLevelRequest(
        user,
        Number(req.params.levelId),
        parseLevelRequestBody(req),
        evidenceFiles,
      );
      return res.status(201).json(result);
    } catch (error) {
      return sendError(res, error, 'Failed to create request');
    } finally {
      await cleanupEvidenceTempfiles(evidenceFiles);
    }
  },
);

router.patch(
  '/:id([0-9]+)',
  Auth.verified(),
  reportEvidenceUpload,
  ApiDoc({
    operationId: 'updateOwnLevelRequest',
    summary: 'Edit a pending level request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Updated request'}},
  }),
  async (req: Request, res: Response) => {
    const evidenceFiles = uploadedEvidenceFiles(req);
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const result = await updateOwnLevelRequest(
        user,
        Number(req.params.id),
        parseLevelRequestBody(req),
        evidenceFiles,
      );
      return res.json(result);
    } catch (error) {
      return sendError(res, error, 'Failed to update request');
    } finally {
      await cleanupEvidenceTempfiles(evidenceFiles);
    }
  },
);

router.post(
  '/:id([0-9]+)/select-level',
  Auth.verified(),
  ApiDoc({
    operationId: 'selectLevelRequestChart',
    summary: 'Choose the chart inside a download-request zip',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Updated request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await selectLevelRequestChart(user, Number(req.params.id), req.body || {});
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to select chart');
    }
  },
);

router.post(
  '/:id([0-9]+)/withdraw',
  Auth.verified(),
  ApiDoc({
    operationId: 'withdrawLevelRequest',
    summary: 'Withdraw a pending level request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Withdrawn request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await withdrawLevelRequest(user, Number(req.params.id));
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to withdraw request');
    }
  },
);

router.get(
  '/open-counts',
  Auth.verified(),
  ApiDoc({
    operationId: 'countOpenLevelRequests',
    summary: 'Pending level request counts by type for the current reviewer',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Counts of pending requests'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const counts = await countOpenLevelRequests(user);
      return res.json({counts});
    } catch (error) {
      return sendError(res, error, 'Failed to count requests');
    }
  },
);

router.get(
  '/',
  Auth.verified(),
  ApiDoc({
    operationId: 'listLevelRequests',
    summary: 'List level requests for reviewers',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Paged requests'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const page = await listLevelRequests(user, req.query as Record<string, unknown>);
      return res.json(page);
    } catch (error) {
      return sendError(res, error, 'Failed to list requests');
    }
  },
);

router.post(
  '/bulk-actions',
  Auth.verified(),
  ApiDoc({
    operationId: 'applyLevelRequestBulkAction',
    summary: 'Accept or complete every matching curation request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Bulk action counts'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const result = await applyLevelRequestBulkAction(user, req.body || {});
      return res.json(result);
    } catch (error) {
      return sendError(res, error, 'Failed to apply bulk request action');
    }
  },
);

router.patch(
  '/:id([0-9]+)/staff',
  Auth.verified(),
  ApiDoc({
    operationId: 'updateLevelRequestStaff',
    summary: 'Update request notes',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Updated request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await updateLevelRequestStaff(user, Number(req.params.id), req.body || {});
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to update request');
    }
  },
);

router.post(
  '/:id([0-9]+)/actions',
  Auth.verified(),
  ApiDoc({
    operationId: 'applyLevelRequestAction',
    summary: 'Apply a pipeline action to a level request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Updated request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await applyLevelRequestAction(user, Number(req.params.id), req.body || {});
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to apply request action');
    }
  },
);

router.post(
  '/:id([0-9]+)/discord',
  Auth.verified(),
  ApiDoc({
    operationId: 'postLevelRequestDiscord',
    summary: 'Create or retry a Discord vote thread for a rerate request',
    tags: ['Database', 'Level requests'],
    security: ['bearerAuth'],
    responses: {200: {description: 'Posted request'}},
  }),
  async (req: Request, res: Response) => {
    try {
      const user = viewer(req);
      if (!user) return res.status(401).json({error: 'Authentication required'});
      const request = await postLevelRequestDiscord(user, Number(req.params.id));
      return res.json({request});
    } catch (error) {
      return sendError(res, error, 'Failed to post request to Discord');
    }
  },
);

export default router;
