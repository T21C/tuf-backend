import {Router, Request, Response} from 'express';
import {Auth} from '@/server/middleware/auth.js';
import {ApiDoc} from '@/server/middleware/apiDoc.js';
import { errorResponseSchema, standardErrorResponses, standardErrorResponses400500, standardErrorResponses404500, standardErrorResponses500, stringIdParamSpec } from '@/server/schemas/v2/admin/index.js';
import LevelSubmission from '@/models/submissions/LevelSubmission.js';
import LevelSubmissionSongRequest from '@/models/submissions/LevelSubmissionSongRequest.js';
import LevelSubmissionArtistRequest from '@/models/submissions/LevelSubmissionArtistRequest.js';
import Song, { parseSongVerificationState, SONG_VERIFICATION_STATES } from '@/models/songs/Song.js';
import Artist from '@/models/artists/Artist.js';
import sequelize from '@/config/db.js';
import {logger} from '@/server/services/core/LoggerService.js';
import {safeTransactionRollback} from '@/misc/utils/Utility.js';
import EvidenceService from '@/server/services/data/EvidenceService.js';
import { CdnError, respondWithCdnError } from '@/server/services/core/CdnService.js';
import { multerMemoryCdnImage10Mb as upload } from '@/config/multerMemoryUploads.js';
import SongAlias from '@/models/songs/SongAlias.js';
import ArtistAlias from '@/models/artists/ArtistAlias.js';
import SongCredit from '@/models/songs/SongCredit.js';
import SongService from '@/server/services/data/SongService.js';
import ArtistService from '@/server/services/data/ArtistService.js';
import { sanitizeNotes } from '@/server/routes/v2/misc/form/shared/sanitize.js';
import { parseRequestedTagIds } from '@/server/routes/v2/misc/form/level/dto.js';
import { assertRequestedTagIdsExist } from '@/server/routes/v2/misc/form/level/referenceCheck.js';
import { FormError } from '@/server/services/submissions/submissionErrors.js';

const router: Router = Router();
const evidenceService = EvidenceService.getInstance();
const songService = SongService.getInstance();
const artistService = ArtistService.getInstance();

// Change song selection (similar to creator selection)
router.put(
  '/levels/:id/song',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionSong',
    summary: 'Change song on submission',
    description: 'Set or create song request for level submission. Body: songId?, isNewRequest?, songName?, verificationState?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'songId, isNewRequest, songName, verificationState', schema: { type: 'object' }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {songId, isNewRequest, songName, verificationState} = req.body;
    const submission = await LevelSubmission.findByPk(req.params.id, {
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Submission not found'});
    }

    // Delete existing song request if exists
    if (submission.songRequest) {
      await submission.songRequest.destroy({transaction});
    }

    let newSongRequestId: number | null = null;
    let finalSongId: number | null = null;

    // Validate: if isNewRequest is true, songId must be null/undefined
    if (isNewRequest && songId) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({error: 'Cannot specify songId when creating a new song request'});
    }

    if (songId) {
      // Use existing song
      finalSongId = parseInt(songId);
      const song = await Song.findByPk(finalSongId, {transaction});
      if (!song) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Song not found'});
      }
    } else if (isNewRequest && songName) {
      // Create new song request with verificationState from request
      // Ensure songId is null for new requests
      const songRequest = await LevelSubmissionSongRequest.create({
        submissionId: submission.id,
        songId: null, // Explicitly null for new requests
        songName: songName.trim(),
        isNewRequest: true,
        verificationState: verificationState || 'pending' // Default to pending if not specified
      }, {transaction});
      newSongRequestId = songRequest.id;
    }

    // Update submission - ensure songId is null when creating new request
    await submission.update({
      songId: isNewRequest ? null : finalSongId,
      songRequestId: newSongRequestId,
      song: songId ? (await Song.findByPk(songId, {transaction}))?.name : songName
    }, {transaction});

    await transaction.commit();

    // Fetch updated submission with all associations
    const updatedSubmission = await LevelSubmission.findByPk(req.params.id, {
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest',
          include: [
            {
              model: Song,
              as: 'song',
              attributes: ['id', 'name', 'verificationState']
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error changing song:', error);
    return res.status(500).json({error: 'Failed to change song'});
  }
});

// Change artist selection (updates a specific artist request by ID, or adds new one)
router.put(
  '/levels/:id/artist',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionArtist',
    summary: 'Change artist on submission',
    description: 'Update or add artist request. Body: artistId?, artistRequestId?, isNewRequest?, artistName?, verificationState?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'artistId, artistRequestId, isNewRequest, artistName, verificationState', schema: { type: 'object' }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {artistId, artistRequestId, isNewRequest, artistName, verificationState} = req.body;
    const submission = await LevelSubmission.findByPk(req.params.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
        },
        {
          model: Song,
          as: 'songObject'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Submission not found'});
    }

    // If an existing song is selected, artists are locked
    if (submission.songId && submission.songObject) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: 'Cannot modify artists when an existing song is selected. Artists are automatically set from song credits.'
      });
    }

    let finalArtistId: number | null = null;

    if (artistId) {
      // Use existing artist
      finalArtistId = parseInt(artistId);
      const artist = await Artist.findByPk(finalArtistId, {transaction});
      if (!artist) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({error: 'Artist not found'});
      }

      // Update existing request if artistRequestId provided
      if (artistRequestId && submission.artistRequests) {
        const existingRequest = submission.artistRequests.find((req: any) => req.id === artistRequestId);
        if (existingRequest) {
          await existingRequest.update({
            artistId: finalArtistId,
            artistName: artist.name,
            isNewRequest: false,
            verificationState: null // Existing artists don't have verification state in request
          }, {transaction});
        } else {
          await safeTransactionRollback(transaction);
          return res.status(404).json({error: 'Artist request not found'});
        }
      } else {
        // Add new artist request
        await LevelSubmissionArtistRequest.create({
          submissionId: submission.id,
          artistId: finalArtistId,
          artistName: artist.name,
          isNewRequest: false,
          verificationState: null // Existing artists don't have verification state in request
        }, {transaction});
      }
    } else if (isNewRequest && artistName) {
      // Update existing request if artistRequestId provided
      if (artistRequestId && submission.artistRequests) {
        const existingRequest = submission.artistRequests.find((req: any) => req.id === artistRequestId);
        if (existingRequest) {
          await existingRequest.update({
            artistName: artistName.trim(),
            isNewRequest: true,
            verificationState: verificationState || null
          }, {transaction});
        } else {
          await safeTransactionRollback(transaction);
          return res.status(404).json({error: 'Artist request not found'});
        }
      } else {
        // Create new artist request
        await LevelSubmissionArtistRequest.create({
          submissionId: submission.id,
          artistName: artistName.trim(),
          isNewRequest: true,
          verificationState: verificationState || null
        }, {transaction});
      }
    }

    // Update submission with first artist for backward compatibility
    const firstRequest = submission.artistRequests?.[0];
    if (firstRequest && firstRequest.artistId) {
      await submission.update({
        artistId: firstRequest.artistId,
        artist: firstRequest.artistName || submission.artist
      }, {transaction});
    }

    await transaction.commit();

    // Fetch updated submission with all associations
    const updatedSubmission = await LevelSubmission.findByPk(req.params.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist',
              attributes: ['id', 'name', 'avatarUrl', 'verificationState', 'genAiStance', 'genAiConditions']
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error changing artist:', error);
    return res.status(500).json({error: 'Failed to change artist'});
  }
  }
);

// Upload evidence images for submission (up to 10)
router.post(
  '/levels/:id/evidence',
  Auth.submissionReviewer(),
  upload.array('evidence', 10),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionEvidence',
    summary: 'Upload evidence',
    description: 'Upload evidence images (up to 10). Body: type (song|artist), requestId?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'multipart: evidence files, type, requestId', schema: { type: 'object' }, required: true },
    responses: { 200: { description: 'Evidences' }, ...standardErrorResponses400500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const {type, requestId} = req.body; // type: 'song' or 'artist'
    const files = req.files as Express.Multer.File[];

    if (!files || files.length === 0) {
      return res.status(400).json({error: 'No files uploaded'});
    }

    if (files.length > 10) {
      return res.status(400).json({error: 'Maximum 10 evidence images allowed'});
    }

    const evidences = await evidenceService.uploadEvidenceImages(
      parseInt(req.params.id),
      files,
      type as 'song' | 'artist',
      requestId ? parseInt(requestId) : null
    );

    return res.json({evidences});
  } catch (error) {
    if (error instanceof CdnError) {
      return respondWithCdnError(res, error);
    }
    const message = error instanceof Error ? error.message : 'Failed to upload evidence';
    const statusCode = message === 'Evidence not found' ? 404 : 500;
    if (statusCode >= 500) logger.error('Error uploading evidence:', error);
    return res.status(statusCode).json({ error: message });
  }
  }
);

// Delete evidence image
router.delete(
  '/levels/:id/evidence/:evidenceId',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'deleteAdminLevelSubmissionEvidence',
    summary: 'Delete evidence',
    description: 'Delete evidence image by id. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec, evidenceId: stringIdParamSpec },
    responses: { 200: { description: 'Evidence deleted' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    await evidenceService.deleteEvidenceImage(parseInt(req.params.evidenceId));
    return res.json({success: true});
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete evidence';
    const statusCode = message === 'Evidence not found' ? 404 : 500;
    if (statusCode >= 500) logger.error('Error deleting evidence:', error);
    return res.status(statusCode).json({ error: message });
  }
  }
);

// Get evidence for submission
router.get(
  '/levels/:id/evidence',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'getAdminLevelSubmissionEvidence',
    summary: 'Get evidence',
    description: 'Get evidence for a level submission. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    responses: { 200: { description: 'Evidence list' }, ...standardErrorResponses500 },
  }),
  async (req: Request, res: Response) => {
  try {
    const evidences = await evidenceService.getEvidenceForSubmission(parseInt(req.params.id));
    return res.json(evidences);
  } catch (error) {
    logger.error('Error fetching evidence:', error);
    return res.status(500).json({error: 'Failed to fetch evidence'});
  }
  }
);

// Assign existing song to submission request
router.put(
  '/levels/:id/assign-song',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionAssignSong',
    summary: 'Assign song to submission',
    description: 'Assign existing song to submission; replaces artist requests with song credits. Body: songId. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'songId', schema: { type: 'object', properties: { songId: { type: 'number' } }, required: ['songId'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { songId } = req.body;

    if (!songId) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({ error: 'Song ID is required' });
    }

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    const song = await Song.findByPk(songId, {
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
      ],
      transaction
    });

    if (!song) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Song not found' });
    }

    // Update or create song request
    if (submission.songRequest) {
      await submission.songRequest.update({
        songId: song.id,
        songName: song.name,
        isNewRequest: false,
      }, { transaction });
    } else {
      await LevelSubmissionSongRequest.create({
        submissionId: submission.id,
        songId: song.id,
        songName: song.name,
        isNewRequest: false,
      }, { transaction });
    }

    // Delete existing artist requests
    await LevelSubmissionArtistRequest.destroy({
      where: { submissionId: submission.id },
      transaction
    });

    // Auto-populate artist requests from song credits
    if (song.credits && song.credits.length > 0) {
      const artistRequests = song.credits.map((credit: any) => ({
        submissionId: submission.id,
        artistId: credit.artist?.id || null,
        artistName: credit.artist?.name || null,
        isNewRequest: false,
        requiresEvidence: false
      })).filter((req: any) => req.artistId !== null);

      if (artistRequests.length > 0) {
        await LevelSubmissionArtistRequest.bulkCreate(artistRequests, { transaction });
      }
    }

    // Update submission
    await submission.update({
      songId: song.id,
      song: song.name
    }, { transaction });

    await transaction.commit();

    // Fetch updated submission with all associations
    const updatedSubmission = await LevelSubmission.findByPk(submission.id, {
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest',
          include: [
            {
              model: Song,
              as: 'song',
              attributes: ['id', 'name', 'verificationState']
            }
          ]
        },
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist',
              attributes: ['id', 'name']
            }
          ]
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
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error assigning song:', error);
    return res.status(500).json({ error: 'Failed to assign song' });
  }
  }
);

// Assign existing artist to submission request (adds to array)
router.put(
  '/levels/:id/assign-artist',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionAssignArtist',
    summary: 'Assign artist to submission',
    description: 'Add existing artist to submission. Body: artistId. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'artistId', schema: { type: 'object', properties: { artistId: { type: 'number' } }, required: ['artistId'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { artistId } = req.body;

    if (!artistId) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({ error: 'Artist ID is required' });
    }

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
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
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // If an existing song is selected, artists are locked and must match song credits
    if (submission.songId && submission.songObject) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: 'Cannot modify artists when an existing song is selected. Artists are automatically set from song credits.'
      });
    }

    const artist = await Artist.findByPk(artistId, { transaction });
    if (!artist) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Artist not found' });
    }

    // Check if artist already exists in requests
    const existingRequest = submission.artistRequests?.find(
      (req: any) => req.artistId === artist.id
    );

    if (existingRequest) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({ error: 'Artist already added to submission' });
    }

    // Add new artist request (existing artist, no verification state needed)
    await LevelSubmissionArtistRequest.create({
      submissionId: submission.id,
      artistId: artist.id,
      artistName: artist.name,
      isNewRequest: false,
      verificationState: null
    }, { transaction });

    // Update submission with first artist for backward compatibility
    if (!submission.artistId) {
      await submission.update({
        artistId: artist.id,
        artist: artist.name
      }, { transaction });
    }

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findByPk(submission.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist',
              attributes: ['id', 'name']
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error assigning artist:', error);
    return res.status(500).json({ error: 'Failed to assign artist' });
  }
  }
);

// Create and assign song in one step
router.post(
  '/levels/:id/songs',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionSongs',
    summary: 'Create and assign song',
    description: 'Create or find song and assign to submission. Body: name, aliases?, songRequestId?, verificationState?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'name, aliases, songRequestId, verificationState', schema: { type: 'object', properties: { name: { type: 'string' }, aliases: { type: 'array', items: { type: 'string' } }, songRequestId: { type: 'number' }, verificationState: { type: 'string', enum: [...SONG_VERIFICATION_STATES] } }, required: ['name'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { name, aliases, songRequestId, verificationState: bodyVerificationState } = req.body;

    if (!name) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({ error: 'Song name is required' });
    }

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest'
        },
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    const verificationStateOmitted =
      bodyVerificationState === undefined ||
      bodyVerificationState === null ||
      (typeof bodyVerificationState === 'string' && bodyVerificationState.trim() === '');

    let verificationState: Song['verificationState'];
    if (!verificationStateOmitted) {
      const parsed = parseSongVerificationState(bodyVerificationState);
      if (!parsed) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({
          error: `Invalid verificationState. Allowed values: ${SONG_VERIFICATION_STATES.join(', ')}`,
        });
      }
      verificationState = parsed;
    } else {
      // Prefer existing song request state, then pending
      verificationState = submission.songRequest?.verificationState ?? 'pending';
    }

    // Create or find song: same title only reuses a row when credit artist set matches submission artists
    const resolvedArtistIds =
      await artistService.resolveArtistIdsFromLevelSubmissionArtistRequests(submission);
    const trimmedName = name.trim();
    let song: Song;
    if (resolvedArtistIds.length > 0) {
      const existingSong = await songService.findSongByNameAndCreditArtistSet(
        trimmedName,
        resolvedArtistIds,
        transaction
      );
      if (existingSong) {
        song = existingSong;
      } else {
        song = await Song.create(
          {
            name: trimmedName,
            verificationState: verificationState,
          },
          { transaction }
        );
      }
    } else {
      const [createdOrFound] = await Song.findOrCreate({
        where: { name: trimmedName },
        defaults: {
          name: trimmedName,
          verificationState: verificationState,
        },
        transaction,
      });
      song = createdOrFound;
    }

    // Create song aliases if provided
    if (aliases && Array.isArray(aliases) && aliases.length > 0) {
      const aliasRecords = aliases.map((alias: string) => ({
        songId: song.id,
        alias: alias.trim(),
      }));

      await SongAlias.bulkCreate(aliasRecords, {
        transaction,
        ignoreDuplicates: true
      });
    }

    // Update song request if exists
    if (songRequestId && submission.songRequest) {
      await submission.songRequest.update({
        songId: song.id,
        songName: song.name,
        isNewRequest: false,
        verificationState: verificationState,
      }, { transaction });
    } else if (!submission.songRequest) {
      // Create new song request if doesn't exist
      await LevelSubmissionSongRequest.create({
        submissionId: submission.id,
        songId: song.id,
        songName: song.name,
        isNewRequest: false,
        verificationState: verificationState,
      }, { transaction });
    }

    // Update submission
    await submission.update({
      songId: song.id,
      song: song.name
    }, { transaction });

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest',
          include: [
            {
              model: Song,
              as: 'song',
              include: [
                {
                  model: SongAlias,
                  as: 'aliases',
                  attributes: ['id', 'alias']
                }
              ]
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error creating and assigning song:', error);
    return res.status(500).json({ error: 'Failed to create and assign song' });
  }
  }
);

// Create and assign artist in one step (adds to array)
router.post(
  '/levels/:id/artists',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionArtists',
    summary: 'Create and assign artist',
    description: 'Create or find artist and add to submission. Body: name, aliases?, artistRequestId?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'name, aliases, artistRequestId', schema: { type: 'object', properties: { name: { type: 'string' }, aliases: { type: 'array', items: { type: 'string' } }, artistRequestId: { type: 'number' } }, required: ['name'] }, required: true },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;
    const { name, aliases, artistRequestId } = req.body;

    if (!name) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({ error: 'Artist name is required' });
    }

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
        },
        {
          model: Song,
          as: 'songObject'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // If an existing song is selected, artists are locked
    if (submission.songId && submission.songObject) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: 'Cannot modify artists when an existing song is selected. Artists are automatically set from song credits.'
      });
    }

    // Create or find artist
    const [artist] = await Artist.findOrCreate({
      where: { name: name.trim() },
      defaults: {
        name: name.trim(),
        verificationState: 'unverified'
      },
      transaction
    });

    // Create artist aliases if provided
    if (aliases && Array.isArray(aliases) && aliases.length > 0) {
      const aliasRecords = aliases.map((alias: string) => ({
        artistId: artist.id,
        alias: alias.trim(),
      }));

      await ArtistAlias.bulkCreate(aliasRecords, {
        transaction,
        ignoreDuplicates: true
      });
    }

    // Check if artist already exists in requests
    const existingRequest = submission.artistRequests?.find(
      (req: any) => req.artistId === artist.id
    );

    if (existingRequest) {
      // Update existing request if artistRequestId matches
      if (artistRequestId && existingRequest.id === artistRequestId) {
        await existingRequest.update({
          artistId: artist.id,
          artistName: artist.name,
          isNewRequest: false,
        }, { transaction });
      } else {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'Artist already added to submission' });
      }
    } else {
      // Create new artist request
      await LevelSubmissionArtistRequest.create({
        submissionId: submission.id,
        artistId: artist.id,
        artistName: artist.name,
        isNewRequest: false,
      }, { transaction });
    }

    // Update submission with first artist for backward compatibility
    if (!submission.artistId) {
      await submission.update({
        artistId: artist.id,
        artist: artist.name
      }, { transaction });
    }

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findByPk(submission.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist',
              attributes: ['id', 'name']
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error creating and assigning artist:', error);
    return res.status(500).json({ error: 'Failed to create and assign artist' });
  }
  }
);

// Add a new song request
router.post(
  '/levels/:id/song-requests',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionSongRequests',
    summary: 'Add song request',
    description: 'Add new song request placeholder to submission. Body: verificationState?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'verificationState', schema: { type: 'object' }, required: false },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // Delete existing song request if exists
    if (submission.songRequest) {
      await submission.songRequest.destroy({ transaction });
    }

    // Create a new song request with placeholder name
    // Default verificationState to pending if not specified
    const { verificationState } = req.body;
    const placeholderName = submission.song || 'New Song';
    await LevelSubmissionSongRequest.create({
      submissionId: parseInt(id),
      songName: placeholderName,
      isNewRequest: true,
      verificationState: verificationState || 'pending'
    }, { transaction });

    // Update submission to clear songId
    await submission.update({
      songId: null,
      songRequestId: null
    }, { transaction });

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionSongRequest,
          as: 'songRequest'
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error creating song request:', error);
    return res.status(500).json({ error: 'Failed to create song request' });
  }
  }
);

// Add a new artist request
router.post(
  '/levels/:id/artist-requests',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'postAdminLevelSubmissionArtistRequests',
    summary: 'Add artist request',
    description: 'Add new artist request placeholder. Body: verificationState?. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'verificationState', schema: { type: 'object' }, required: false },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id } = req.params;

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
        },
        {
          model: Song,
          as: 'songObject'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // If an existing song is selected, artists are locked
    if (submission.songId && submission.songObject) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: 'Cannot add artist requests when an existing song is selected. Artists are automatically set from song credits.'
      });
    }

    // Generate "New Artist N" name based on existing artist requests in this submission
    const existingArtistNames = (submission.artistRequests || []).map((req: any) => req.artistName || '');

    let artistNumber = 1;
    const usedNumbers = new Set<number>();

    existingArtistNames.forEach((name: string) => {
      const match = name.match(/^New Artist (\d+)$/);
      if (match) {
        usedNumbers.add(parseInt(match[1]));
      }
    });

    // Find the first available number
    while (usedNumbers.has(artistNumber)) {
      artistNumber++;
    }

    const placeholderName = `New Artist ${artistNumber}`;
    const { verificationState } = req.body;
    await LevelSubmissionArtistRequest.create({
      submissionId: parseInt(id),
      artistName: placeholderName,
      isNewRequest: true,
      verificationState: verificationState || 'pending'
    }, { transaction });

    // Update submission to clear artistId if no artists remain
    if (!submission.artistRequests || submission.artistRequests.length === 0) {
      await submission.update({
        artistId: null
      }, { transaction });
    }

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findByPk(submission.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests'
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error creating artist request:', error);
    return res.status(500).json({ error: 'Failed to create artist request' });
  }
  }
);

// Delete an artist request
router.delete(
  '/levels/:id/artist-requests/:requestId',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'deleteAdminLevelSubmissionArtistRequest',
    summary: 'Delete artist request',
    description: 'Remove artist request from submission. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec, requestId: stringIdParamSpec },
    responses: { 200: { description: 'Updated submission' }, ...standardErrorResponses },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const { id, requestId } = req.params;

    const submission = await LevelSubmission.findOne({
      where: { id },
      include: [
        {
          model: Song,
          as: 'songObject'
        }
      ],
      transaction
    });

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Submission not found' });
    }

    // If an existing song is selected, artists are locked
    if (submission.songId && submission.songObject) {
      await safeTransactionRollback(transaction);
      return res.status(400).json({
        error: 'Cannot remove artist requests when an existing song is selected. Artists are automatically set from song credits.'
      });
    }

    const artistRequest = await LevelSubmissionArtistRequest.findOne({
      where: {
        id: requestId,
        submissionId: id
      },
      transaction
    });

    if (!artistRequest) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({ error: 'Artist request not found' });
    }

    await artistRequest.destroy({ transaction });

    // Update submission artistId if this was the first artist
    const remainingRequests = await LevelSubmissionArtistRequest.findAll({
      where: { submissionId: id },
      transaction
    });

    if (remainingRequests.length === 0) {
      await submission.update({
        artistId: null
      }, { transaction });
    } else if (submission.artistId === artistRequest.artistId) {
      // Update to first remaining artist
      const firstRequest = remainingRequests[0];
      if (firstRequest.artistId) {
        await submission.update({
          artistId: firstRequest.artistId,
          artist: firstRequest.artistName || submission.artist
        }, { transaction });
      }
    }

    await transaction.commit();

    // Fetch updated submission
    const updatedSubmission = await LevelSubmission.findByPk(submission.id, {
      include: [
        {
          model: LevelSubmissionArtistRequest,
          as: 'artistRequests',
          include: [
            {
              model: Artist,
              as: 'artist',
              attributes: ['id', 'name']
            }
          ]
        }
      ]
    });

    return res.json(updatedSubmission);
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error deleting artist request:', error);
    return res.status(500).json({ error: 'Failed to delete artist request' });
  }
  }
);

// Update suffix field
router.put(
  '/levels/:id/suffix',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionSuffix',
    summary: 'Update submission suffix',
    description: 'Update suffix field. Body: suffix. Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: { description: 'suffix', schema: { type: 'object', properties: { suffix: { type: 'string' } } }, required: true },
    responses: { 200: { description: 'Updated suffix' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
  let transaction: any;
  try {
    transaction = await sequelize.transaction();
    const {suffix} = req.body;
    const submission = await LevelSubmission.findByPk(req.params.id, {transaction});

    if (!submission) {
      await safeTransactionRollback(transaction);
      return res.status(404).json({error: 'Submission not found'});
    }

    // Normalize suffix: trim whitespace, set to null if empty string
    const normalizedSuffix = suffix && typeof suffix === 'string'
      ? suffix.trim() || null
      : null;

    // Update submission
    await submission.update({
      suffix: normalizedSuffix
    }, {transaction});

    await transaction.commit();

    // Return only the updated field for efficient frontend merging
    return res.json({
      suffix: normalizedSuffix
    });
  } catch (error) {
    await safeTransactionRollback(transaction);
    logger.error('Error updating suffix:', error);
    return res.status(500).json({error: 'Failed to update suffix'});
  }
  }
);

// Update video link (moderators fixing malformed embeds)
router.put(
  '/levels/:id/video-link',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionVideoLink',
    summary: 'Update submission video link',
    description: 'Update videoLink on a pending level submission. Body: videoLink (non-empty string). Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'videoLink',
      schema: { type: 'object', properties: { videoLink: { type: 'string' } }, required: ['videoLink'] },
      required: true,
    },
    responses: { 200: { description: 'Updated videoLink' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const raw = req.body?.videoLink;
      const normalized =
        typeof raw === 'string' ? raw.trim() : '';

      if (!normalized) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'videoLink is required' });
      }

      const submission = await LevelSubmission.findByPk(req.params.id, { transaction });
      if (!submission) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Submission not found' });
      }

      if (submission.status !== 'pending') {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'Only pending level submissions can be edited' });
      }

      await submission.update({ videoLink: normalized }, { transaction });
      await transaction.commit();

      return res.json({ videoLink: normalized });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating level submission videoLink:', error);
      return res.status(500).json({ error: 'Failed to update video link' });
    }
  },
);

// Update notes (submitter text staff can edit before approve)
router.put(
  '/levels/:id/notes',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionNotes',
    summary: 'Update submission notes',
    description: 'Update notes on a pending level submission. Body: notes (string, empty clears). Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'notes',
      schema: { type: 'object', properties: { notes: { type: 'string' } } },
      required: true,
    },
    responses: { 200: { description: 'Updated notes' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const submission = await LevelSubmission.findByPk(req.params.id, { transaction });
      if (!submission) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Submission not found' });
      }

      if (submission.status !== 'pending') {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'Only pending level submissions can be edited' });
      }

      const notes = sanitizeNotes(req.body?.notes);
      await submission.update({ notes }, { transaction });
      await transaction.commit();

      return res.json({ notes });
    } catch (error) {
      await safeTransactionRollback(transaction);
      logger.error('Error updating level submission notes:', error);
      return res.status(500).json({ error: 'Failed to update notes' });
    }
  },
);

router.put(
  '/levels/:id/tags',
  Auth.submissionReviewer(),
  ApiDoc({
    operationId: 'putAdminLevelSubmissionTags',
    summary: 'Update requested submission tags',
    description: 'Replace tag ids requested for a pending level submission. Body: tagIds (number[], empty clears). Super admin.',
    tags: ['Admin', 'Submissions'],
    security: ['bearerAuth'],
    params: { id: stringIdParamSpec },
    requestBody: {
      description: 'tagIds',
      schema: {
        type: 'object',
        properties: { tagIds: { type: 'array', items: { type: 'number' } } },
        required: ['tagIds'],
      },
      required: true,
    },
    responses: { 200: { description: 'Updated requested tag ids' }, ...standardErrorResponses404500 },
  }),
  async (req: Request, res: Response) => {
    let transaction: any;
    try {
      transaction = await sequelize.transaction();
      const submission = await LevelSubmission.findByPk(req.params.id, { transaction });
      if (!submission) {
        await safeTransactionRollback(transaction);
        return res.status(404).json({ error: 'Submission not found' });
      }

      if (submission.status !== 'pending') {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'Only pending level submissions can be edited' });
      }

      if (!Array.isArray(req.body?.tagIds)) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: 'tagIds must be an array' });
      }

      const parsed = parseRequestedTagIds(req.body.tagIds);
      if (parsed.error) {
        await safeTransactionRollback(transaction);
        return res.status(400).json({ error: parsed.error });
      }

      await assertRequestedTagIdsExist(parsed.ids, transaction);
      const requestedTagIds = parsed.ids.length > 0 ? parsed.ids : null;
      await submission.update({ requestedTagIds }, { transaction });
      await transaction.commit();

      return res.json({ requestedTagIds: parsed.ids });
    } catch (error) {
      await safeTransactionRollback(transaction);
      if (error instanceof FormError) {
        return res.status(error.code).json({ error: error.message });
      }
      logger.error('Error updating level submission tags:', error);
      return res.status(500).json({ error: 'Failed to update tags' });
    }
  },
);

export default router;
