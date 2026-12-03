import { Router, type Request, type Response } from 'express';
import { Auth } from '@/server/middleware/auth.js';
import Creator from '@/models/credits/Creator.js';
import {
  BadgeAwardRequestError,
  createAwardRequest,
  getOwnAwardRequest,
  listEvidencePasses,
  parseDifficultyPage,
  readOwnerBadges,
  readPlayerDifficultyLevels,
  saveOwnerEquips,
  updateOwnAwardRequest,
  withdrawOwnAwardRequest,
} from '@/server/services/badges/index.js';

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

function sendAwardError(res: Response, error: unknown) {
  if (error instanceof BadgeAwardRequestError) {
    res.status(error.status).json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
    return true;
  }
  return false;
}

function ownerIdParam(raw: string | undefined): number | null {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return id;
}

function requestIdParam(raw: string | undefined): number | null {
  return ownerIdParam(raw);
}

router.get('/players/:playerId', Auth.addUserToRequest(), async (req: Request, res: Response) => {
  const playerId = Number(req.params.playerId);
  if (!Number.isInteger(playerId) || playerId <= 0) {
    res.status(400).json({ error: 'Invalid player' });
    return;
  }
  const canEquip = Number(req.user?.playerId) === playerId;
  res.json(await readOwnerBadges('player', playerId, canEquip));
});

router.get('/players/:playerId/difficulties/:difficultyId/levels', async (req: Request, res: Response) => {
  const playerId = ownerIdParam(req.params.playerId);
  const difficultyId = ownerIdParam(req.params.difficultyId);
  const page = parseDifficultyPage(req.query);
  if (!playerId || !difficultyId || !page) {
    res.status(400).json({ error: 'Invalid player, difficulty, kind, offset, or limit' });
    return;
  }
  res.json(await readPlayerDifficultyLevels(playerId, difficultyId, page));
});

router.put('/players/:playerId/equip', Auth.user(), async (req: Request, res: Response) => {
  const playerId = Number(req.params.playerId);
  if (Number(req.user?.playerId) !== playerId) {
    res.status(403).json({ error: 'You can only equip your own badges' });
    return;
  }
  const badgeIds = Array.isArray(req.body?.badgeIds) ? req.body.badgeIds.map(Number) : [];
  try {
    await saveOwnerEquips('player', playerId, badgeIds);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Could not equip badges' });
    return;
  }
  res.json(await readOwnerBadges('player', playerId, true));
});

router.get('/creators/:creatorId', Auth.addUserToRequest(), async (req: Request, res: Response) => {
  const creatorId = Number(req.params.creatorId);
  if (!Number.isInteger(creatorId) || creatorId <= 0) {
    res.status(400).json({ error: 'Invalid creator' });
    return;
  }
  const creator = req.user?.id
    ? await Creator.findOne({ where: { id: creatorId, userId: req.user.id }, attributes: ['id'] })
    : null;
  res.json(await readOwnerBadges('creator', creatorId, Boolean(creator)));
});

router.put('/creators/:creatorId/equip', Auth.user(), async (req: Request, res: Response) => {
  const creatorId = Number(req.params.creatorId);
  const creator = await Creator.findOne({
    where: { id: creatorId, userId: req.user?.id ?? '' },
    attributes: ['id'],
  });
  if (!creator) {
    res.status(403).json({ error: 'You can only equip your own badges' });
    return;
  }
  const badgeIds = Array.isArray(req.body?.badgeIds) ? req.body.badgeIds.map(Number) : [];
  try {
    await saveOwnerEquips('creator', creatorId, badgeIds);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Could not equip badges' });
    return;
  }
  res.json(await readOwnerBadges('creator', creatorId, true));
});

router.get('/players/:playerId/passes', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const playerId = ownerIdParam(req.params.playerId);
  if (!user || playerId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid player' : 'Authentication required' });
    return;
  }
  try {
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    res.json({ passes: await listEvidencePasses(user, 'player', playerId, query) });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.get('/creators/:creatorId/passes', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const creatorId = ownerIdParam(req.params.creatorId);
  if (!user || creatorId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid creator' : 'Authentication required' });
    return;
  }
  try {
    const query = typeof req.query.query === 'string' ? req.query.query : '';
    res.json({ passes: await listEvidencePasses(user, 'creator', creatorId, query) });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.post('/players/:playerId/requests', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const playerId = ownerIdParam(req.params.playerId);
  if (!user || playerId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid player' : 'Authentication required' });
    return;
  }
  try {
    const request = await createAwardRequest(user, 'player', playerId, req.body ?? {});
    res.status(201).json({ request });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.post('/creators/:creatorId/requests', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const creatorId = ownerIdParam(req.params.creatorId);
  if (!user || creatorId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid creator' : 'Authentication required' });
    return;
  }
  try {
    const request = await createAwardRequest(user, 'creator', creatorId, req.body ?? {});
    res.status(201).json({ request });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.get('/requests/:id', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const requestId = requestIdParam(req.params.id);
  if (!user || requestId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid request' : 'Authentication required' });
    return;
  }
  try {
    res.json({ request: await getOwnAwardRequest(user, requestId) });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.put('/requests/:id', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const requestId = requestIdParam(req.params.id);
  if (!user || requestId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid request' : 'Authentication required' });
    return;
  }
  try {
    res.json({ request: await updateOwnAwardRequest(user, requestId, req.body ?? {}) });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

router.post('/requests/:id/withdraw', Auth.verified(), async (req: Request, res: Response) => {
  const user = viewer(req);
  const requestId = requestIdParam(req.params.id);
  if (!user || requestId == null) {
    res.status(user ? 400 : 401).json({ error: user ? 'Invalid request' : 'Authentication required' });
    return;
  }
  try {
    res.json({ request: await withdrawOwnAwardRequest(user, requestId) });
  } catch (error) {
    if (!sendAwardError(res, error)) throw error;
  }
});

export default router;
