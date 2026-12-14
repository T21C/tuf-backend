import net from 'node:net';

/**
 * One admission check for every URL that can become a level-zip upload:
 * the link the user typed, each redirect, and a Google Drive confirm URL.
 * DNS and the connection happen later; this only decides whether a URL is
 * allowed to be requested at all.
 */
export type LevelZipFetchRejection = 'invalid' | 'credentials' | 'blocked-host' | 'cdn';

export type LevelZipFetchVerdict =
  | {ok: true; url: URL}
  | {ok: false; reason: LevelZipFetchRejection};

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.google.com',
  'internal',
  'local',
]);

export function levelZipFetchRejectionMessage(reason: LevelZipFetchRejection): string {
  switch (reason) {
    case 'cdn':
      return 'URL must not point to the site CDN';
    case 'blocked-host':
      return 'Download host is not allowed';
    case 'credentials':
      return 'Download URL must not include credentials';
    default:
      return 'Invalid download URL';
  }
}

/** http(s) URL that passes admission when CDN matching is left to the caller. */
export function isValidHttpUrl(url: string): boolean {
  return inspectLevelZipFetchUrl(url, {isCdnUrl: () => false}).ok;
}

export function isGoogleDriveHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'drive.google.com' || host.endsWith('.drive.google.com') || host === 'drive.usercontent.google.com';
}

/**
 * Attachment objects on these hosts are signed and expire quickly.
 * `fixcdn.hyonsu.com` refreshes that signature for the same path.
 */
const DISCORD_ATTACHMENT_CDN_HOSTS = new Set([
  'cdn.discord.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
]);

const HYONSU_FIXCDN_HOST = 'fixcdn.hyonsu.com';

function rewriteDiscordAttachmentCdnUrl(parsed: URL): string | null {
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!DISCORD_ATTACHMENT_CDN_HOSTS.has(host)) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.pathname.startsWith('/attachments/')) return null;

  const rewritten = new URL(parsed.href);
  rewritten.protocol = 'https:';
  rewritten.hostname = HYONSU_FIXCDN_HOST;
  rewritten.port = '';
  rewritten.username = '';
  rewritten.password = '';
  return rewritten.href;
}

/**
 * Drive view links become the direct download URL.
 * Discord attachment CDN links are fetched through the Hyonsu proxy so an
 * expired signature does not fail CDN zip import. Every other URL is unchanged.
 */
export function resolveDirectDownloadUrl(url: string): string {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if (isGoogleDriveHost(parsed.hostname)) {
    const match = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (!match) {
      return trimmed;
    }
    return `https://drive.usercontent.google.com/download?id=${match[1]}`;
  }
  return rewriteDiscordAttachmentCdnUrl(parsed) ?? trimmed;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function inCidr(ip: number, base: number, bits: number): boolean {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (base >>> 0 & mask);
}

const IPV4_BLOCKS: Array<[number, number]> = [
  [ipv4ToInt('0.0.0.0')!, 8],
  [ipv4ToInt('10.0.0.0')!, 8],
  [ipv4ToInt('100.64.0.0')!, 10],
  [ipv4ToInt('127.0.0.0')!, 8],
  [ipv4ToInt('169.254.0.0')!, 16],
  [ipv4ToInt('172.16.0.0')!, 12],
  [ipv4ToInt('192.0.0.0')!, 24],
  [ipv4ToInt('192.0.2.0')!, 24],
  [ipv4ToInt('192.168.0.0')!, 16],
  [ipv4ToInt('198.18.0.0')!, 15],
  [ipv4ToInt('198.51.100.0')!, 24],
  [ipv4ToInt('203.0.113.0')!, 24],
  [ipv4ToInt('224.0.0.0')!, 4],
  [ipv4ToInt('240.0.0.0')!, 4],
];

function isBlockedIpv4Int(ip: number): boolean {
  return IPV4_BLOCKS.some(([base, bits]) => inCidr(ip, base, bits));
}

/**
 * Expand an IPv6 address to 8 groups. Mixed tail (`::ffff:127.0.0.1`) is supported.
 * Unparseable input returns null so callers fail closed.
 */
function expandIpv6(ip: string): number[] | null {
  const raw = ip.toLowerCase();
  if (!raw || raw.includes('%') || raw.includes('/')) return null;

  let head = raw;
  let tail: number[] = [];
  if (raw.includes('.')) {
    const lastColon = raw.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = ipv4ToInt(raw.slice(lastColon + 1));
    if (v4 == null) return null;
    tail = [(v4 >>> 16) & 0xffff, v4 & 0xffff];
    head = raw.slice(0, lastColon);
  }

  const halves = head.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const groups: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };

  const left = parseSide(halves[0] ?? '');
  if (!left) return null;
  if (halves.length === 1) {
    const groups = [...left, ...tail];
    return groups.length === 8 ? groups : null;
  }
  const right = parseSide(halves[1] ?? '');
  if (!right) return null;
  const fill = 8 - (left.length + right.length + tail.length);
  if (fill < 0) return null;
  return [...left, ...Array<number>(fill).fill(0), ...right, ...tail];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;
  const unspecified = groups.every((group) => group === 0);
  const loopback = groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  if (unspecified || loopback) return true;

  // ::ffff:0:0/96 — decide using the embedded IPv4 address.
  if (groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff) {
    return isBlockedIpv4Int(((groups[6] << 16) | groups[7]) >>> 0);
  }
  // 64:ff9b::/96 NAT64. The embedded address is reached through a translator we do not control.
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
    return true;
  }
  // 2002::/16 6to4 — the next 32 bits are an IPv4 address.
  if (groups[0] === 0x2002) {
    return isBlockedIpv4Int(((groups[1] << 16) | groups[2]) >>> 0);
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  if ((groups[0] & 0xffc0) === 0xfec0) return true;
  if ((groups[0] & 0xff00) === 0xff00) return true;
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;
  return false;
}

/** True for loopback, private, link-local, documentation, and other non-public addresses. */
export function isBlockedLevelZipAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const value = ipv4ToInt(ip);
    return value == null || isBlockedIpv4Int(value);
  }
  if (family === 6) return isBlockedIpv6(ip);
  return true;
}

export function isBlockedLevelZipHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (net.isIP(host)) return isBlockedLevelZipAddress(host);
  return false;
}

export function inspectLevelZipFetchUrl(
  raw: string,
  opts: {isCdnUrl: (url: string) => boolean},
): LevelZipFetchVerdict {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return {ok: false, reason: 'invalid'};
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {ok: false, reason: 'invalid'};
  }
  if (url.username || url.password) {
    return {ok: false, reason: 'credentials'};
  }
  try {
    if (url.hostname.endsWith('.')) {
      url.hostname = url.hostname.replace(/\.+$/, '');
    }
  } catch {
    return {ok: false, reason: 'invalid'};
  }
  url.hash = '';
  if (isBlockedLevelZipHostname(url.hostname)) {
    return {ok: false, reason: 'blocked-host'};
  }
  if (opts.isCdnUrl(url.href)) {
    return {ok: false, reason: 'cdn'};
  }
  return {ok: true, url};
}

/** Resolve `Location` against the current hop and run it through the same admission check. */
export function inspectLevelZipRedirect(
  current: string,
  location: string,
  opts: {isCdnUrl: (url: string) => boolean},
): LevelZipFetchVerdict {
  let next: string;
  try {
    next = new URL(location, current).href;
  } catch {
    return {ok: false, reason: 'invalid'};
  }
  return inspectLevelZipFetchUrl(next, opts);
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function hiddenInputValue(html: string, name: string): string | null {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameFirst = new RegExp(`<input[^>]+name=["']${esc}["'][^>]*value=["']([^"']*)["']`, 'i');
  const nameMatch = html.match(nameFirst);
  if (nameMatch?.[1] != null) return decodeHtmlEntities(nameMatch[1]);
  const valueFirst = new RegExp(`<input[^>]+value=["']([^"']*)["'][^>]*name=["']${esc}["']`, 'i');
  const valueMatch = html.match(valueFirst);
  if (valueMatch?.[1] != null) return decodeHtmlEntities(valueMatch[1]);
  return null;
}

/**
 * Parse a Google Drive virus-scan page into the next URL.
 * The caller must run that URL through {@link inspectLevelZipFetchUrl} before fetching it.
 */
export function parseGoogleDriveVirusScanConfirmUrl(html: string): string | null {
  const fullHref = html.match(/href=["'](https:\/\/drive\.usercontent\.google\.com\/download[^"'>\s]+)["']/i);
  if (fullHref?.[1]) {
    try {
      const cleaned = decodeHtmlEntities(fullHref[1]).trim();
      const parsed = new URL(cleaned);
      if (parsed.hostname === 'drive.usercontent.google.com' && parsed.pathname.includes('download')) {
        return parsed.toString();
      }
    } catch {
      /* fall through to the form */
    }
  }

  if (!/id=["']download-form["']/i.test(html) && !/id='download-form'/i.test(html)) {
    return null;
  }

  const formOpen = html.match(/<form[^>]*id=["']download-form["'][^>]*>/i);
  if (!formOpen) return null;

  const formTag = formOpen[0];
  let action = 'https://drive.usercontent.google.com/download';
  const actionMatch = formTag.match(/\baction=["']([^"']+)["']/i);
  if (actionMatch?.[1]) {
    const raw = decodeHtmlEntities(actionMatch[1]).trim();
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      action = raw;
    } else if (raw.startsWith('/')) {
      action = `https://drive.usercontent.google.com${raw}`;
    }
  }

  const id = hiddenInputValue(html, 'id');
  if (!id) return null;

  const confirm = hiddenInputValue(html, 'confirm');
  const uuid = hiddenInputValue(html, 'uuid');
  let at = hiddenInputValue(html, 'at');
  if (!at) {
    const atMatch = html.match(/(?:\?|&)at=([^"&'\s<>]+)/i);
    if (atMatch?.[1]) {
      try {
        at = decodeURIComponent(decodeHtmlEntities(atMatch[1]));
      } catch {
        at = decodeHtmlEntities(atMatch[1]);
      }
    }
  }

  const parsed = new URL(action);
  parsed.searchParams.set('id', id);
  if (confirm) parsed.searchParams.set('confirm', confirm);
  if (uuid) parsed.searchParams.set('uuid', uuid);
  if (at) parsed.searchParams.set('at', at);
  return parsed.toString();
}
