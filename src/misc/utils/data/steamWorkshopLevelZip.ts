import { randomUUID } from 'crypto';
import axios from 'axios';
import type { Readable } from 'stream';
import {
  asZipUrlDownloadFailure,
  LEVEL_ZIP_IMPORT_MAX_BYTES,
  normalizeZipUrlDownloadError,
  readUrlWithLevelZipPolicy,
  type ZipUrlDownloadProgress,
} from '@/misc/utils/data/levelZipFromUrl.js';
import { logger } from '@/server/services/core/LoggerService.js';

/**
 * Steam Workshop ➔ level zip import for upload-from-url.
 *
 * Main API delegates SteamCMD + packing to `steam-workshop-agent` over HTTP (e.g. Tailscale).
 * Configure `STEAM_WORKSHOP_AGENT_URL`, `STEAM_WORKSHOP_AGENT_SECRET`, optional
 * `STEAM_WORKSHOP_AGENT_TIMEOUT_MS` (default 45 min), optional `STEAM_WORKSHOP_APP_ID`
 * passed through to the agent in the JSON body.
 *
 * The zip body is read as a stream so `onDownloadProgress` reflects Tailscale/HTTP transfer
 * (0–100 when `Content-Length` is present), matching direct cloud URL downloads.
 */

const STEAM_PUBLISHED_FILE_DETAILS_URL =
  'https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/';
const STEAM_E_RESULT_OK = 1;
/** Anonymous GetPublishedFileDetails returns this for some public items as well as real misses. */
const STEAM_E_RESULT_FILE_NOT_FOUND = 9;
const STEAM_PREFLIGHT_TIMEOUT_MS = 10_000;
const COMMUNITY_PAGE_MAX_BYTES = 1_000_000;

/** Published file id as decimal string (may exceed JS safe integer). */
export function parseSteamWorkshopPublishedFileId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  const steamCommunityFile = trimmed.match(/^steam:\/\/url\/CommunityFilePage\/(\d+)\/?$/i);
  if (steamCommunityFile?.[1]) {
    return steamCommunityFile[1];
  }

  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host !== 'steamcommunity.com' && !host.endsWith('.steamcommunity.com')) {
      return null;
    }
    const p = u.pathname.toLowerCase();
    const isFileDetails =
      p.includes('/sharedfiles/filedetails') || p.includes('/workshop/filedetails');
    if (!isFileDetails) {
      return null;
    }
    const id = u.searchParams.get('id');
    if (id && /^\d+$/.test(id)) {
      return id;
    }
  } catch {
    /* not an http(s) URL */
  }

  return null;
}

export type SteamWorkshopDownloadPhase = 'agent';

export type DownloadSteamWorkshopItemToZipBufferOptions = {
  signal?: AbortSignal;
  /** Fires once before the HTTP request is sent (e.g. “waiting for agent”). */
  onPhase?: (phase: SteamWorkshopDownloadPhase) => void | Promise<void>;
  /** Bytes received while reading the agent’s zip response (same shape as direct URL import). */
  onProgress?: (p: ZipUrlDownloadProgress) => void | Promise<void>;
};

function agentTimeoutMs(): number {
  const raw = process.env.STEAM_WORKSHOP_AGENT_TIMEOUT_MS?.trim();
  if (raw) {
    const n = parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0) {
      return n;
    }
  }
  return 45 * 60 * 1000;
}

function expectedWorkshopAppId(): string | null {
  const id = process.env.STEAM_WORKSHOP_APP_ID?.trim();
  if (id && /^\d+$/.test(id)) {
    return id;
  }
  return null;
}

type SteamPublishedFileDetail = {
  publishedfileid?: string;
  result?: number;
  consumer_app_id?: number | string;
  consumer_appid?: number | string;
};

function communityFileDetailsUrl(publishedFileId: string): string {
  return `https://steamcommunity.com/sharedfiles/filedetails/?id=${publishedFileId}`;
}

function isSteamCommunityHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'steamcommunity.com' || host.endsWith('.steamcommunity.com');
}

/** App id from the item's own subscribe/share markup. The hub chrome is not enough. */
function readCommunityWorkshopAppId(html: string, publishedFileId: string): string | null {
  if (!/^\d+$/.test(publishedFileId)) return null;
  const match = html.match(
    new RegExp(
      `(?:SubscribeItem|ShowSharePublishedFilePopup|ShowAddToCollection)\\(\\s*['"]${publishedFileId}['"]\\s*,\\s*['"](\\d+)['"]`,
    ),
  );
  return match?.[1] ?? null;
}

function rejectWorkshopPreflight(
  requestId: string,
  publishedFileId: string,
  fields: Record<string, unknown>,
): never {
  logger.warn('Steam Workshop preflight: rejected, agent will not be called', {
    requestId,
    publishedFileId,
    ...fields,
  });
  throw { error: 'Steam Workshop item not found', code: 404 };
}

/**
 * Result 9 has no consumer app id. The public file page still includes one for a real item
 * (`SubscribeItem('id', 'appId')`) and omits it for a genuine miss.
 * A failed page request does not reject; the caller continues to the agent.
 */
async function communityAppIdForFileNotFoundResult(
  publishedFileId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const body = await readUrlWithLevelZipPolicy(communityFileDetailsUrl(publishedFileId), {
      maxBytes: COMMUNITY_PAGE_MAX_BYTES,
      timeoutMs: STEAM_PREFLIGHT_TIMEOUT_MS,
      signal,
      headers: {
        Accept: 'text/html',
        'User-Agent': 'TUF-Website/workshop-preflight',
      },
      allowHop: (url) => isSteamCommunityHost(url.hostname),
    });
    if (!body.length) return null;
    return readCommunityWorkshopAppId(body.toString('utf8'), publishedFileId);
  } catch (err) {
    const fail = asZipUrlDownloadFailure(err);
    if (fail.code === 499) throw fail;
    // A page we refuse to fetch is not a result. The caller treats a thrown Error
    // as a preflight miss and still asks the agent, which does not follow this URL.
    throw new Error(fail.error);
  }
}

/**
 * Fast existence / app-id check via Steam Web API (no key required).
 * Throws 404 when the item is missing or for the wrong app.
 * Result 9 is confirmed against the public workshop page before rejecting.
 * On Steam API outage / malformed response: logs and returns (caller may still hit the agent).
 */
async function assertSteamWorkshopItemDownloadable(
  publishedFileId: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const body = new URLSearchParams();
    body.set('itemcount', '1');
    body.set('publishedfileids[0]', publishedFileId);

    const res = await axios.post(STEAM_PUBLISHED_FILE_DETAILS_URL, body.toString(), {
      timeout: STEAM_PREFLIGHT_TIMEOUT_MS,
      signal,
      maxRedirects: 0,
      proxy: false,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      validateStatus: () => true,
    });

    if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
      logger.warn('Steam Workshop preflight: unexpected HTTP response', {
        requestId,
        publishedFileId,
        status: res.status,
      });
      return;
    }

    const details = (res.data as { response?: { publishedfiledetails?: SteamPublishedFileDetail[] } })
      ?.response?.publishedfiledetails;
    const detail = Array.isArray(details) ? details[0] : undefined;
    if (!detail || typeof detail !== 'object') {
      logger.warn('Steam Workshop preflight: missing publishedfiledetails', {
        requestId,
        publishedFileId,
      });
      return;
    }

    const expectedApp = expectedWorkshopAppId();
    const consumerRaw = detail.consumer_app_id ?? detail.consumer_appid;
    const consumerAppId =
      consumerRaw != null && String(consumerRaw) !== '' ? String(consumerRaw) : null;

    if (detail.result === STEAM_E_RESULT_FILE_NOT_FOUND) {
      if (expectedApp && consumerAppId != null && consumerAppId !== expectedApp) {
        rejectWorkshopPreflight(requestId, publishedFileId, {
          reason: 'consumer_app_mismatch',
          steamResult: detail.result,
          consumerAppId,
          expectedAppId: expectedApp,
        });
      }
      logger.info('Steam Workshop preflight: result 9, checking community page', {
        requestId,
        publishedFileId,
        expectedAppId: expectedApp,
      });
      const communityAppId = await communityAppIdForFileNotFoundResult(publishedFileId, signal);
      if (!communityAppId) {
        rejectWorkshopPreflight(requestId, publishedFileId, {
          reason: 'steam_result',
          steamResult: detail.result,
          consumerAppId,
          communityAppId: null,
          expectedAppId: expectedApp,
        });
      }
      if (expectedApp && communityAppId !== expectedApp) {
        rejectWorkshopPreflight(requestId, publishedFileId, {
          reason: 'consumer_app_mismatch',
          steamResult: detail.result,
          consumerAppId: communityAppId,
          expectedAppId: expectedApp,
        });
      }
      logger.info('Steam Workshop preflight: passed', {
        requestId,
        publishedFileId,
        steamResult: detail.result,
        consumerAppId: communityAppId,
        expectedAppId: expectedApp,
        source: 'community_page',
      });
      return;
    }

    if (detail.result !== STEAM_E_RESULT_OK) {
      rejectWorkshopPreflight(requestId, publishedFileId, {
        reason: 'steam_result',
        steamResult: detail.result ?? null,
        consumerAppId,
        expectedAppId: expectedApp,
      });
    }

    if (expectedApp && consumerAppId != null && consumerAppId !== expectedApp) {
      rejectWorkshopPreflight(requestId, publishedFileId, {
        reason: 'consumer_app_mismatch',
        steamResult: detail.result ?? null,
        consumerAppId,
        expectedAppId: expectedApp,
      });
    }

    logger.info('Steam Workshop preflight: passed', {
      requestId,
      publishedFileId,
      steamResult: detail.result ?? null,
      consumerAppId,
      expectedAppId: expectedApp,
    });
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'error' in err && 'code' in err) {
      const o = err as { error?: unknown; code?: unknown };
      if (typeof o.error === 'string' && typeof o.code === 'number') {
        throw err;
      }
    }
    if (axios.isAxiosError(err) && err.code === 'ERR_CANCELED') {
      throw { error: 'Steam Workshop download was cancelled', code: 499 };
    }
    logger.warn('Steam Workshop preflight failed; continuing to agent', {
      requestId,
      publishedFileId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function agentBaseUrl(): string | null {
  const u = process.env.STEAM_WORKSHOP_AGENT_URL?.trim().replace(/\/+$/, '');
  return u || null;
}

function parseContentLength(headers: Record<string, unknown>): number {
  const raw = headers['content-length'];
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (s == null || s === '') {
    return 0;
  }
  const n = parseInt(String(s), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function parseAgentErrorBody(data: Buffer): { error: string; code: number } | null {
  try {
    const txt = data.toString('utf8').trim();
    if (!txt || txt.startsWith('PK')) {
      return null;
    }
    const j = JSON.parse(txt) as { error?: unknown; code?: unknown };
    if (typeof j.error === 'string' && typeof j.code === 'number') {
      return { error: j.error, code: j.code };
    }
  } catch {
    /* not JSON */
  }
  return null;
}

async function readStreamToBufferLimit(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let loaded = 0;
  for await (const chunk of stream) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    loaded += b.length;
    chunks.push(b);
    if (loaded >= maxBytes) {
      break;
    }
  }
  return Buffer.concat(chunks);
}

async function readZipStreamWithProgress(
  stream: Readable,
  options: {
    totalHint: number;
    maxBytes: number;
    signal?: AbortSignal;
    onProgress?: (p: ZipUrlDownloadProgress) => void | Promise<void>;
  },
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let loaded = 0;
  let total = options.totalHint;

  const onAbort = () => {
    stream.destroy();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
      throw { error: 'Steam Workshop download was cancelled', code: 499 };
    }
    options.signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    for await (const chunk of stream) {
      if (options.signal?.aborted) {
        throw { error: 'Steam Workshop download was cancelled', code: 499 };
      }
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      loaded += b.length;
      if (loaded > options.maxBytes) {
        throw { error: 'Downloaded workshop zip exceeds maximum allowed size', code: 400 };
      }
      chunks.push(b);
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      await options.onProgress?.({ loaded, total, percent });
    }
  } finally {
    if (options.signal) {
      options.signal.removeEventListener('abort', onAbort);
    }
  }

  const buf = Buffer.concat(chunks);
  if (total === 0 && buf.length > 0) {
    await options.onProgress?.({ loaded: buf.length, total: buf.length, percent: 100 });
  } else if (total > 0 && loaded >= total) {
    await options.onProgress?.({ loaded, total, percent: 100 });
  }

  return buf;
}

/**
 * Ask steam-workshop-agent for a store-mode zip of the workshop item.
 * Archive checks happen in CDN ingest, the same route a chunked upload uses.
 */
export async function downloadSteamWorkshopItemToZipBuffer(
  publishedFileId: string,
  options?: DownloadSteamWorkshopItemToZipBufferOptions,
): Promise<Buffer> {
  if (!/^\d+$/.test(publishedFileId)) {
    throw { error: 'Invalid Steam Workshop item id', code: 400 };
  }

  const requestId = randomUUID();
  logger.info('Steam Workshop download: start', { requestId, publishedFileId });

  await assertSteamWorkshopItemDownloadable(publishedFileId, requestId, options?.signal);

  const base = agentBaseUrl();
  const secret = process.env.STEAM_WORKSHOP_AGENT_SECRET?.trim();
  if (!base || !secret) {
    logger.warn('Steam Workshop download: agent not configured, request not sent', {
      requestId,
      publishedFileId,
      hasUrl: Boolean(base),
      hasSecret: Boolean(secret),
    });
    throw {
      error:
        'Steam Workshop import is not configured (set STEAM_WORKSHOP_AGENT_URL and STEAM_WORKSHOP_AGENT_SECRET on the API server).',
      code: 503,
    };
  }

  const appIdEnv = process.env.STEAM_WORKSHOP_APP_ID?.trim();
  const body: { publishedFileId: string; appId?: string } = { publishedFileId };
  if (appIdEnv && /^\d+$/.test(appIdEnv)) {
    body.appId = appIdEnv;
  }

  await options?.onPhase?.('agent');

  const url = `${base}/v1/workshop/item.zip`;
  logger.info('Steam Workshop download: calling agent', {
    requestId,
    publishedFileId,
    appId: body.appId ?? null,
    agentUrl: url,
  });

  try {
    const res = await axios.post<Readable>(url, body, {
      responseType: 'stream',
      timeout: agentTimeoutMs(),
      maxContentLength: LEVEL_ZIP_IMPORT_MAX_BYTES,
      maxBodyLength: 65536,
      maxRedirects: 0,
      proxy: false,
      signal: options?.signal,
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
        'X-Tuf-Workshop-Request-Id': requestId,
      },
      validateStatus: () => true,
    });

    if (res.status !== 200) {
      const errBuf = await readStreamToBufferLimit(res.data, 65536);
      const parsed = parseAgentErrorBody(errBuf);
      const bodySnippet = errBuf.toString('utf8').trim().slice(0, 500);
      logger.warn('Steam Workshop download: agent returned error', {
        requestId,
        publishedFileId,
        status: res.status,
        agentError: parsed?.error ?? null,
        agentCode: parsed?.code ?? null,
        bodySnippet: bodySnippet || null,
      });
      if (parsed) {
        throw { error: parsed.error, code: parsed.code };
      }
      throw {
        error: `Steam Workshop agent returned HTTP ${res.status}`,
        code: res.status >= 400 && res.status < 600 ? res.status : 502,
      };
    }

    const totalFromHeader = parseContentLength(res.headers as Record<string, unknown>);
    await options?.onProgress?.({ loaded: 0, total: totalFromHeader, percent: 0 });

    const buf = await readZipStreamWithProgress(res.data, {
      totalHint: totalFromHeader,
      maxBytes: LEVEL_ZIP_IMPORT_MAX_BYTES,
      signal: options?.signal,
      onProgress: options?.onProgress,
    });

    if (buf.length === 0) {
      throw { error: 'Steam Workshop agent returned an empty zip', code: 502 };
    }
    if (buf.length > LEVEL_ZIP_IMPORT_MAX_BYTES) {
      throw { error: 'Downloaded workshop zip exceeds maximum allowed size', code: 400 };
    }

    logger.info('Steam Workshop download: agent returned zip', {
      requestId,
      publishedFileId,
      bytes: buf.length,
    });
    return buf;
  } catch (err: unknown) {
    if (axios.isAxiosError(err)) {
      logger.warn('Steam Workshop download: agent request did not complete', {
        requestId,
        publishedFileId,
        agentUrl: url,
        code: err.code ?? null,
        message: err.message,
        reachedAgent: Boolean(err.response),
        status: err.response?.status ?? null,
      });
      if (err.code === 'ERR_CANCELED') {
        throw { error: 'Steam Workshop download was cancelled', code: 499 };
      }
      if (err.code === 'ECONNABORTED') {
        throw { error: 'Steam Workshop agent request timed out', code: 504 };
      }
      if (err.response?.data && typeof (err.response.data as Readable).read === 'function') {
        try {
          const errBuf = await readStreamToBufferLimit(err.response.data as Readable, 65536);
          const parsed = parseAgentErrorBody(errBuf);
          if (parsed) {
            throw { error: parsed.error, code: parsed.code };
          }
        } catch (inner) {
          if (typeof inner === 'object' && inner !== null && 'error' in inner && 'code' in inner) {
            throw inner;
          }
        }
      }
      const msg = err.message || 'Steam Workshop agent request failed';
      throw { error: msg, code: 502 };
    }
    if (typeof err === 'object' && err !== null && 'error' in err && 'code' in err) {
      const o = err as { error?: unknown; code?: unknown };
      if (typeof o.error === 'string' && typeof o.code === 'number') {
        throw err;
      }
    }
    const fail = normalizeZipUrlDownloadError(err);
    throw { error: fail.error, code: fail.code >= 400 && fail.code < 600 ? fail.code : 502 };
  }
}
