import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {finished} from 'node:stream/promises';
import type {Readable} from 'node:stream';
import axios, {
  type AddressFamily,
  type AxiosResponseHeaders,
  type LookupAddress,
  type RawAxiosResponseHeaders,
} from 'axios';
import {isCdnUrl} from '@/misc/utils/Utility.js';
import {LEVEL_ZIP_IMPORT_MAX_BYTES} from '@/server/services/upload/kinds/levelZipLimits.js';
import {
  inspectLevelZipFetchUrl,
  inspectLevelZipRedirect,
  isBlockedLevelZipAddress,
  isGoogleDriveHost,
  levelZipFetchRejectionMessage,
  parseGoogleDriveVirusScanConfirmUrl,
  resolveDirectDownloadUrl,
} from '@/misc/utils/data/levelZipFetchPolicy.js';

export {LEVEL_ZIP_IMPORT_MAX_BYTES};
export {
  inspectLevelZipFetchUrl,
  inspectLevelZipRedirect,
  isBlockedLevelZipAddress,
  isValidHttpUrl,
  levelZipFetchRejectionMessage,
  parseGoogleDriveVirusScanConfirmUrl,
  resolveDirectDownloadUrl,
} from '@/misc/utils/data/levelZipFetchPolicy.js';

/**
 * One reader for every user-supplied level-zip URL.
 * Each hop (the original link, a redirect, a Drive confirm URL) is admitted by
 * {@link inspectLevelZipFetchUrl}, resolved, and connected only to those addresses.
 * Zip bodies are written to a caller-supplied path (not buffered). HTML hops
 * (Drive interstitial) are capped and peeked. Archive checks happen in CDN ingest.
 */

const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_HOPS = 8;
const HTML_PEEK_BYTES = 4096;
const HTML_HOP_MAX_BYTES = 1_000_000;

const DOWNLOAD_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
};

const CDN_ADMISSION = {isCdnUrl};

/** Structured error for API responses (not logged as raw Axios dumps). */
export type ZipUrlDownloadFailure = {error: string; code: number};

export function asZipUrlDownloadFailure(err: unknown): ZipUrlDownloadFailure {
  if (isZipUrlDownloadFailure(err)) return err;
  return normalizeZipUrlDownloadError(err);
}

function isZipUrlDownloadFailure(err: unknown): err is ZipUrlDownloadFailure {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as {error?: unknown; code?: unknown};
  return typeof record.error === 'string' && typeof record.code === 'number' && record.code >= 400 && record.code < 600;
}

export function normalizeZipUrlDownloadError(err: unknown): ZipUrlDownloadFailure {
  if (isZipUrlDownloadFailure(err)) return err;

  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (typeof status === 'number' && status >= 400) {
      return httpStatusFailure(status);
    }

    const code = err.code;
    if (code === 'ERR_CANCELED') {
      return {error: 'Download was cancelled', code: 499};
    }
    if (code === 'ERR_BAD_RESPONSE' && /maxContentLength|maxBodyLength/i.test(err.message || '')) {
      return {error: 'Downloaded file exceeds maximum allowed size', code: 400};
    }
    if (code === 'ECONNABORTED' || err.message?.toLowerCase().includes('timeout')) {
      return {error: 'Download timed out before completing.', code: 408};
    }
    if (code === 'ENOTFOUND') {
      return {error: 'Could not resolve download host (DNS).', code: 400};
    }
    return {error: 'Connection to download host failed.', code: 502};
  }

  return {error: 'Download failed.', code: 502};
}

function httpStatusFailure(status: number): ZipUrlDownloadFailure {
  if (status === 404) {
    return {
      error: 'Remote file not found (404). The link may be wrong or the file was removed.',
      code: 404,
    };
  }
  if (status === 403) {
    return {
      error: 'Remote host refused download (403). It may require sign-in or block automated access.',
      code: 403,
    };
  }
  if (status === 401) {
    return {error: 'Remote host requires authentication (401).', code: 401};
  }
  if (status >= 400 && status < 500) {
    return {error: `Download failed (HTTP ${status}).`, code: status};
  }
  if (status >= 500) {
    return {error: `Remote server error (HTTP ${status}).`, code: 502};
  }
  return {error: `Download failed (HTTP ${status}).`, code: 502};
}

function bodySample(buf: Buffer): string {
  return buf.subarray(0, Math.min(4096, buf.length)).toString('utf8').trimStart();
}

/** Markup only. A zip can contain the letters "Google Drive" without being an HTML page. */
function bodyLooksLikeMarkup(buf: Buffer): boolean {
  const sample = bodySample(buf).toLowerCase();
  return sample.startsWith('<!') || sample.startsWith('<html') || sample.startsWith('<head') || sample.startsWith('<body');
}

function bodyLooksLikeDriveInterstitial(buf: Buffer): boolean {
  const sample = bodySample(buf);
  return (
    bodyLooksLikeMarkup(buf) ||
    sample.includes('uc-warning-caption') ||
    sample.includes('id="download-form"') ||
    sample.includes("id='download-form'")
  );
}

export type ZipUrlDownloadProgress = {
  loaded: number;
  total: number;
  /** 0–100 when Content-Length is known; 0 while unknown. */
  percent: number;
};

export type DownloadZipFromUrlOptions = {
  /** Fires during transfer (axios onDownloadProgress). */
  onProgress?: (p: ZipUrlDownloadProgress) => void | Promise<void>;
  /** Optional abort signal (axios cancel). */
  signal?: AbortSignal;
  /** Override {@link LEVEL_ZIP_IMPORT_MAX_BYTES} for this download. */
  maxBytes?: number;
};

export type LevelZipFileDownload = {
  path: string;
  bytes: number;
};

export type LevelZipPolicyReadOptions = DownloadZipFromUrlOptions & {
  maxBytes?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Extra gate applied to every hop after the shared admission check. */
  allowHop?: (url: URL) => boolean;
  /**
   * Return the next URL to walk (Google Drive confirm page).
   * Return null to accept this body as the result.
   */
  nextFromBody?: (url: URL, body: Buffer) => string | null;
};

function admitLevelZipUrl(raw: string): URL {
  const verdict = inspectLevelZipFetchUrl(raw, CDN_ADMISSION);
  if (!verdict.ok) {
    throw {error: levelZipFetchRejectionMessage(verdict.reason), code: 400};
  }
  return verdict.url;
}

async function pinnedAddresses(hostname: string): Promise<string[]> {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (net.isIP(host)) {
    if (isBlockedLevelZipAddress(host)) {
      throw {error: levelZipFetchRejectionMessage('blocked-host'), code: 400};
    }
    return [host];
  }

  let records: Array<{address: string}>;
  try {
    records = await dns.promises.lookup(host, {all: true, verbatim: true});
  } catch {
    throw {error: 'Could not resolve download host (DNS).', code: 400};
  }
  if (!records.length) {
    throw {error: 'Could not resolve download host (DNS).', code: 400};
  }
  if (records.some((record) => isBlockedLevelZipAddress(record.address))) {
    throw {error: levelZipFetchRejectionMessage('blocked-host'), code: 400};
  }
  return records.map((record) => record.address);
}

function pinnedLookup(addresses: readonly string[]) {
  const entries = addresses.map((address) => ({
    address,
    family: (net.isIP(address) === 6 ? 6 : 4) as AddressFamily,
  }));
  return (
    _hostname: string,
    options: object,
    cb: (err: Error | null, address: LookupAddress | LookupAddress[], family?: AddressFamily) => void,
  ) => {
    if (options && (options as {all?: boolean}).all) {
      cb(null, entries);
      return;
    }
    cb(null, entries[0].address, entries[0].family);
  };
}

function headerValue(headers: RawAxiosResponseHeaders | AxiosResponseHeaders, name: string): string | null {
  const raw = typeof headers.get === 'function' ? headers.get(name) : (headers as Record<string, unknown>)[name];
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return typeof raw === 'string' ? raw : null;
}

function contentLength(headers: RawAxiosResponseHeaders | AxiosResponseHeaders): number {
  const raw = headerValue(headers, 'content-length');
  if (!raw) return 0;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function destroyStream(stream: Readable | undefined): void {
  if (!stream || typeof stream.destroy !== 'function') return;
  stream.on('error', () => undefined);
  if (!stream.destroyed) stream.destroy();
}

function writeStreamChunk(out: fs.WriteStream, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (out.destroyed || out.errored) {
      reject(out.errored ?? new Error('Download write stream closed'));
      return;
    }
    const onError = (err: Error) => {
      out.off('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      out.off('error', onError);
      resolve();
    };
    out.once('error', onError);
    const ok = out.write(chunk);
    if (ok) {
      out.off('error', onError);
      resolve();
    } else {
      out.once('drain', onDrain);
    }
  });
}

/**
 * Write an HTTP body to `destPath` with a hard byte cap. Optional HTML peek:
 * generic markup is rejected immediately; Drive interstitials are capped at 1 MiB.
 */
export async function pipeLimitedStreamToFile(
  stream: Readable,
  destPath: string,
  options: {
    maxBytes: number;
    totalHint?: number;
    signal?: AbortSignal;
    onProgress?: DownloadZipFromUrlOptions['onProgress'];
    htmlPeek?: 'reject' | 'cap' | 'ignore';
    cancelledMessage?: string;
  },
): Promise<{bytes: number}> {
  await fs.promises.mkdir(path.dirname(destPath), {recursive: true});
  const out = fs.createWriteStream(destPath);
  let loaded = 0;
  let maxBytes = options.maxBytes;
  const peekChunks: Buffer[] = [];
  let peekLen = 0;
  let inspected = false;
  const totalHint = options.totalHint ?? 0;
  const htmlPeek = options.htmlPeek ?? 'ignore';
  const cancelled: ZipUrlDownloadFailure = {
    error: options.cancelledMessage ?? 'Download was cancelled',
    code: 499,
  };

  const onAbort = () => {
    stream.destroy();
    out.destroy();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
      await fs.promises.unlink(destPath).catch(() => undefined);
      throw cancelled;
    }
    options.signal.addEventListener('abort', onAbort, {once: true});
  }

  const inspectPeek = (head: Buffer) => {
    if (inspected || htmlPeek === 'ignore') {
      inspected = true;
      return;
    }
    inspected = true;
    if (!bodyLooksLikeMarkup(head)) return;
    if (htmlPeek === 'cap') {
      maxBytes = Math.min(maxBytes, HTML_HOP_MAX_BYTES);
      return;
    }
    throw {
      error: 'Download URL returned HTML instead of a zip file (unexpected interstitial or login page).',
      code: 400,
    };
  };

  try {
    for await (const chunk of stream) {
      if (options.signal?.aborted) throw cancelled;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      loaded += bytes.length;
      if (!inspected) {
        if (peekLen < HTML_PEEK_BYTES) {
          peekChunks.push(bytes);
          peekLen += bytes.length;
        }
        if (peekLen >= HTML_PEEK_BYTES) {
          inspectPeek(Buffer.concat(peekChunks).subarray(0, HTML_PEEK_BYTES));
        }
      }
      if (loaded > maxBytes) {
        stream.destroy();
        throw {error: 'Downloaded file exceeds maximum allowed size', code: 400};
      }
      await writeStreamChunk(out, bytes);
      const total = totalHint > 0 ? totalHint : 0;
      const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      await options.onProgress?.({loaded, total, percent});
    }
    if (!inspected) {
      inspectPeek(Buffer.concat(peekChunks));
    }
    if (loaded > maxBytes) {
      throw {error: 'Downloaded file exceeds maximum allowed size', code: 400};
    }
    if (!out.destroyed) {
      out.end();
      await finished(out);
    }
    return {bytes: loaded};
  } catch (err) {
    out.destroy();
    await fs.promises.unlink(destPath).catch(() => undefined);
    if (isZipUrlDownloadFailure(err)) throw err;
    if (options.signal?.aborted) throw cancelled;
    throw err;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}

async function readBody(
  stream: Readable,
  maxBytes: number,
  totalHint: number,
  onProgress: DownloadZipFromUrlOptions['onProgress'],
  signal: AbortSignal | undefined,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let loaded = 0;
  for await (const chunk of stream) {
    if (signal?.aborted) {
      stream.destroy();
      throw {error: 'Download was cancelled', code: 499};
    }
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    loaded += bytes.length;
    if (loaded > maxBytes) {
      stream.destroy();
      throw {error: 'Downloaded file exceeds maximum allowed size', code: 400};
    }
    chunks.push(bytes);
    const total = totalHint > 0 ? totalHint : 0;
    const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
    await onProgress?.({loaded, total, percent});
  }
  return Buffer.concat(chunks);
}

type HopResponse = {status: number; location: string | null; body: Buffer};

async function requestHop(
  url: string,
  addresses: readonly string[],
  options: {
    maxBytes: number;
    timeoutMs: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
    onProgress?: DownloadZipFromUrlOptions['onProgress'];
  },
): Promise<HopResponse> {
  const httpAgent = new http.Agent({keepAlive: false});
  const httpsAgent = new https.Agent({keepAlive: false});
  let stream: Readable | undefined;
  try {
    const response = await axios.get<Readable>(url, {
      responseType: 'stream',
      timeout: options.timeoutMs,
      maxContentLength: options.maxBytes,
      maxBodyLength: options.maxBytes,
      maxRedirects: 0,
      proxy: false,
      validateStatus: () => true,
      headers: options.headers,
      signal: options.signal,
      httpAgent,
      httpsAgent,
      lookup: pinnedLookup(addresses),
    });
    stream = response.data;
    const status = response.status;
    const location = headerValue(response.headers, 'location');
    if (status !== 200) {
      return {status, location, body: Buffer.alloc(0)};
    }
    const advertised = contentLength(response.headers);
    if (advertised > options.maxBytes) {
      throw {error: 'Downloaded file exceeds maximum allowed size', code: 400};
    }
    const body = await readBody(stream, options.maxBytes, advertised, options.onProgress, options.signal);
    return {status, location, body};
  } catch (err) {
    if (isZipUrlDownloadFailure(err)) throw err;
    throw normalizeZipUrlDownloadError(err);
  } finally {
    destroyStream(stream);
    httpAgent.destroy();
    httpsAgent.destroy();
  }
}

type HopFileResponse = {status: number; location: string | null; bytes: number};

async function requestHopToFile(
  url: string,
  addresses: readonly string[],
  destPath: string,
  options: {
    maxBytes: number;
    timeoutMs: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
    onProgress?: DownloadZipFromUrlOptions['onProgress'];
    htmlPeek: 'reject' | 'cap' | 'ignore';
  },
): Promise<HopFileResponse> {
  const httpAgent = new http.Agent({keepAlive: false});
  const httpsAgent = new https.Agent({keepAlive: false});
  let stream: Readable | undefined;
  try {
    const response = await axios.get<Readable>(url, {
      responseType: 'stream',
      timeout: options.timeoutMs,
      maxContentLength: options.maxBytes,
      maxBodyLength: options.maxBytes,
      maxRedirects: 0,
      proxy: false,
      validateStatus: () => true,
      headers: options.headers,
      signal: options.signal,
      httpAgent,
      httpsAgent,
      lookup: pinnedLookup(addresses),
    });
    stream = response.data;
    const status = response.status;
    const location = headerValue(response.headers, 'location');
    if (status !== 200) {
      return {status, location, bytes: 0};
    }
    const advertised = contentLength(response.headers);
    if (advertised > options.maxBytes) {
      throw {error: 'Downloaded file exceeds maximum allowed size', code: 400};
    }
    await fs.promises.unlink(destPath).catch(() => undefined);
    const written = await pipeLimitedStreamToFile(stream, destPath, {
      maxBytes: options.maxBytes,
      totalHint: advertised,
      signal: options.signal,
      onProgress: options.onProgress,
      htmlPeek: options.htmlPeek,
    });
    return {status, location, bytes: written.bytes};
  } catch (err) {
    if (isZipUrlDownloadFailure(err)) throw err;
    throw normalizeZipUrlDownloadError(err);
  } finally {
    destroyStream(stream);
    httpAgent.destroy();
    httpsAgent.destroy();
  }
}

/**
 * Fetch `rawUrl`, following redirects ourselves. Every hop uses the same admission check
 * and a DNS result that was already rejected if any address was non-public.
 */
export async function readUrlWithLevelZipPolicy(
  rawUrl: string,
  options?: LevelZipPolicyReadOptions,
): Promise<Buffer> {
  const maxBytes = options?.maxBytes ?? LEVEL_ZIP_IMPORT_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  let current = rawUrl.trim();
  const visited = new Set<string>();

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const target = admitLevelZipUrl(current);
    if (options?.allowHop && !options.allowHop(target)) {
      throw {error: levelZipFetchRejectionMessage('blocked-host'), code: 400};
    }
    if (visited.has(target.href)) {
      throw {error: 'Download URL redirected too many times.', code: 400};
    }
    visited.add(target.href);

    const addresses = await pinnedAddresses(target.hostname);
    const response = await requestHop(target.href, addresses, {
      maxBytes,
      timeoutMs,
      signal: options?.signal,
      headers: options?.headers,
      onProgress: options?.onProgress,
    });

    if (response.status >= 300 && response.status < 400) {
      if (!response.location) {
        throw {error: 'Download URL redirected without a destination.', code: 502};
      }
      const next = inspectLevelZipRedirect(target.href, response.location, CDN_ADMISSION);
      if (!next.ok) {
        throw {error: levelZipFetchRejectionMessage(next.reason), code: 400};
      }
      current = next.url.href;
      continue;
    }

    if (response.status !== 200) {
      throw httpStatusFailure(response.status);
    }

    const follow = options?.nextFromBody?.(target, response.body) ?? null;
    if (follow) {
      current = follow;
      continue;
    }
    return response.body;
  }

  throw {error: 'Download URL redirected too many times.', code: 400};
}

/**
 * Same hop walker as {@link readUrlWithLevelZipPolicy}, but each 200 body is
 * streamed to `destPath` instead of concatenated in memory.
 */
export async function readUrlWithLevelZipPolicyToFile(
  rawUrl: string,
  destPath: string,
  options?: LevelZipPolicyReadOptions & {htmlPeek?: 'reject' | 'cap' | 'ignore'},
): Promise<LevelZipFileDownload> {
  const maxBytes = options?.maxBytes ?? LEVEL_ZIP_IMPORT_MAX_BYTES;
  const timeoutMs = options?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  let current = rawUrl.trim();
  const visited = new Set<string>();

  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const target = admitLevelZipUrl(current);
    if (options?.allowHop && !options.allowHop(target)) {
      throw {error: levelZipFetchRejectionMessage('blocked-host'), code: 400};
    }
    if (visited.has(target.href)) {
      throw {error: 'Download URL redirected too many times.', code: 400};
    }
    visited.add(target.href);

    const addresses = await pinnedAddresses(target.hostname);
    const htmlPeek =
      options?.htmlPeek ?? (isGoogleDriveHost(target.hostname) ? 'cap' : 'reject');
    const response = await requestHopToFile(target.href, addresses, destPath, {
      maxBytes,
      timeoutMs,
      signal: options?.signal,
      headers: options?.headers,
      onProgress: options?.onProgress,
      htmlPeek,
    });

    if (response.status >= 300 && response.status < 400) {
      if (!response.location) {
        throw {error: 'Download URL redirected without a destination.', code: 502};
      }
      const next = inspectLevelZipRedirect(target.href, response.location, CDN_ADMISSION);
      if (!next.ok) {
        throw {error: levelZipFetchRejectionMessage(next.reason), code: 400};
      }
      current = next.url.href;
      continue;
    }

    if (response.status !== 200) {
      throw httpStatusFailure(response.status);
    }

    const follow = options?.nextFromBody
      ? options.nextFromBody(target, await readFileHead(destPath, HTML_HOP_MAX_BYTES))
      : null;
    if (follow) {
      await fs.promises.unlink(destPath).catch(() => undefined);
      current = follow;
      continue;
    }
    if (response.bytes === 0) {
      await fs.promises.unlink(destPath).catch(() => undefined);
      throw {error: 'Downloaded file is empty', code: 400};
    }
    return {path: destPath, bytes: response.bytes};
  }

  throw {error: 'Download URL redirected too many times.', code: 400};
}

async function readFileHead(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const size = Math.min(stat.size, maxBytes);
    if (size <= 0) return Buffer.alloc(0);
    const buf = Buffer.alloc(size);
    const {bytesRead} = await handle.read(buf, 0, size, 0);
    return bytesRead === size ? buf : buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function downloadZipFromUrlToFile(
  url: string,
  destPath: string,
  options?: DownloadZipFromUrlOptions,
): Promise<LevelZipFileDownload> {
  const downloaded = await readUrlWithLevelZipPolicyToFile(resolveDirectDownloadUrl(url), destPath, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    maxBytes: options?.maxBytes,
    headers: DOWNLOAD_HEADERS,
    nextFromBody(target, body) {
      if (isGoogleDriveHost(target.hostname) && bodyLooksLikeDriveInterstitial(body)) {
        const confirmUrl = parseGoogleDriveVirusScanConfirmUrl(body.toString('utf8'));
        if (!confirmUrl) {
          throw {
            error:
              'Link leads to a Google Drive page that could not be parsed. Open the link in a browser or use a direct /uc?export=download style URL.',
            code: 400,
          };
        }
        return confirmUrl;
      }
      if (bodyLooksLikeMarkup(body)) {
        throw {
          error: 'Download URL returned HTML instead of a zip file (unexpected interstitial or login page).',
          code: 400,
        };
      }
      return null;
    },
  });

  const head = await readFileHead(downloaded.path, HTML_PEEK_BYTES);
  if (bodyLooksLikeMarkup(head)) {
    await fs.promises.unlink(downloaded.path).catch(() => undefined);
    throw {
      error: 'Download URL returned HTML instead of a zip file (unexpected interstitial or login page).',
      code: 400,
    };
  }
  return downloaded;
}
