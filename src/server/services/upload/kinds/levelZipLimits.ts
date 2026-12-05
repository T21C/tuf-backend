const GIB = 1024 * 1024 * 1024;

/**
 * Hard cap for level-zip uploads (assembled archive on disk + CDN forward).
 * Real packs can exceed 10 GiB when creators ship large uncompressed WAV/video assets.
 */
export const LEVEL_ZIP_MAX_FILE_SIZE_BYTES = 12 * GIB;

/**
 * Level submissions (new submission and replacing a pending submission zip) assemble
 * through the chunked uploader, then the assembled file is streamed to CDN.
 * 1 GiB is the cap for that path. Level-file replacement on an existing level stays
 * at {@link LEVEL_ZIP_MAX_FILE_SIZE_BYTES}.
 */
export const LEVEL_SUBMISSION_ZIP_MAX_BYTES = GIB;

/**
 * Default transfer ceiling for URL and Workshop imports when the caller does not
 * pass `maxBytes`. Imports stream to disk, then to CDN — they do not buffer the
 * archive in the API process. Submission callers pass {@link LEVEL_SUBMISSION_ZIP_MAX_BYTES};
 * existing-level replacement passes {@link LEVEL_ZIP_MAX_FILE_SIZE_BYTES}.
 */
export const LEVEL_ZIP_IMPORT_MAX_BYTES = LEVEL_SUBMISSION_ZIP_MAX_BYTES;

/** Max simultaneous in-progress level-zip sessions per user (uploading/assembling). */
export const LEVEL_ZIP_MAX_CONCURRENT_SESSIONS = 3;

/**
 * A session only counts toward {@link LEVEL_ZIP_MAX_CONCURRENT_SESSIONS} if its row was touched
 * within this window. Every accepted chunk saves the row, so a live upload stays well inside it;
 * a session the client abandoned (tab closed, /complete never sent) stops blocking new uploads
 * after this long instead of after the 24h session TTL.
 */
export const LEVEL_ZIP_ACTIVE_SESSION_IDLE_MS = 15 * 60 * 1000;
