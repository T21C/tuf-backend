import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import type { FileFilterCallback } from 'multer';
import type { Request } from 'express';

import { multipartFieldLimits } from '@/config/multerFieldLimits.js';
import { cdnImageMimeFilter } from '@/config/multerMemoryUploads.js';
import { REPORT_EVIDENCE_MAX_FILES } from '@/misc/utils/data/levelRequestValidation.js';
import { WORKSPACE_ROOT } from '@/server/services/core/WorkspaceService.js';

/**
 * Multer destination lives under the shared workspace root so stale evidence
 * files from killed processes are swept at boot. The directory is (re)created
 * lazily per upload because the workspace sweep runs after module import.
 *
 * Filenames are UUID-prefixed so concurrent uploads never clash and malicious
 * originalnames can't stomp each other. `file.originalname` is preserved for
 * downstream consumers (EvidenceService).
 */
export const FORM_UPLOAD_DIR = path.join(WORKSPACE_ROOT, 'form-upload');

const MAX_EVIDENCE_FILES = 10;
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;

const evidenceDiskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(FORM_UPLOAD_DIR, { recursive: true }, (err) => {
      if (err) cb(err, FORM_UPLOAD_DIR);
      else cb(null, FORM_UPLOAD_DIR);
    });
  },
  filename: (_req, file, cb) => {
    cb(null, `${crypto.randomUUID()}-${path.basename(file.originalname)}`);
  },
});

function createDiskEvidenceMulter(
  maxFiles: number,
  fileFilter?: (req: Request, file: Express.Multer.File, cb: FileFilterCallback) => void,
) {
  return multer({
    storage: evidenceDiskStorage,
    limits: multipartFieldLimits({ fileSize: MAX_EVIDENCE_BYTES, files: maxFiles }),
    ...(fileFilter ? { fileFilter } : {}),
  }).array('evidence', maxFiles);
}

export const evidenceMultipart = createDiskEvidenceMulter(MAX_EVIDENCE_FILES);
export const reportEvidenceMultipart = createDiskEvidenceMulter(
  REPORT_EVIDENCE_MAX_FILES,
  cdnImageMimeFilter,
);

export const EVIDENCE_LIMITS = {
  maxFiles: MAX_EVIDENCE_FILES,
  maxBytes: MAX_EVIDENCE_BYTES,
} as const;

/** Silently unlink evidence tempfiles in a finally block. */
export async function cleanupEvidenceTempfiles(files: Express.Multer.File[] | undefined): Promise<void> {
  if (!files || files.length === 0) return;
  await Promise.all(
    files.map(async (f) => {
      if (!f.path) return;
      try {
        await fs.promises.unlink(f.path);
      } catch {
        /* ignore */
      }
    }),
  );
}
