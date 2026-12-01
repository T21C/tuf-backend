import {Op} from 'sequelize';
import Player from '@/models/players/Player.js';
import Pass from '@/models/passes/Pass.js';
import {Auth} from '@/server/middleware/auth.js';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import { standardErrorResponses, standardErrorResponses404500, standardErrorResponses500, idParamSpec, errorResponseSchema } from '@/server/schemas/v2/database/index.js';
import sequelize from '@/config/db.js';
import User from '@/models/auth/User.js';
import OAuthProvider from '@/models/auth/OAuthProvider.js';
import {PlayerStatsService} from '@/server/services/core/PlayerStatsService.js';
import ElasticsearchService from '@/server/services/elasticsearch/ElasticsearchService.js';
import { esDocToLegacyPlayerStats } from '@/server/services/elasticsearch/adapters/legacyPlayerStatsShape.js';
import { getPlayerRanks } from '@/server/services/elasticsearch/search/players/playerSearch.js';
import PlayerStats from '@/models/players/PlayerStats.js';
import {Router, Request, Response} from 'express';
import PlayerModifier from '@/models/players/PlayerModifier.js';
import { ModifierService } from '@/server/services/accounts/ModifierService.js';
import { logger } from '@/server/services/core/LoggerService.js';
import Creator from '@/models/credits/Creator.js';
import { PassSubmission } from '@/models/submissions/PassSubmission.js';
import LevelSubmission from '@/models/submissions/LevelSubmission.js';
import Difficulty from '@/models/levels/Difficulty.js';
import LevelCredit, {CreditRole} from '@/models/levels/LevelCredit.js';
import Level from '@/models/levels/Level.js';
import Curation from '@/models/curations/Curation.js';
import CurationType from '@/models/curations/CurationType.js';
import { AuditLog } from '@/models/index.js';
import UsernameChange from '@/models/auth/UsernameChange.js';
import LevelRerateHistory from '@/models/levels/LevelRerateHistory.js';
import LevelCurationHistory from '@/models/levels/LevelCurationHistory.js';
import RatingDetail from '@/models/levels/RatingDetail.js';
import { safeTransactionRollback } from '@/misc/utils/Utility.js';
import { permissionFlags } from '@/config/constants.js';
import { remapFollowTargets } from '@/server/services/notifications/FollowService.js';
import { hasFlag, setUserPermissionAndSave } from '@/misc/utils/auth/permissionUtils.js';
import { serializePlayer } from '@/misc/utils/server/jsonHelpers.js';
import { CacheInvalidation } from '@/server/middleware/cache.js';
import { loadUserTufStellarBilling } from '@/server/services/billing/userTufStellarBillingSupport.js';
import {
  BAN_EXPIRY_UNITS,
  PlayerBanError,
  resolveBannedUntil,
  setPlayerBanStatus,
  setRerateRequestBanStatus,
} from '@/server/services/accounts/PlayerBanService.js';
import {rejectRecentOpenRerates} from '@/server/services/requests/levelRequestService.js';
import {appendPlayerAliasFromRename, migratePlayerAliasesOnMerge} from '@/server/services/aliases/nameChangeAliases.js';
import PlayerAlias from '@/models/players/PlayerAlias.js';
import {
  replacePlayerAliasesForPlayer,
  validatePlayerAliasListForAdmin,
} from '@/server/services/players/playerAliases.js';

const router: Router = Router();
const playerStatsService = PlayerStatsService.getInstance();
const elasticsearchService = ElasticsearchService.getInstance();
const modifierService = ModifierService.getInstance();


const selfRollCooldowns = new Map<string, number>();
const otherRollCooldowns = new Map<string, number>();
const SELF_ROLL_COOLDOWN_MS = 60 * 1000; // 1 minute
const OTHER_ROLL_COOLDOWN_MS = 600 * 1000; // 10 minutes

const getCooldownKey = (playerId: number, targetPlayerId: number): string => {
  return `${playerId}:${targetPlayerId}`;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const isOnCooldown = (playerId: number, targetPlayerId: number): boolean => {
  const key = getCooldownKey(playerId, targetPlayerId);
  const isSelfRoll = playerId === targetPlayerId;
  const cooldownMap = isSelfRoll ? selfRollCooldowns : otherRollCooldowns;
  const cooldownTime = isSelfRoll ? SELF_ROLL_COOLDOWN_MS : OTHER_ROLL_COOLDOWN_MS;

  const timestamp = cooldownMap.get(key);
  if (!timestamp) return false;

  const now = Date.now();
  if (now - timestamp >= cooldownTime) {
    cooldownMap.delete(key);
    return false;
  }

  return true;
};

const addCooldown = (playerId: number, targetPlayerId: number): void => {
  const key = getCooldownKey(playerId, targetPlayerId);
  const isSelfRoll = playerId === targetPlayerId;
  const cooldownMap = isSelfRoll ? selfRollCooldowns : otherRollCooldowns;

  cooldownMap.set(key, Date.now());
};

const getRemainingCooldown = (playerId: number, targetPlayerId: number): number => {
  const key = getCooldownKey(playerId, targetPlayerId);
  const isSelfRoll = playerId === targetPlayerId;
  const cooldownMap = isSelfRoll ? selfRollCooldowns : otherRollCooldowns;
  const cooldownTime = isSelfRoll ? SELF_ROLL_COOLDOWN_MS : OTHER_ROLL_COOLDOWN_MS;

  const timestamp = cooldownMap.get(key);
  if (!timestamp) return 0;

  const now = Date.now();
  const remaining = cooldownTime - (now - timestamp);

  if (remaining <= 0) {
    cooldownMap.delete(key);
    return 0;
  }

  return Math.ceil(remaining / 1000); // Convert to seconds
};

router.get(
  '/',
  ApiDoc({
    operationId: 'getPlayers',
    summary: 'List players',
    description: 'Get leaderboard-style player list (Elasticsearch-backed). Prefer `/v3/players/leaderboard` for new integrations.',
    tags: ['Database', 'Players'],
    responses: { 200: { description: 'Players list' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const { total, hits } = await elasticsearchService.searchPlayers({
      sortBy: 'rankedScore',
      order: 'desc',
      showBanned: 'show',
      requireHasPasses: true,
      limit: 30,
      offset: 0,
    });
    const players = hits.map((doc) => esDocToLegacyPlayerStats(doc));
    return res.json({ total, players });
  } catch (error) {
    logger.error('Error fetching players:', error);
    return res.status(500).json({
      error: 'Failed to fetch players',
      details: error instanceof Error ? error.message : String(error),
    });
  }
  }
);

router.get(
  '/:id([0-9]{1,20})',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getPlayer',
    summary: 'Get player',
    description: 'Get player by ID with stats and profile. Auth adds extra fields.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Player detail' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const {id} = req.params;
    const user = req.user;

    // First check if player exists at all
    const playerExists = await Player.findByPk(id, {
      include: [
        {
          model: User,
          as: 'user',
          attributes: [
            'id',
            'username',
            'nickname',
            'avatarUrl',
            'isSuperAdmin',
            'isRater',
            'permissionFlags',
          ],
        },
        {
          model: PlayerAlias,
          as: 'playerAliases',
          attributes: ['id', 'name'],
          required: false,
        },
      ],
    });

    if (!playerExists) {
      return res.status(404).json({error: 'Player not found'});
    }

    // Check if user is viewing their own profile
    const isOwnProfile = user && user.playerId && user.playerId === parseInt(id);

    // Stats come from Elasticsearch (with on-demand ranks); passes/topScores stay in MySQL
    const [enrichedPlayer, esDoc] = await Promise.all([
      playerStatsService.getEnrichedPlayer(parseInt(id), isOwnProfile ? user : undefined),
      elasticsearchService.getPlayerDocumentById(parseInt(id)),
    ]);
    const ranks = esDoc ? await getPlayerRanks(esDoc) : undefined;
    const playerStats = esDoc ? esDocToLegacyPlayerStats(esDoc, ranks) : undefined;

    /*
    // Filter out sensitive information from hidden levels and ensure no circular references
    if (enrichedPlayer?.passes) {
      enrichedPlayer.passes = enrichedPlayer.passes.map((pass: any) => {
        // Handle both Sequelize model instances and plain objects
        const plainPass = pass.get ? pass.get({plain: true}) : pass;
        if (plainPass.level && plainPass.level.isHidden) {
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { level, ...passWithoutLevel } = plainPass;
          return {
            level: {
              isHidden: true
            },
            ...passWithoutLevel
          };
        }
        return plainPass;
      });
    }
    */

    // Convert enriched player to plain object and remove any circular references
    const plainEnrichedPlayer = enrichedPlayer ? {
      ...enrichedPlayer,
      passes: enrichedPlayer.passes,
      topScores: enrichedPlayer.topScores?.map((score: any) =>
        score.get ? score.get({plain: true}) : score
      ),
      potentialTopScores: enrichedPlayer.potentialTopScores?.map((score: any) =>
        score.get ? score.get({plain: true}) : score
      )
    } : null;

    const playerAliases =
      (playerExists as any).playerAliases?.map((a: {id: number; name: string}) => ({
        id: a.id,
        name: a.name,
      })) ?? [];

    return res.json({
      ...plainEnrichedPlayer,
      playerAliases,
      stats: playerStats,
      topScores: plainEnrichedPlayer?.topScores,
      potentialTopScores: plainEnrichedPlayer?.potentialTopScores,
    });
  } catch (error) {
    logger.error('Error fetching player:', error);
    return res.status(500).json({
      error: 'Failed to fetch player',
      details: error instanceof Error ? error.message : String(error),
    });
  }
  }
);

const PLAYER_SEARCH_DEFAULT_LIMIT = 30;
const PLAYER_SEARCH_MAX_LIMIT = 100;

router.get(
  '/search/:name',
  ApiDoc({
    operationId: 'getPlayersSearch',
    summary: 'Search players',
    description:
      'Search players by name (player name or username). Exact name/username matches are returned first, then prefix matches, then substring matches. Query: limit (default 30, max 100), offset (default 0).',
    tags: ['Database', 'Players'],
    params: { name: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Paginated player stats' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const name = req.params.name;
    const nameTrim = name.trim();
    if (!nameTrim) {
      return res.json({
        results: [],
        total: 0,
        limit: PLAYER_SEARCH_DEFAULT_LIMIT,
        offset: 0,
      });
    }

    const rawLimit = parseInt(String(req.query.limit ?? ''), 10);
    const rawOffset = parseInt(String(req.query.offset ?? ''), 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(PLAYER_SEARCH_MAX_LIMIT, Math.max(1, rawLimit))
      : PLAYER_SEARCH_DEFAULT_LIMIT;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;

    const { total, hits } = await elasticsearchService.searchPlayers({
      rawQuery: nameTrim,
      showBanned: 'hide',
      limit,
      offset,
    });

    const results = hits.map((doc) => esDocToLegacyPlayerStats(doc));

    return res.json({
      results,
      total,
      limit,
      offset,
    });
  } catch (error) {
    logger.error('Error searching players:', error);
    return res.status(500).json({
      error: 'Failed to search players',
      details: error instanceof Error ? error.message : String(error),
    });
  }
  }
);
/*
DISCORD SHOULD ONLY BE MANAGED BY USERS
router.put('/:userId/discord', Auth.superAdmin(), async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const {userId} = req.params;
      const {id: discordId, username, avatar} = req.body;

      // Find player and any existing user with this Discord ID
      const [player, existingUserWithDiscord] = await Promise.all([
        Player.findByPk(userId, {
          include: [
            {
              model: User,
              as: 'user',
              include: [
                {
                  model: OAuthProvider,
                  as: 'providers',
                  where: {provider: 'discord'},
                  required: false,
                },
              ],
            },
          ],
          transaction,
        }),
        User.findOne({
          include: [
            {
              model: OAuthProvider,
              as: 'providers',
              where: {
                provider: 'discord',
                providerId: discordId,
              },
            },
          ],
          transaction,
        }),
      ]);

      if (!player) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Player not found'});
      }

      // If another user already has this Discord ID, prevent the update
      if (
        existingUserWithDiscord &&
        (!player.user || existingUserWithDiscord.id !== player.user.id)
      ) {
        await safeTransactionRollback(transaction);
        return res.status(409).json({
          error: 'Discord account already linked',
          details: 'This Discord account is already linked to another user',
        });
      }

      const profile = {
        id: discordId,
        username,
        avatar,
      };

      // Only update avatar if it's "none" or null
      const avatarUrl = profile.avatar === 'none' ? null : profile.avatar;

      // Update player's Discord info
      await player.update(
        {
          discordId: profile.id,
          discordUsername: profile.username,
          pfp: avatarUrl || player.pfp, // Only update pfp if new avatar is available
        },
        {transaction},
      );

      // Handle OAuth provider update/creation if player has a user
      if (player.user) {
        // Update user's avatarUrl only if new avatar is available
        if (avatarUrl) {
          await player.user.update(
            {
              avatarUrl,
              avatarIsGif: false,
            },
            {transaction},
          );
        }

        const discordProvider = player.user.providers?.[0];
        const providerData = {
          provider: 'discord' as const,
          providerId: profile.id,
        };

        // Remove any duplicate for this provider/providerId/userId
        await OAuthProvider.destroy({
          where: {
            provider: providerData.provider,
            providerId: providerData.providerId,
            userId: player.user.id,
          },
          transaction,
        });

        if (discordProvider) {
          // Update existing provider
          await discordProvider.update(providerData, {transaction});
        } else {
          // Create new provider
          await OAuthProvider.create(
            {
              ...providerData,
              userId: player.user.id,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {transaction},
          );
        }
      }

      await transaction.commit();

      return res.json({message: 'Discord info updated successfully'});
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating player discord info:', error);
      return res.status(500).json({
        error: 'Failed to update player discord info',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);

router.delete('/:id([0-9]+)/discord', Auth.superAdmin(), async (req: Request, res: Response) => {
    try {
      const {id} = req.params;

      const player = await Player.findByPk(id);
      if (!player) {
        return res.status(404).json({error: 'Player not found'});
      }

      await player.update({
        discordId: null,
        discordUsername: null,
        discordAvatar: null,
        discordAvatarId: null,
      });

      return res.json({message: 'Discord info removed successfully'});
    } catch (error) {
      logger.error('Error removing player discord info:', error);
      return res.status(500).json({
        error: 'Failed to remove player discord info',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
*/

router.post(
  '/create',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postPlayerCreate',
    summary: 'Create player',
    description: 'Create a new player. Body: name. Super admin or submission manager.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    requestBody: { description: 'name', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, required: true },
    responses: { 201: { description: 'Player created' }, 409: { schema: errorResponseSchema }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const {name} = req.body;

      // Check if player already exists
      const existingPlayer = await Player.findOne({
        where: {
          name: name,
        },
      });

      if (existingPlayer) {
        return res.status(409).json({
          error: 'Player already exists',
          details: 'A player with this name already exists',
        });
      }

      // Create new player with required fields
      const player = await Player.create({
        name,
        country: 'XX', // Default country code
        isBanned: false, // Keep for backward compatibility
        isSubmissionsPaused: false, // Keep for backward compatibility
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const enrichedPlayer = await playerStatsService.getEnrichedPlayer(player.id);
      return res.status(201).json(enrichedPlayer);
    } catch (error) {
      logger.error('Error creating player:', error);
      return res.status(500).json({
        error: 'Failed to create player',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);

/*
DISCORD SHOULD ONLY BE MANAGED BY USERS
router.get('/:id([0-9]+)/discord/:discordId', Auth.superAdmin(), async (req: Request, res: Response) => {
    try {
      const {discordId} = req.params;

      // Use the utility function instead of direct API call
      const discordUser = await fetchDiscordUserInfo(discordId);

      return res.json({
        message: 'Discord info fetched successfully',
        discordUser: {
          id: discordId,
          username: discordUser.username,
          avatar: discordUser.avatar,
          avatarUrl: discordUser.avatar ?
            `https://cdn.discordapp.com/avatars/${discordId}/${discordUser.avatar}.png` :
            null
        },
      });
    } catch (error: any) {
      // Don't expose internal errors that might contain sensitive info
      logger.error('Error fetching Discord user:', error);
      return res.status(error?.status || 500).json({
        error: 'Failed to fetch Discord user',
        details: error?.status === 404 ? 'Discord user not found' : 'Error fetching Discord user information'
      });
    }
  },
);
*/

/*
DISCORD SHOULD ONLY BE MANAGED BY USERS
router.put('/:id([0-9]+)/discord/:discordId', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const {id, discordId} = req.params;
      const {username, avatar} = req.body;

      const player = await Player.findByPk(id, {
        include: [
          {
            model: User,
            as: 'user',
            include: [
              {
                model: OAuthProvider,
                as: 'providers',
                where: {provider: 'discord'},
                required: false,
              },
            ],
          },
        ],
        transaction,
      });

      if (!player) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Player not found'});
      }

      const avatarUrl = `https://cdn.discordapp.com/avatars/${discordId}/${avatar}.png`;
      const profile = {
        id: discordId,
        username,
        avatar,
        avatarUrl,
      };

      await player.update(
        {
          discordId,
          discordUsername: username,
          discordAvatarId: avatar,
          discordAvatar: avatarUrl,
          pfp: avatarUrl, // Update player's pfp
        },
        {transaction},
      );

      // Handle OAuth provider update/creation if player has a user
      if (player.user) {
        // Update user's avatarUrl
        await player.user.update(
          {
            avatarUrl,
          },
          {transaction},
        );

        const discordProvider = player.user.providers?.[0];
        const providerData = {
          provider: 'discord' as const,
          providerId: discordId,
        };

        // Remove any duplicate for this provider/providerId/userId
        await OAuthProvider.destroy({
          where: {
            provider: providerData.provider,
            providerId: providerData.providerId,
            userId: player.user.id,
          },
          transaction,
        });

        if (discordProvider) {
          // Update existing provider
          await discordProvider.update(providerData, {transaction});
        } else {
          // Create new provider
          await OAuthProvider.create(
            {
              ...providerData,
              userId: player.user.id,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {transaction},
          );
        }
      }

      await transaction.commit();

      return res.json({
        message: 'Discord info updated successfully',
        discordInfo: profile,
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating Discord info:', error);
      return res.status(500).json({
        error: 'Failed to update Discord info',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
*/

router.put(
  '/:id([0-9]{1,20})/name',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putPlayerName',
    summary: 'Update player name',
    description: 'Update player display name. Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'name', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, required: true },
    responses: { 200: { description: 'Name updated' }, 400: { schema: errorResponseSchema }, 404: { schema: errorResponseSchema }, 409: { schema: errorResponseSchema }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
    try {
      const {id} = req.params;
      const {name} = req.body;
      if (!name || name.trim().length === 0) {
        return res.status(400).json({
          error: 'Invalid name',
          details: 'Name cannot be empty',
        });
      }

      // Check if name is already taken
      const existingPlayer = await Player.findOne({
        where: {
          name: name,
          id: {[Op.ne]: id}, // Exclude current player
        },
      });

      if (existingPlayer) {
        return res.status(409).json({
          error: 'Name already taken',
          details: 'Another player is already using this name',
        });
      }

      const player = await Player.findByPk(id, {
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id']
          }
        ]
      });
      if (!player) {
        return res.status(404).json({error: 'Player not found'});
      }

      const previousName = player.name;
      const nextName = name.trim();
      if (previousName !== nextName) {
        await appendPlayerAliasFromRename(player.id, previousName, nextName);
      }
      await player.update({name: nextName});

      // Invalidate user-specific cache if player has a user
      if (player.user) {
        await CacheInvalidation.invalidateUser(player.user.id);
      }

      return res.json({
        message: 'Player name updated successfully',
        name: nextName,
      });
    } catch (error) {
      logger.error('Error updating player name:', error);
      return res.status(500).json({
        error: 'Failed to update player name',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  }
);

router.put(
  '/:id([0-9]{1,20})/aliases',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putPlayerAliases',
    summary: 'Replace player aliases',
    description: 'Full replacement of searchable player aliases (max 100). Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: {
      description: 'aliases',
      schema: {
        type: 'object',
        properties: {aliases: {type: 'array', items: {type: 'string'}}},
        required: ['aliases'],
      },
      required: true,
    },
    responses: {200: {description: 'Aliases updated'}, ...standardErrorResponses},
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      const id = parseInt(req.params.id, 10);
      if (!Number.isFinite(id)) {
        return res.status(400).json({error: 'Invalid player id'});
      }

      const player = await Player.findByPk(id, {attributes: ['id', 'name']});
      if (!player) {
        return res.status(404).json({error: 'Player not found'});
      }

      const seq = Player.sequelize!;
      const validated = await validatePlayerAliasListForAdmin(
        seq,
        id,
        player.name,
        req.body?.aliases,
      );
      if (!validated.ok) {
        return res.status(400).json({error: validated.error});
      }

      transaction = await sequelize.transaction();
      await replacePlayerAliasesForPlayer(id, validated.names, transaction);
      await transaction.commit();

      const aliasRows = await PlayerAlias.findAll({
        where: {playerId: id},
        attributes: ['id', 'name'],
        order: [['id', 'ASC']],
      });

      const linkedUser = await User.findOne({
        where: {playerId: id},
        attributes: ['id'],
      });
      if (linkedUser) {
        await CacheInvalidation.invalidateUser(linkedUser.id);
      }

      return res.json({
        playerAliases: aliasRows.map((a) => ({id: a.id, name: a.name})),
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating player aliases:', error);
      return res.status(500).json({
        error: 'Failed to update player aliases',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  },
);

router.put(
  '/:id([0-9]{1,20})/country',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putPlayerCountry',
    summary: 'Update player country',
    description: 'Update player country code (2 chars). Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'country', schema: { type: 'object', properties: { country: { type: 'string' } }, required: ['country'] }, required: true },
    responses: { 200: { description: 'Country updated' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    try {
      const {id} = req.params;
      const {country} = req.body;

      if (!country || country.trim().length !== 2) {
        return res.status(400).json({
          error: 'Invalid country code',
          details: 'Country code must be exactly 2 characters',
        });
      }

      const player = await Player.findByPk(id);
      if (!player) {
        return res.status(404).json({error: 'Player not found'});
      }

      await player.update({country: country.toUpperCase()});

      return res.json({
        message: 'Player country updated successfully',
        country: country.toUpperCase(),
      });
    } catch (error) {
      logger.error('Error updating player country:', error);
      return res.status(500).json({
        error: 'Failed to update player country',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  }
);

router.patch(
  '/:id([0-9]{1,20})/ban',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'patchPlayerBan',
    summary: 'Ban/unban player',
    description:
      'Set player ban status. A timed ban requires duration (1-999) and unit (hours|days|weeks|months). unit "forever" bans with no expiry and ignores duration. Unban only needs isBanned: false. Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: {
      description: 'isBanned; duration and unit required when banning, except unit forever',
      schema: {
        type: 'object',
        properties: {
          isBanned: { type: 'boolean' },
          duration: { type: 'integer', minimum: 1, maximum: 999 },
          unit: { type: 'string', enum: [...BAN_EXPIRY_UNITS] },
        },
        required: ['isBanned'],
      },
      required: true,
    },
    responses: { 200: { description: 'Ban updated' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    try {
      const {id} = req.params;
      const {isBanned} = req.body;
      if (typeof isBanned !== 'boolean') {
        return res.status(400).json({error: 'isBanned must be a boolean'});
      }

      const playerId = Number(id);
      let player;
      if (isBanned) {
        player = await setPlayerBanStatus(playerId, {
          isBanned: true,
          bannedUntil: resolveBannedUntil({duration: req.body.duration, unit: req.body.unit}),
        }, undefined, {actorId: req.user?.id ?? null});
      } else {
        player = await setPlayerBanStatus(playerId, {isBanned: false}, undefined, {
          actorId: req.user?.id ?? null,
        });
      }

      return res.json({
        message: `Player ${isBanned ? 'banned' : 'unbanned'} successfully`,
        player: {
          ...serializePlayer(player),
          isBanned: hasFlag(player.user, permissionFlags.BANNED) || player.isBanned,
        },
      });
    } catch (error) {
      if (error instanceof PlayerBanError) {
        return res.status(error.status).json({error: error.message});
      }
      logger.error('Error updating player ban status:', error);
      return res
        .status(500)
        .json({error: 'Failed to update player ban status'});
    }
  }
);

router.patch(
  '/:id([0-9]{1,20})/rerate-request-ban',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'patchPlayerRerateRequestBan',
    summary: 'Restrict or restore rerate requests',
    description:
      'Rerate-request ban. A timed ban requires duration (1-999) and unit (hours|days|weeks|months). unit "forever" bans with no expiry and ignores duration. Optional rejectRecent closes open rerates from the last N hours or days.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: {id: idParamSpec},
    responses: {200: {description: 'Rerate request ban updated'}, ...standardErrorResponses},
  }),
  async (req: Request, res: Response) => {
    try {
      const {isBanned} = req.body;
      if (typeof isBanned !== 'boolean') {
        return res.status(400).json({error: 'isBanned must be a boolean'});
      }
      const playerId = Number(req.params.id);
      let player;
      if (isBanned) {
        player = await setRerateRequestBanStatus(playerId, {
          banned: true,
          bannedUntil: resolveBannedUntil({duration: req.body.duration, unit: req.body.unit}),
        });
        if (req.body.rejectRecent === true) {
          const recentUnit = req.body.rejectRecentUnit;
          const recentDuration = Number(req.body.rejectRecentDuration);
          if (recentUnit !== 'hours' && recentUnit !== 'days') {
            return res.status(400).json({error: 'rejectRecentUnit must be hours or days'});
          }
          if (!Number.isInteger(recentDuration) || recentDuration < 1 || recentDuration > 999) {
            return res.status(400).json({error: 'rejectRecentDuration must be an integer from 1 to 999'});
          }
          if (!player.user?.id) {
            return res.status(400).json({error: 'Player has no user account'});
          }
          const ms = recentUnit === 'hours' ? recentDuration * 60 * 60 * 1000 : recentDuration * 24 * 60 * 60 * 1000;
          await rejectRecentOpenRerates(player.user.id, new Date(Date.now() - ms), req.user?.id ?? null);
        }
      } else {
        player = await setRerateRequestBanStatus(playerId, {banned: false});
      }
      return res.json({
        message: `Rerate requests ${isBanned ? 'restricted' : 'restored'}`,
        player: {
          ...serializePlayer(player),
          rerateRequestBannedUntil: player.rerateRequestBannedUntil,
          isRerateRequestBanned: hasFlag(player.user, permissionFlags.RERATE_REQUEST_BANNED),
        },
      });
    } catch (error) {
      if (error instanceof PlayerBanError) {
        return res.status(error.status).json({error: error.message});
      }
      logger.error('Error updating rerate request ban:', error);
      return res.status(500).json({error: 'Failed to update rerate request ban'});
    }
  },
);

router.patch(
  '/:id([0-9]{1,20})/pause-submissions',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'patchPlayerPauseSubmissions',
    summary: 'Pause/resume submissions',
    description: 'Set player submissions paused. Body: isSubmissionsPaused. Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'isSubmissionsPaused', schema: { type: 'object', properties: { isSubmissionsPaused: { type: 'boolean' } }, required: ['isSubmissionsPaused'] }, required: true },
    responses: { 200: { description: 'Updated' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const {id} = req.params;
      const {isSubmissionsPaused} = req.body;

      const player = await Player.findByPk(id, {
        transaction,
        include: [{
          model: User,
          as: 'user',
          attributes: ['id', 'permissionFlags', 'permissionVersion'],
        }],
      });
      if (!player) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Player not found'});
      }

      await player.update({isSubmissionsPaused}, {transaction});

      // Update user permission flags if player has a user
      if (player.user) {
        await setUserPermissionAndSave(player.user, permissionFlags.SUBMISSIONS_PAUSED, isSubmissionsPaused, transaction);
      }

      await transaction.commit();

      // Invalidate user-specific cache if player has a user
      if (player.user) {
        await CacheInvalidation.invalidateUser(player.user.id);
      }

      return res.json({
        message: `Player submissions ${isSubmissionsPaused ? 'paused' : 'resumed'} successfully`,
        player: {
          ...serializePlayer(player),
          isSubmissionsPaused:
            hasFlag(player.user, permissionFlags.SUBMISSIONS_PAUSED) || player.isSubmissionsPaused,
        },
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating player submission pause status:', error);
      return res
        .status(500)
        .json({error: 'Failed to update player submission pause status'});
    }
  }
);

router.post(
  '/:id([0-9]{1,20})/merge',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'postPlayerMerge',
    summary: 'Merge players',
    description: 'Merge source player into target. Body: targetPlayerId. Super admin.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    requestBody: { description: 'targetPlayerId', schema: { type: 'object', properties: { targetPlayerId: { type: 'integer' } }, required: ['targetPlayerId'] }, required: true },
    responses: { 200: { description: 'Merge success' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      const {id} = req.params;
      const {targetPlayerId} = req.body;
      const sourceId = parseInt(String(id), 10);
      const parsedTargetId = Number(targetPlayerId);

      if (!Number.isInteger(parsedTargetId) || parsedTargetId <= 0) {
        return res.status(400).json({error: 'Invalid targetPlayerId'});
      }
      if (sourceId === parsedTargetId) {
        return res.status(400).json({error: 'Cannot merge a player into itself'});
      }

      transaction = await sequelize.transaction();

      // Find both players with their associated users and OAuth providers
      const sourcePlayer = await Player.findByPk(id, {
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id'],
            include: [
              {
                model: OAuthProvider,
                as: 'providers',
                attributes: ['id', 'userId', 'provider', 'providerId'],
              },
            ],
          },
        ],
        transaction,
      });

      const targetPlayer = await Player.findByPk(parsedTargetId, {
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id'],
            include: [
              {
                model: OAuthProvider,
                as: 'providers',
                attributes: ['id', 'userId', 'provider', 'providerId'],
              },
            ],
          },
        ],
        transaction,
      });

      if (!sourcePlayer || !targetPlayer) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'One or both players not found'});
      }

      // Update all passes to point to the target player
      await Pass.update(
        {playerId: targetPlayer.id},
        {
          where: {playerId: sourcePlayer.id},
          transaction,
        },
      );

      // Update all pass submissions that reference the source player via passerId
      await PassSubmission.update(
        {passerId: targetPlayer.id},
        {
          where: {passerId: sourcePlayer.id},
          transaction,
        },
      );

      // Update all pass submissions that reference the source player via assignedPlayerId
      await PassSubmission.update(
        {assignedPlayerId: targetPlayer.id},
        {
          where: {assignedPlayerId: sourcePlayer.id},
          transaction,
        },
      );

      // Update all player modifiers that reference the source player
      await PlayerModifier.update(
        {playerId: targetPlayer.id},
        {
          where: {playerId: sourcePlayer.id},
          transaction,
        },
      );

      // If source player has a user, update OAuth providers and reassign user to target player
      if (sourcePlayer.user) {
        const sourceUserId = sourcePlayer.user.id;
        const targetUserId = targetPlayer.user?.id;
        // If target has a user, move OAuth providers and delete source user
        if (targetUserId) {
          // 1. OAuthProvider
          const sourceProviders = await OAuthProvider.findAll({
            where: { userId: sourceUserId },
            transaction,
          });
          for (const provider of sourceProviders) {
            await OAuthProvider.destroy({
              where: {
                userId: targetUserId,
                provider: provider.provider,
                providerId: provider.providerId,
              },
              transaction,
            });
            await provider.update({ userId: targetUserId }, { transaction });
          }
          // 2. RatingDetail (unique on ratingId+userId: only migrate source rows where target has no row for that rating)
          const [sourceDetails, targetDetails] = await Promise.all([
            RatingDetail.findAll({
              where: {userId: sourceUserId},
              attributes: ['id', 'ratingId'],
              transaction,
            }),
            RatingDetail.findAll({
              where: {userId: targetUserId},
              attributes: ['ratingId'],
              transaction,
            }),
          ]);
          const targetRatingIds = new Set(targetDetails.map((d) => d.ratingId));
          const idsToDelete: number[] = [];
          const idsToUpdate: number[] = [];
          for (const d of sourceDetails) {
            if (targetRatingIds.has(d.ratingId)) idsToDelete.push(d.id);
            else idsToUpdate.push(d.id);
          }
          if (idsToDelete.length > 0) {
            await RatingDetail.destroy({
              where: {id: idsToDelete},
              transaction,
            });
          }
          if (idsToUpdate.length > 0) {
            await RatingDetail.update(
              {userId: targetUserId},
              {where: {id: idsToUpdate}, transaction}
            );
          }
          // 3. LevelRerateHistory
          await LevelRerateHistory.update(
            {reratedBy: targetUserId},
            {where: {reratedBy: sourceUserId}, transaction}
          );
          await LevelCurationHistory.update(
            {changedBy: targetUserId},
            {where: {changedBy: sourceUserId}, transaction}
          );
          // 4. UsernameChange
          await UsernameChange.update(
            {userId: targetUserId},
            {where: {userId: sourceUserId}, transaction}
          );
          // 5. AuditLog
          await AuditLog.update(
            {userId: targetUserId},
            {where: {userId: sourceUserId}, transaction}
          );
          // 6. Creator (only if target user is not already linked)
          const sourceCreator = await Creator.findOne({where: {userId: sourceUserId}, transaction});
          const targetCreator = await Creator.findOne({where: {userId: targetUserId}, transaction});
          if (sourceCreator && !targetCreator) {
            await sourceCreator.update({userId: targetUserId}, {transaction});
          }
          // 7. LevelSubmission
          await LevelSubmission.update(
            {userId: targetUserId},
            {where: {userId: sourceUserId}, transaction}
          );
          // 8. PassSubmission
          await PassSubmission.update(
            {userId: targetUserId},
            {where: {userId: sourceUserId}, transaction}
          );
          // Now delete the source user
          await User.destroy({
            where: {id: sourceUserId},
            transaction,
          });
        } else {
          // If target has no user, reassign source user to target player
          await User.update(
            {playerId: targetPlayer.id},
            {
              where: {id: sourcePlayer.user.id},
              transaction,
            },
          );
        }
      }

      await migratePlayerAliasesOnMerge(
        sourcePlayer.id,
        targetPlayer.id,
        sourcePlayer.name,
        transaction,
      );

      await remapFollowTargets({
        targetType: 'player',
        sourceId: sourcePlayer.id,
        targetId: targetPlayer.id,
        transaction,
      });

      // Delete player stats first to avoid constraint issues
      await PlayerStats.destroy({
        where: {id: sourcePlayer.id},
        transaction,
      });

      // Delete the source player
      await Player.destroy({
        where: {id: sourcePlayer.id},
        transaction,
      });

      await transaction.commit();

      // Invalidate cache for both users if they exist
      if (sourcePlayer.user) {
        await CacheInvalidation.invalidateUser(sourcePlayer.user.id);
      }
      if (targetPlayer.user) {
        await CacheInvalidation.invalidateUser(targetPlayer.user.id);
      }

      // Reindex target player in Elasticsearch; delete source player's ES doc
      await elasticsearchService.deletePlayerDocumentById(sourcePlayer.id);
      await elasticsearchService.reindexPlayers([targetPlayer.id]);

      return res.json({message: 'Players merged successfully'});
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error merging players:', error);
      return res.status(500).json({
        error: 'Failed to merge players',
        details: error instanceof Error ? error.message : String(error),
      });
    }
  }
);

// Add profile request endpoint
router.post(
  '/request',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'postPlayerRequest',
    summary: 'Request player profile',
    description: 'Create player profile request. Body: name, discordId, country.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    requestBody: { description: 'name, discordId, country', schema: { type: 'object', properties: { name: { type: 'string' }, discordId: { type: 'string' }, country: { type: 'string' } }, required: ['name', 'discordId', 'country'] }, required: true },
    responses: { 201: { description: 'Player created' }, 400: { schema: errorResponseSchema }, 409: { schema: errorResponseSchema }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const { name, discordId, country } = req.body;

    // Validate required fields
    if (!name || !discordId || !country) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Check if player already exists with this name
    const existingPlayer = await Player.findOne({
      where: {
        name: {
          [Op.iLike]: name
        }
      }
    });

    if (existingPlayer) {
      return res.status(409).json({ error: 'Player with this name already exists' });
    }

    // Create new player
    const player = await Player.create({
      name,
      country,
      isBanned: false, // Keep for backward compatibility
      isSubmissionsPaused: false, // Keep for backward compatibility
      createdAt: new Date(),
      updatedAt: new Date()
    });

    return res.status(201).json({
      id: player.id,
      name: player.name
    });
  } catch (error) {
    logger.error('Error creating player profile:', error);
    return res.status(500).json({ error: 'Failed to create player profile' });
  }
  }
);

router.get(
  '/:playerId([0-9]{1,20})/modifiers',
  Auth.addUserToRequest(),
  /*
  ApiDoc({
    operationId: 'getPlayerModifiers',
    summary: 'Get player modifiers',
    description: 'Get active modifiers and cooldown for a player.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    params: { playerId: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Modifiers and cooldown' },
    ...standardErrorResponses500
    },
  }),
  */
  async (req, res) => {
  try {
    if (!modifierService) {
      return res.status(727).json({ error: 'April fools over, modifiers are disabled' });
    }
    // if (req.user?.player?.isBanned) {
    //   return res.status(403).json({ error: 'Oops! Banned' });
    // }

    const playerId = req.user?.playerId;
    const targetPlayerId = parseInt(req.params.playerId);


    const modifiers = await modifierService.getActiveModifiers(targetPlayerId);

    // Get cooldown information
    let remainingCooldown = 0;
    if (playerId) {
      remainingCooldown = getRemainingCooldown(playerId, targetPlayerId);
    }

    return res.json({
      modifiers,
      probabilities: PlayerModifier.PROBABILITIES,
      cooldown: {
        remainingSeconds: remainingCooldown,
        isSelfRoll: playerId === targetPlayerId
      }
    });
  } catch (error) {
    logger.error('Error fetching modifiers:', error);
    return res.status(500).json({ error: 'Failed to fetch modifiers' });
  }
  }
);

// Generate a new random modifier for the player
router.post(
  '/modifiers/generate',
  Auth.verified(),
  /*
  ApiDoc({
    operationId: 'postPlayerModifiersGenerate',
    summary: 'Generate modifier',
    description: 'Roll a new random modifier for a player. Body: targetPlayerId.',
    tags: ['Database', 'Players'],
    security: ['bearerAuth'],
    requestBody: { description: 'targetPlayerId', schema: { type: 'object', properties: { targetPlayerId: { type: 'integer' } }, required: ['targetPlayerId'] }, required: true },
    responses: { 200: { description: 'Modifier generated' }, 400: { schema: errorResponseSchema },
    429: { schema: errorResponseSchema },
    ...standardErrorResponses500
    },
  }),
  */
  async (req, res) => {
  if (!modifierService) {
    return res.status(727).json({ error: 'April fools over, modifiers are disabled' });
  }
  try {
    const playerId = req.user?.playerId;
    const targetPlayerId = parseInt(req.body.targetPlayerId);

    if (!playerId) {
      return res.status(403).json({ error: 'Player ID not found' });
    }

    if (!targetPlayerId) {
      return res.status(400).json({ error: 'Target player ID is required' });
    }

    // Check cooldown first
    const remainingCooldown = getRemainingCooldown(playerId, targetPlayerId);

    if (remainingCooldown > 0) {
      return res.status(429).json({
        error: 'Spin cooldown active',
        remainingSeconds: remainingCooldown,
        isSelfRoll: playerId === targetPlayerId
      });
    }

    const result = await modifierService.handleModifierGeneration(playerId, targetPlayerId);

    if (result.error || !result.modifier) {
      return res.status(400).json({ error: result.error });
    }

    // Apply the modifier
    await modifierService.applyModifier(result.modifier);

    // Add cooldown after successful generation
    addCooldown(playerId, targetPlayerId);

    return res.json({ modifier: result.modifier });
  } catch (error) {
    logger.error('Error generating modifier:', error);
    return res.status(500).json({ error: 'Failed to generate modifier' });
  }
  }
);

router.get(
  '/:discordId([0-9]{1,20})/role-data',
  ApiDoc({
    operationId: 'getPlayerRoleData',
    summary: 'Role data by Discord ID',
    description: 'Get user/player/creator and role data by Discord ID (e.g. for bot).',
    tags: ['Database', 'Players'],
    params: { discordId: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Role data' }, ...standardErrorResponses404500 },
  }),
  async (req, res) => {
  try {
    const discordId = req.params.discordId;

    // Get user by discordId
    const provider = await OAuthProvider.findOne({
      where: {
        providerId: discordId,
        provider: 'discord',
      },
      attributes: ['id', 'userId', 'provider', 'providerId'],
      include: [{
        model: User,
        as: 'oauthUser',
        attributes: ['id', 'playerId', 'creatorId'],
        include: [
          { model: Player, as: 'player', attributes: ['id'] },
          { model: Creator, as: 'creator', attributes: ['id'] },
        ],
      }],
    });


    if (!provider || !(provider as any).oauthUser) {
      return res.status(404).json({ error: 'User not found for this Discord ID' });
    }

    const user = (provider as any).oauthUser as User;
    
    const billing = await loadUserTufStellarBilling(user.id);
    const result: any = {
      discordId,
      userId: user.id,
      tufStellarExpiresAt: billing?.tufStellarSubscriptionExpiresAt || null,
      playerId: user.playerId || null,
      creatorId: user.creatorId || null,
      topDifficulty: null,
      curationTypes: [],
    };

    // Get top difficulty if user has a player (from Elasticsearch player doc)
    if (user.playerId) {
      try {
        const esDoc = await elasticsearchService.getPlayerDocumentById(user.playerId);
        const topDiff = esDoc?.topDiff ?? null;
        if (topDiff) {
          result.topDifficulty = {
            id: topDiff.id,
            name: topDiff.name,
            sortOrder: topDiff.sortOrder,
          };
        }
      } catch (error: any) {
        logger.debug(`Error fetching top difficulty for player ${user.playerId}: ${error.message}`);
      }
    }

    // Get all curation types if user has a creator
    if (user.creatorId) {
      try {
        const credits = await LevelCredit.findAll({
          where: { creatorId: user.creatorId, role: {[Op.in]: [CreditRole.CHARTER, CreditRole.VFXER]} },
          include: [{
            model: Level,
            as: 'level',
            where: {
              isHidden: { [Op.ne]: true },
              isDeleted: { [Op.ne]: true },
            },
            include: [{
              model: Curation,
              as: 'curations',
              required: true,
              include: [{
                model: CurationType,
                as: 'types',
                through: { attributes: [] },
              }],
            }],
          }],
        });

        // Extract unique curation types, accumulating roles from all credits per type
        const curationTypeMap = new Map<number, {type: CurationType, roles: Set<string>}>();
        for (const credit of credits) {
          const curations = (credit.level as { curations?: Array<{ types?: CurationType[] }> })?.curations || [];
          for (const curation of curations) {
            for (const t of curation?.types || []) {
              const existing = curationTypeMap.get(t.id);
              if (existing) {
                if (credit.role) existing.roles.add(credit.role);
              } else {
                const roles = new Set<string>();
                if (credit.role) roles.add(credit.role);
                curationTypeMap.set(t.id, { type: t, roles });
              }
            }
          }
        }

        result.curationTypes = Array.from(curationTypeMap.values()).map(ct => ({
          id: ct.type.id,
          name: ct.type.name,
          sortOrder: ct.type.sortOrder,
          roles: Array.from(ct.roles),
        })).sort((a, b) => (b.sortOrder || 0) - (a.sortOrder || 0)); // Sort descending
      } catch (error: any) {
        logger.debug(`Error fetching curation types for creator ${user.creatorId}: ${error.message}`);
      }
    }

    return res.json(result);
  } catch (error: any) {
    logger.error('Error fetching role data:', error);
    return res.status(500).json({ error: 'Failed to fetch role data' });
  }
  }
);

export default router;
