import {Router, Request, Response} from 'express';
import {Op} from 'sequelize';
import {Auth} from '@/server/middleware/auth.js';
import { ApiDoc } from '@/server/middleware/apiDoc.js';
import { standardErrorResponses404500, idParamSpec, errorResponseSchema } from '@/server/schemas/v2/database/index.js';
import Artist, { parseArtistVerificationState, ARTIST_VERIFICATION_STATES } from '@/models/artists/Artist.js';
import User from '@/models/auth/User.js';
import {
  ARTIST_STAFF_WRITE_KEYS,
  ASSIGNED_USER_ATTRIBUTES,
  bodyHasKeys,
  findUserByUserOrPlayerId,
  isSuperAdminRequest,
  loadAssignedUser,
  requireArtistOwnerOrAdmin,
} from '@/misc/utils/auth/artistOwnership.js';
import { CacheInvalidation } from '@/server/middleware/cache.js';
import {
  ARTIST_GEN_AI_CONDITIONS_MAX_CHARS,
  ARTIST_GEN_AI_STANCES,
  parseArtistGenAiConditions,
  parseArtistGenAiStance,
  parseTufVerifiedFlag,
} from '@/models/verificationStates.js';
import ArtistAlias from '@/models/artists/ArtistAlias.js';
import ArtistLink from '@/models/artists/ArtistLink.js';
import ArtistEvidence from '@/models/artists/ArtistEvidence.js';
import ArtistRelation from '@/models/artists/ArtistRelation.js';
import SongCredit from '@/models/songs/SongCredit.js';
import Song from '@/models/songs/Song.js';
import Level from '@/models/levels/Level.js';
import sequelize from '@/config/db.js';
import {escapeForMySQL} from '@/misc/utils/data/searchHelpers.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {safeTransactionRollback, getFileIdFromCdnUrl} from '@/misc/utils/Utility.js';
import {respondMysqlClientError} from '@/misc/utils/db/mysqlClientError.js';
import ArtistService from '@/server/services/data/ArtistService.js';
import EvidenceService from '@/server/services/data/EvidenceService.js';
import cdnServiceInstance, { CdnError, respondWithCdnError } from '@/server/services/core/CdnService.js';
import { multerMemoryCdnImage10Mb as upload } from '@/config/multerMemoryUploads.js';
import { PaginationQuery } from '@/server/interfaces/models/index.js';

const router: Router = Router();
const artistService = ArtistService.getInstance();
const evidenceService = EvidenceService.getInstance();

function stripArtistAssignment(artistJson: Record<string, unknown>, req: Request) {
  const userId = artistJson.userId ?? null;
  delete artistJson.userId;
  if (isSuperAdminRequest(req)) {
    artistJson.userId = userId;
  }
  return artistJson;
}

// Get artist list (paginated, searchable, filterable by verification state)
router.get(
  '/',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getArtists',
    summary: 'List artists',
    description: 'Paginated, searchable list of artists. Query: page, offset, limit, search, sort, verificationState, tufVerified.',
    tags: ['Database', 'Artists'],
    security: ['bearerAuth'],
    query: { page: { schema: { type: 'string' } }, offset: { schema: { type: 'string' } }, limit: { schema: { type: 'string' } }, search: { schema: { type: 'string' } }, sort: { schema: { type: 'string' } }, verificationState: { schema: { type: 'string' } }, tufVerified: { schema: { type: 'string' } } },
    responses: { 200: { description: 'Paginated artists' }, 500: { schema: errorResponseSchema } },
  }),
  async (req: Request, res: Response) => {
  try {
    const { page, limit, offset } = req.query as unknown as PaginationQuery;
    const {
      search = '',
      sort = 'NAME_ASC',
      verificationState,
      tufVerified,
    } = req.query;
    const parsedVerificationState = parseArtistVerificationState(verificationState);
    const tufVerifiedOnly = parseTufVerifiedFlag(tufVerified) === true;

    const searchString = (search as string).trim();

    // Build order clause for sorting
    let order: any[] = [['name', 'ASC']];
    switch (sort) {
      case 'NAME_DESC':
        order = [['name', 'DESC']];
        break;
      case 'ID_ASC':
        order = [['id', 'ASC']];
        break;
      case 'ID_DESC':
        order = [['id', 'DESC']];
        break;
    }

    // Step 1: Collect all matching IDs (unpaginated)
    let allMatchingIds: number[] = [];
    let exactMatchIds: number[] = [];

    if (searchString) {
      // Check for #{ID} pattern
      const idMatcher = /^#\d{1,20}$/.exec(searchString);
      if (idMatcher) {
        // Special ID matcher - bypass search conditionals
        const targetId = parseInt(searchString.replace('#', ''));
        allMatchingIds = [targetId];
      } else {
        // Normal search - separate exact matches from partial matches
        const escapedSearch = escapeForMySQL(searchString);

        // Find exact name matches (case-insensitive, sorted)
        const exactNameMatches = await Artist.findAll({
          where: sequelize.where(
            sequelize.fn('LOWER', sequelize.col('name')),
            searchString.toLowerCase()
          ),
          attributes: ['id'],
          order
        });
        exactMatchIds = exactNameMatches.map(a => a.id);

        // Find exact alias matches (case-insensitive)
        const exactAliasMatches = await ArtistAlias.findAll({
          where: sequelize.where(
            sequelize.fn('LOWER', sequelize.col('alias')),
            searchString.toLowerCase()
          ),
          attributes: ['artistId']
        });
        const exactAliasIds = Array.from(new Set(exactAliasMatches.map(a => a.artistId)));

        // Sort exact alias IDs by querying artists with those IDs
        if (exactAliasIds.length > 0) {
          const sortedExactAliasArtists = await Artist.findAll({
            where: { id: { [Op.in]: exactAliasIds } },
            attributes: ['id'],
            order
          });
          const sortedExactAliasIds = sortedExactAliasArtists.map(a => a.id);
          exactMatchIds = [...exactMatchIds, ...sortedExactAliasIds];
        }

        // Remove duplicates from exact matches
        exactMatchIds = Array.from(new Set(exactMatchIds));

        // Find partial name matches (excluding exact matches, sorted)
        const partialNameWhere: any = {
          name: {
            [Op.like]: `%${escapedSearch}%`
          }
        };
        if (exactMatchIds.length > 0) {
          partialNameWhere.id = {[Op.notIn]: exactMatchIds};
        }
        const partialNameMatches = await Artist.findAll({
          where: partialNameWhere,
          attributes: ['id'],
          order
        });
        const partialMatchIds = partialNameMatches.map(a => a.id);

        // Find partial alias matches (excluding exact matches)
        const partialAliasWhere: any = {
          alias: {
            [Op.like]: `%${escapedSearch}%`
          }
        };
        if (exactMatchIds.length > 0) {
          partialAliasWhere.artistId = {[Op.notIn]: exactMatchIds};
        }
        const partialAliasMatches = await ArtistAlias.findAll({
          where: partialAliasWhere,
          attributes: ['artistId']
        });
        const partialAliasIdsRaw = Array.from(new Set(partialAliasMatches.map(a => a.artistId)));

        // Sort partial alias IDs by querying artists with those IDs
        let partialAliasIds: number[] = [];
        if (partialAliasIdsRaw.length > 0) {
          const sortedPartialAliasArtists = await Artist.findAll({
            where: { id: { [Op.in]: partialAliasIdsRaw } },
            attributes: ['id'],
            order
          });
          partialAliasIds = sortedPartialAliasArtists.map(a => a.id);
        }

        // Combine: exact matches first, then partial matches (both sorted)
        allMatchingIds = [...exactMatchIds, ...Array.from(new Set([...partialMatchIds, ...partialAliasIds]))];
      }
    }

    // Apply verification state / TUF Verified filters if specified
    if ((parsedVerificationState || tufVerifiedOnly) && allMatchingIds.length > 0) {
      const filterWhere: any = {
        id: {[Op.in]: allMatchingIds},
      };
      if (parsedVerificationState) {
        filterWhere.verificationState = parsedVerificationState;
      }
      if (tufVerifiedOnly) {
        filterWhere.tufVerified = true;
      }
      const filteredArtists = await Artist.findAll({
        where: filterWhere,
        attributes: ['id'],
        order
      });
      const filteredIds = filteredArtists.map(a => a.id);

      // Maintain order: exact matches first, then partial matches
      const filteredExactIds = exactMatchIds.filter(id => filteredIds.includes(id));
      const filteredPartialIds = allMatchingIds.filter(id => !exactMatchIds.includes(id) && filteredIds.includes(id));
      allMatchingIds = [...filteredExactIds, ...filteredPartialIds];
    }

    // Step 2: Paginate the IDs array
    const totalCount = allMatchingIds.length;
    const paginatedIds = allMatchingIds.slice(offset, offset + limit);

    // Step 3: Query with paginated IDs (or normal query if no search)
    let finalWhere: any = {};
    let queryOptions: any = {
      order,
      include: [
        {
          model: ArtistAlias,
          as: 'aliases',
          attributes: ['id', 'alias']
        },
        {
          model: ArtistLink,
          as: 'links',
          attributes: ['id', 'link']
        },
        {
          model: ArtistEvidence,
          as: 'evidences',
          attributes: ['id', 'link']
        }
      ]
    };

    if (searchString && paginatedIds.length > 0) {
      // Use paginated IDs - already paginated, no limit/offset needed
      finalWhere.id = {[Op.in]: paginatedIds};
      queryOptions.where = finalWhere;
    } else if (searchString && paginatedIds.length === 0) {
      // No matches found
      return res.json({
        artists: [],
        total: 0,
        page,
        offset,
        limit,
        hasMore: false
      });
    } else {
      // No search - apply verification / TUF Verified filters if specified
      if (parsedVerificationState) {
        finalWhere.verificationState = parsedVerificationState;
      }
      if (tufVerifiedOnly) {
        finalWhere.tufVerified = true;
      }
      queryOptions.where = finalWhere;
      queryOptions.limit = limit;
      queryOptions.offset = offset;
    }

    // Step 4: Fetch artists with all required includes
    const {count, rows} = await Artist.findAndCountAll(queryOptions);

    // Step 5: Sort results to maintain exact matches first (if we had a search)
    let sortedRows = rows;
    if (searchString && exactMatchIds.length > 0 && paginatedIds.length > 0) {
      sortedRows = rows.sort((a, b) => {
        const aIsExact = exactMatchIds.includes(a.id);
        const bIsExact = exactMatchIds.includes(b.id);

        if (aIsExact && !bIsExact) return -1;
        if (!aIsExact && bIsExact) return 1;

        // Both in same category - maintain order from paginatedIds
        const aIndex = paginatedIds.indexOf(a.id);
        const bIndex = paginatedIds.indexOf(b.id);
        return aIndex - bIndex;
      });
    }

    const finalCount = searchString ? totalCount : count;

    // Fetch relations bidirectionally for all artists in batch using service
    const artistIds = sortedRows.map(a => a.id);
    if (artistIds.length > 0) {
      const relationsMap = await artistService.getRelatedArtistsBatch(artistIds);

      // Add relatedArtists to each artist (plain objects, already serialized)
      sortedRows.forEach(artist => {
        const relatedArtists = relationsMap.get(artist.id) || [];
        // Relations from getRelatedArtistsBatch are already plain objects
        (artist as any).relatedArtists = relatedArtists;
      });
    }

    // Serialize artists with relations included
    const serializedArtists = sortedRows.map(artist => {
      const artistJson: any = artist.toJSON();
      // Ensure relatedArtists is included in the serialized response
      const relatedArtists = (artist as any).relatedArtists;
      if (relatedArtists !== undefined) {
        artistJson.relatedArtists = relatedArtists;
      }
      return stripArtistAssignment(artistJson, req);
    });

    return res.json({
      artists: serializedArtists,
      total: finalCount,
      page,
      offset,
      limit,
      hasMore: sortedRows.length > 0 && offset + limit < finalCount
    });
  } catch (error) {
    logger.error('Error fetching artists:', error);
    return res.status(500).json({error: 'Failed to fetch artists'});
  }
  }
);

// Get public artist detail page
router.get(
  '/:id([0-9]{1,20})',
  Auth.addUserToRequest(),
  ApiDoc({
    operationId: 'getArtistById',
    summary: 'Get artist by ID',
    description: 'Returns artist details by ID',
    tags: ['Database', 'Artists'],
    security: ['bearerAuth'],
    params: { id: idParamSpec },
    responses: { 200: { description: 'Artist' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const artistId = parseInt(req.params.id);
    const artist = await Artist.findByPk(artistId, {
      include: [
        {
          model: ArtistAlias,
          as: 'aliases',
          attributes: ['id', 'alias']
        },
        {
          model: ArtistLink,
          as: 'links',
          attributes: ['id', 'link']
        },
        {
          model: ArtistEvidence,
          as: 'evidences',
          attributes: ['id', 'link']
        },
        {
          model: SongCredit,
          as: 'songCredits',
          include: [
            {
              model: Song,
              as: 'song',
              attributes: ['id', 'name', 'verificationState']
            }
          ]
        },
        // Note: Levels no longer have direct artist relationship
        // To get levels for an artist, query through songs->songCredits->artists
      ]
    });

    if (!artist) {
      return res.status(404).json({error: 'Artist not found'});
    }

    // Fetch relations bidirectionally using service
    const relatedArtists = await artistService.getRelatedArtists(artistId);

    // Add relatedArtists to the artist object
    const artistJson: any = artist.toJSON();
    artistJson.relatedArtists = relatedArtists.map(a => a.toJSON ? a.toJSON() : a);
    const assignedUserId = artist.userId ?? null;
    stripArtistAssignment(artistJson, req);

    if (isSuperAdminRequest(req)) {
      artistJson.user = await loadAssignedUser(assignedUserId);
    }

    if (req.user?.id && assignedUserId === req.user.id) {
      artistJson.ownedArtists = await Artist.findAll({
        where: {userId: req.user.id, id: {[Op.ne]: artistId}},
        attributes: ['id', 'name', 'avatarUrl'],
        order: [['id', 'ASC']],
      });
    }

    return res.json(artistJson);
  } catch (error) {
    logger.error('Error fetching artist:', error);
    return res.status(500).json({error: 'Failed to fetch artist'});
  }
  }
);

// Get evidence images (public read-only)
router.get('/:id([0-9]{1,20})/evidences', Auth.addUserToRequest(), async (req: Request, res: Response) => {
  try {
    const evidences = await evidenceService.getEvidenceForArtist(parseInt(req.params.id));
    return res.json(evidences);
  } catch (error) {
    logger.error('Error fetching evidence:', error);
    return res.status(500).json({error: 'Failed to fetch evidence'});
  }
});

router.put(
  '/:id([0-9]{1,20})/assigned-user',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'putArtistAssignedUser',
    summary: 'Assign a user to an artist',
    description: 'Super admin. Body: userOrPlayerId (user UUID or player id). The same user may own several artists.',
    tags: ['Database', 'Artists'],
    security: ['bearerAuth'],
    params: {id: idParamSpec},
    requestBody: {
      description: 'userOrPlayerId',
      schema: {type: 'object', properties: {userOrPlayerId: {type: 'string'}}, required: ['userOrPlayerId']},
      required: true,
    },
    responses: {200: {description: 'Assigned user'}, ...standardErrorResponses404500},
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const artistId = parseInt(req.params.id, 10);
      const userOrPlayerId = String(req.body?.userOrPlayerId ?? '').trim();
      if (!userOrPlayerId) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({error: 'userOrPlayerId is required'});
      }

      const artist = await Artist.findByPk(artistId, {transaction});
      if (!artist) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Artist not found'});
      }

      const user = await findUserByUserOrPlayerId(userOrPlayerId, transaction);
      if (!user) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'User not found'});
      }

      if (artist.userId && artist.userId !== user.id) {
        const existing = await User.findByPk(artist.userId, {
          attributes: ['id', 'username'],
          transaction,
        });
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Artist is already assigned to user "${existing?.username ?? artist.userId}"`,
        });
      }

      const previousUserId = artist.userId;
      await artist.update({userId: user.id}, {transaction});
      await transaction.commit();

      if (previousUserId && previousUserId !== user.id) {
        await CacheInvalidation.invalidateUser(previousUserId);
      }
      await CacheInvalidation.invalidateUser(user.id);

      const assignedUser = await User.findByPk(user.id, {
        attributes: [...ASSIGNED_USER_ATTRIBUTES],
      });
      return res.json({
        message: 'User assigned to artist successfully',
        artist,
        user: assignedUser,
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error assigning user to artist:', error);
      return res.status(500).json({error: 'Failed to assign user to artist'});
    }
  },
);

router.delete(
  '/:id([0-9]{1,20})/assigned-user',
  Auth.superAdmin(),
  ApiDoc({
    operationId: 'deleteArtistAssignedUser',
    summary: 'Unassign the user from an artist',
    description: 'Clears artists.userId for this artist only. Super admin.',
    tags: ['Database', 'Artists'],
    security: ['bearerAuth'],
    params: {id: idParamSpec},
    responses: {200: {description: 'User unassigned'}, ...standardErrorResponses404500},
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const artist = await Artist.findByPk(req.params.id, {transaction});
      if (!artist) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Artist not found'});
      }

      const previousUserId = artist.userId;
      await artist.update({userId: null}, {transaction});
      await transaction.commit();

      if (previousUserId) {
        await CacheInvalidation.invalidateUser(previousUserId);
      }

      return res.json({
        message: 'User unassigned from artist successfully',
        artist,
        user: null,
      });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error unassigning user from artist:', error);
      return res.status(500).json({error: 'Failed to unassign user from artist'});
    }
  },
);

// Create new artist
router.post('/', Auth.superAdmin(), upload.single('avatar'), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    let {name, verificationState, tufVerified, aliases} = req.body;

    // Parse aliases if it's a JSON string (from FormData)
    if (typeof aliases === 'string') {
      try {
        aliases = JSON.parse(aliases);
      } catch (e) {
        // If parsing fails, treat as empty array
        aliases = [];
      }
    }

    if (!name || typeof name !== 'string') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Name is required'});
    }

    const parsedVerificationState = parseArtistVerificationState(verificationState);
    if (verificationState !== undefined && verificationState !== null && verificationState !== '' && !parsedVerificationState) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: `Invalid verificationState. Allowed values: ${ARTIST_VERIFICATION_STATES.join(', ')}`,
      });
    }
    const parsedTufVerified = parseTufVerifiedFlag(tufVerified);
    if (tufVerified !== undefined && tufVerified !== null && tufVerified !== '' && parsedTufVerified === null) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Invalid tufVerified. Allowed values: true, false'});
    }

    const trimmedName = name.trim();
    const normalizedName = trimmedName.toLowerCase();

    // Avatar must be uploaded as a file first (before checking duplicates)
    let cdnUrl: string | null = null;
    let uploadedFileId: string | null = null;

    if (req.file) {
      try {
        // Upload avatar to CDN first
        const uploadResult = await cdnServiceInstance.uploadImage(
          req.file.buffer,
          req.file.originalname,
          'PROFILE'
        );
        cdnUrl = uploadResult.urls.original ?? uploadResult.urls.original_animated;
        uploadedFileId = getFileIdFromCdnUrl(cdnUrl);
      } catch (error: any) {
        await safeTransactionRollback(transaction);
        if (error instanceof CdnError) {
          return respondWithCdnError(res, error);
        }
        logger.error('Error uploading avatar during creation:', error);
        return res.status(500).json({
          error: error instanceof Error ? error.message : 'Failed to upload avatar',
        });
      }
    }

    // Check for case-insensitive duplicate using LOWER() function
    const existingArtist = await Artist.findOne({
      where: sequelize.where(
        sequelize.fn('LOWER', sequelize.col('name')),
        normalizedName
      ),
      transaction
    });

    if (existingArtist) {
      await safeTransactionRollback(transaction);

      // If we uploaded a file, delete it from CDN
      if (uploadedFileId && cdnUrl) {
        try {
          await cdnServiceInstance.deleteFile(uploadedFileId);
          logger.debug(`Deleted uploaded avatar file ${uploadedFileId} due to duplicate artist name`);
        } catch (deleteError) {
          logger.error(`Failed to delete uploaded avatar file ${uploadedFileId} after duplicate check:`, deleteError);
        }
      }

      return res.status(400).json({
        error: `Artist with name "${existingArtist.name}" already exists`,
        code: 'DUPLICATE_ARTIST',
        existingArtistId: existingArtist.id
      });
    }

    try {
      // Create artist with CDN URL (if uploaded)
      const artist = await Artist.create({
        name: name.trim(),
        avatarUrl: cdnUrl || null,
        verificationState: parsedVerificationState || 'unverified',
        tufVerified: parsedTufVerified === true,
      }, {transaction});

      // Add aliases if provided
      if (aliases && Array.isArray(aliases) && aliases.length > 0) {
        const uniqueAliases = [...new Set(aliases.map((a: any) => String(a).trim()).filter((a: string) => a))];
        if (uniqueAliases.length > 0) {
          await ArtistAlias.bulkCreate(
            uniqueAliases.map((alias: string) => ({
              artistId: artist.id,
              alias: alias.trim()
            })),
            {
              transaction,
              ignoreDuplicates: true // Prevent duplicate artistId+alias combinations
            }
          );
        }
      }

      await transaction.commit();

      // Fetch full artist with relations
      const createdArtist = await Artist.findByPk(artist.id, {
        include: [
          {
            model: ArtistAlias,
            as: 'aliases',
            attributes: ['id', 'alias']
          },
          {
            model: ArtistLink,
            as: 'links',
            attributes: ['id', 'link']
          },
          {
            model: ArtistEvidence,
            as: 'evidences',
            attributes: ['id', 'link']
          }
        ]
      });

      return res.json(createdArtist);
    } catch (error: any) {
      await safeTransactionRollback(transaction);

      // If artist creation failed and we uploaded a file, delete it from CDN
      if (uploadedFileId && cdnUrl) {
        try {
          await cdnServiceInstance.deleteFile(uploadedFileId);
          logger.debug(`Deleted uploaded avatar file ${uploadedFileId} after failed artist creation`);
        } catch (deleteError) {
          logger.error(`Failed to delete uploaded avatar file ${uploadedFileId} after failed artist creation:`, deleteError);
        }
      }

      logger.error('Error creating artist:', error);
      return res.status(500).json({error: 'Failed to create artist'});
    }
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error creating artist:', error);
    return res.status(500).json({error: 'Failed to create artist'});
  }
});

// Update artist
router.put('/:id([0-9]{1,20})', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  let transaction: any;
  try {
    if (!isSuperAdminRequest(req) && bodyHasKeys(req.body, ARTIST_STAFF_WRITE_KEYS)) {
      return res.status(403).json({error: 'Forbidden'});
    }

    transaction = await sequelize.transaction();
    const artist = await Artist.findByPk(req.params.id, {transaction});
    if (!artist) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Artist not found'});
    }

    const {name, verificationState, tufVerified, extraInfo, genAiStance, genAiConditions} = req.body;

    if (name && typeof name === 'string') {
      artist.name = name.trim();
    }
    // Avatar can only be changed via upload/delete endpoints
    if (verificationState !== undefined && verificationState !== null && verificationState !== '') {
      const parsedVerificationState = parseArtistVerificationState(verificationState);
      if (!parsedVerificationState) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Invalid verificationState. Allowed values: ${ARTIST_VERIFICATION_STATES.join(', ')}`,
        });
      }
      artist.verificationState = parsedVerificationState;
    }
    const parsedTufVerified = parseTufVerifiedFlag(tufVerified);
    if (tufVerified !== undefined && tufVerified !== null && tufVerified !== '') {
      if (parsedTufVerified === null) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({error: 'Invalid tufVerified. Allowed values: true, false'});
      }
      artist.tufVerified = parsedTufVerified;
    }
    if (extraInfo !== undefined) {
      artist.extraInfo = extraInfo === null || extraInfo === '' ? null : String(extraInfo).trim();
    }
    if (genAiStance !== undefined && genAiStance !== null && genAiStance !== '') {
      const parsedGenAiStance = parseArtistGenAiStance(genAiStance);
      if (!parsedGenAiStance) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Invalid genAiStance. Allowed values: ${ARTIST_GEN_AI_STANCES.join(', ')}`,
        });
      }
      artist.genAiStance = parsedGenAiStance;
    }
    if (genAiConditions !== undefined) {
      const parsedConditions = parseArtistGenAiConditions(genAiConditions);
      if (!parsedConditions.ok) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Invalid genAiConditions. Use a string of at most ${ARTIST_GEN_AI_CONDITIONS_MAX_CHARS} characters, or null`,
        });
      }
      artist.genAiConditions = parsedConditions.value;
    }

    await artist.save({transaction});
    await transaction.commit();

    return res.json(artist);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error updating artist:', error);
    return res.status(500).json({error: 'Failed to update artist'});
  }
});

// Upload avatar image to CDN
router.post('/:id([0-9]{1,20})/avatar', Auth.user(), requireArtistOwnerOrAdmin, upload.single('avatar'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({error: 'No file uploaded'});
    }

    const cdnUrl = await artistService.uploadAvatar(
      parseInt(req.params.id),
      req.file
    );

    return res.json({avatarUrl: cdnUrl});
  } catch (error: any) {
    // Check if it's a CdnError and propagate the actual error details
    if (error instanceof CdnError) {
      return respondWithCdnError(res, error);
    }

    logger.error('Error uploading avatar:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to upload avatar',
    });
  }
});

// Delete avatar image
router.delete('/:id([0-9]{1,20})/avatar', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  try {
    await artistService.deleteAvatar(parseInt(req.params.id));
    return res.json({success: true});
  } catch (error) {
    logger.error('Error deleting avatar:', error);
    return res.status(500).json({error: 'Failed to delete avatar'});
  }
});

// Delete artist (with checks for levels using it)
router.delete('/:id([0-9]{1,20})', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const artist = await Artist.findByPk(req.params.id, {transaction});
    if (!artist) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Artist not found'});
    }

    // Check if artist is used in levels through song credits
    // Levels access artists through songs->songCredits->artists
    const songCredits = await SongCredit.findAll({
      where: {artistId: artist.id},
      attributes: ['songId'],
      transaction
    });

    if (songCredits.length > 0) {
      const songIds = songCredits.map(credit => credit.songId);
      const levelCount = await Level.count({
        where: {
          songId: {[Op.in]: songIds},
          isDeleted: false
        },
        transaction
      });

      if (levelCount > 0) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Cannot delete artist: used in ${levelCount} level(s) through song credits`
        });
      }
    }

    // Delete avatar from CDN if exists
    if (artist.avatarUrl) {
      await artistService.deleteAvatar(artist.id);
    }

    await artist.destroy({transaction});
    await transaction.commit();

    return res.json({success: true});
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error deleting artist:', error);
    return res.status(500).json({error: 'Failed to delete artist'});
  }
});

// Merge artist into another
router.post('/:id([0-9]{1,20})/merge', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {targetId} = req.body;
    if (!targetId) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Target ID is required'});
    }

    await artistService.mergeArtists(parseInt(req.params.id), parseInt(targetId));
    await transaction.commit();

    return res.json({success: true});
  } catch (error) {
    await safeTransactionRollback(transaction);
    const message = error instanceof Error ? error.message : 'Failed to merge artists';
    if (message === 'Cannot merge artists assigned to different users') {
      return res.status(400).json({error: message});
    }
    logger.error('Error merging artists:', error);
    return res.status(500).json({error: 'Failed to merge artists'});
  }
});

// Split artist into two existing artists
router.post('/:id([0-9]{1,20})/split', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {
      targetId1,
      targetId2,
      deleteOriginal = false
    } = req.body;

    if (!targetId1 || typeof targetId1 !== 'number') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'targetId1 is required and must be a number'});
    }

    if (!targetId2 || typeof targetId2 !== 'number') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'targetId2 is required and must be a number'});
    }

    if (targetId1 === targetId2) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'targetId1 and targetId2 must be different'});
    }

    const result = await artistService.splitArtist(
      parseInt(req.params.id),
      targetId1,
      targetId2,
      deleteOriginal === true || deleteOriginal === 'true',
      transaction
    );

    await transaction.commit();

    return res.json({
      success: true,
      entity1: result.artist1,
      entity2: result.artist2
    });
  } catch (error: any) {
    await safeTransactionRollback(transaction);
    logger.error('Error splitting artist:', error);
    const errorMessage = error.message || 'Failed to split artist';
    return res.status(500).json({error: errorMessage});
  }
});

// Add alias
router.post('/:id([0-9]{1,20})/aliases', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {alias} = req.body;
    if (!alias || typeof alias !== 'string') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Alias is required'});
    }

    // Check if alias already exists for this artist
    const existingAlias = await ArtistAlias.findOne({
      where: {
        artistId: parseInt(req.params.id),
        alias: alias.trim()
      },
      transaction
    });

    if (existingAlias) {
      await safeTransactionRollback(transaction);
      return res.status(409).json({error: 'Alias already exists for this artist'});
    }

    const artistAlias = await ArtistAlias.create({
      artistId: parseInt(req.params.id),
      alias: alias.trim()
    }, {transaction});

    await transaction.commit();
    return res.json(artistAlias);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error adding alias:', error);
    return res.status(500).json({error: 'Failed to add alias'});
  }
});

// Delete alias
router.delete('/:id([0-9]{1,20})/aliases/:aliasId([0-9]{1,20})', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  try {
    const alias = await ArtistAlias.findOne({
      where: {
        id: req.params.aliasId,
        artistId: req.params.id
      }
    });

    if (!alias) {
      return res.status(404).json({error: 'Alias not found'});
    }

    await alias.destroy();
    return res.json({success: true});
  } catch (error) {
    logger.error('Error deleting alias:', error);
    return res.status(500).json({error: 'Failed to delete alias'});
  }
});

// Add link
router.post('/:id([0-9]{1,20})/links', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {link} = req.body;
    if (!link || typeof link !== 'string') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Link is required'});
    }

    // Check if link already exists for this artist
    const existingLink = await ArtistLink.findOne({
      where: {
        artistId: parseInt(req.params.id),
        link: link.trim()
      },
      transaction
    });

    if (existingLink) {
      await safeTransactionRollback(transaction);
      return res.status(409).json({error: 'Link already exists for this artist'});
    }

    const artistLink = await ArtistLink.create({
      artistId: parseInt(req.params.id),
      link: link.trim()
    }, {transaction});

    await transaction.commit();
    return res.json(artistLink);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error adding link:', error);
    return res.status(500).json({error: 'Failed to add link'});
  }
});

// Delete link
router.delete('/:id([0-9]{1,20})/links/:linkId([0-9]{1,20})', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  try {
    const link = await ArtistLink.findOne({
      where: {
        id: req.params.linkId,
        artistId: req.params.id
      }
    });

    if (!link) {
      return res.status(404).json({error: 'Link not found'});
    }

    await link.destroy();
    return res.json({success: true});
  } catch (error) {
    logger.error('Error deleting link:', error);
    return res.status(500).json({error: 'Failed to delete link'});
  }
});

// Add evidence (managers only)
router.post('/:id([0-9]{1,20})/evidences', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {link} = req.body;
    if (!link || typeof link !== 'string') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Link is required'});
    }

    const evidence = await evidenceService.addEvidenceToArtist(
      parseInt(req.params.id),
      link.trim(),
      transaction
    );

    await transaction.commit();
    return res.json(evidence);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error adding evidence:', error);
    return res.status(500).json({error: 'Failed to add evidence'});
  }
});

// Upload evidence images (managers only)
router.post('/:id([0-9]{1,20})/evidences/upload', Auth.user(), requireArtistOwnerOrAdmin, upload.array('evidence', 10), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'No files uploaded'});
    }

    const evidences = [];

    for (const file of files) {
      // Upload to CDN
      const uploadResult = await cdnServiceInstance.uploadImage(
        file.buffer,
        file.originalname,
        'EVIDENCE'
      );

      const cdnUrl = uploadResult.urls.original;

      // Create evidence record
      const evidence = await evidenceService.addEvidenceToArtist(
        parseInt(req.params.id),
        cdnUrl,
        transaction
      );
      evidences.push(evidence);
    }

    await transaction.commit();
    return res.json({evidences});
  } catch (error: any) {
    await safeTransactionRollback(transaction);

    // Check if it's a CdnError and propagate the actual error details
    if (error instanceof CdnError) {
      return respondWithCdnError(res, error);
    }

    logger.error('Error uploading evidence:', error);
    return res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to upload evidence',
    });
  }
});

// Update evidence (managers only) - only for external links
router.put('/:id([0-9]{1,20})/evidences/:evidenceId([0-9]{1,20})', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {link} = req.body;
    if (!link || typeof link !== 'string') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Link is required'});
    }

    const evidence = await evidenceService.updateArtistEvidence(
      parseInt(req.params.evidenceId),
      link.trim()
    );

    await transaction.commit();
    return res.json(evidence);
  } catch (error: any) {
    await safeTransactionRollback(transaction);
    logger.error('Error updating evidence:', error);
    if (error.message && error.message.includes('Cannot update CDN')) {
      return res.status(400).json({error: error.message});
    }
    return res.status(500).json({error: 'Failed to update evidence'});
  }
});

// Delete evidence
router.delete('/:id([0-9]{1,20})/evidences/:evidenceId([0-9]{1,20})', Auth.user(), requireArtistOwnerOrAdmin, async (req: Request, res: Response) => {
  try {
    await evidenceService.deleteArtistEvidence(parseInt(req.params.evidenceId));
    return res.json({success: true});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete evidence';
    const statusCode = message === 'Evidence not found' ? 404 : 500;
    if (statusCode >= 500) logger.error('Error deleting evidence:', error);
    return res.status(statusCode).json({ error: message });
  }
});

// Get artist relations (bidirectional)
router.get('/:id([0-9]{1,20})/relations', Auth.addUserToRequest(), async (req: Request, res: Response) => {
  try {
    const artistId = parseInt(req.params.id);

    // Use service to fetch relations bidirectionally
    const relatedArtists = await artistService.getRelatedArtists(artistId);

    return res.json({
      relations: relatedArtists.map(a => a.toJSON ? a.toJSON() : a)
    });
  } catch (error) {
    logger.error('Error fetching artist relations:', error);
    return res.status(500).json({error: 'Failed to fetch artist relations'});
  }
});

// Add artist relation (bidirectional)
router.post('/:id([0-9]{1,20})/relations', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {relatedArtistId} = req.body;
    const artistId = parseInt(req.params.id);

    if (!relatedArtistId || typeof relatedArtistId !== 'number') {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'relatedArtistId is required and must be a number'});
    }

    if (artistId === relatedArtistId) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Artist cannot be related to itself'});
    }

    // Check if both artists exist
    const [artist1, artist2] = await Promise.all([
      Artist.findByPk(artistId, {transaction}),
      Artist.findByPk(relatedArtistId, {transaction})
    ]);

    if (!artist1 || !artist2) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'One or both artists not found'});
    }

    // Ensure artistId1 < artistId2 for consistency (bidirectional relation)
    const [id1, id2] = artistId < relatedArtistId ? [artistId, relatedArtistId] : [relatedArtistId, artistId];

    // Check if relation already exists
    const existingRelation = await ArtistRelation.findOne({
      where: {
        artistId1: id1,
        artistId2: id2
      },
      transaction
    });

    if (existingRelation) {
      await safeTransactionRollback(transaction);
      return res.status(409).json({error: 'Relation already exists'});
    }

    // Create relation
    const relation = await ArtistRelation.create({
      artistId1: id1,
      artistId2: id2
    }, {transaction});

    await transaction.commit();

    // Fetch the related artist to return
    const relatedArtist = await Artist.findByPk(relatedArtistId, {
      attributes: ['id', 'name', 'avatarUrl', 'verificationState']
    });

    return res.json({
      relation: {
        id: relation.id,
        artist: relatedArtist
      }
    });
  } catch (error: any) {
    await safeTransactionRollback(transaction);
    return respondMysqlClientError(res, error, 'Failed to add artist relation', {
      uniqueMessage: 'Relation already exists',
      logLabel: 'Error adding artist relation:',
    });
  }
});

// Delete artist relation (bidirectional)
router.delete('/:id([0-9]{1,20})/relations/:relatedArtistId([0-9]{1,20})', Auth.superAdmin(), async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const artistId = parseInt(req.params.id);
    const relatedArtistId = parseInt(req.params.relatedArtistId);

    // Ensure artistId1 < artistId2 for consistency
    const [id1, id2] = artistId < relatedArtistId ? [artistId, relatedArtistId] : [relatedArtistId, artistId];

    const relation = await ArtistRelation.findOne({
      where: {
        artistId1: id1,
        artistId2: id2
      },
      transaction
    });

    if (!relation) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Relation not found'});
    }

    await relation.destroy({transaction});
    await transaction.commit();

    return res.json({success: true});
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error deleting artist relation:', error);
    return res.status(500).json({error: 'Failed to delete artist relation'});
  }
});

export default router;
