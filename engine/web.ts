import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Source } from '../contract.ts';

export const DEFAULT_MONTHLY_CREDIT_CAP = 700;
export const SEARCH_RESULT_LIMIT = 5;
/** Web and news results are asked for together, at no extra cost, so one search can yield more than five pages. */
export const MERGED_RESULT_LIMIT = 8;
export const DEFAULT_BASE_URL = 'https://api.firecrawl.dev/v2';
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_SEARCH_RESERVE_CREDITS = 2;
export const DEFAULT_SCRAPE_RESERVE_CREDITS = 1;
export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_MARKDOWN_CHARS = 200_000;
const MAX_URL_LENGTH = 2048;
const MAX_QUERY_LENGTH = 500;

export type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export type WebErrorCode =
  | 'INVALID_INPUT'
  | 'UNSAFE_URL'
  | 'MISSING_API_KEY'
  | 'CREDIT_CAP_EXCEEDED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'AUTH_ERROR'
  | 'API_ERROR'
  | 'INVALID_RESPONSE'
  | 'EMPTY_CONTENT';

export class WebError extends Error {
  readonly code: WebErrorCode;
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    code: WebErrorCode,
    message: string,
    options?: { status?: number; retryable?: boolean; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'WebError';
    this.code = code;
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
  }
}

export type WebOptions = {
  baseUrl?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxCredits?: number;
  searchReserveCredits?: number;
  scrapeReserveCredits?: number;
  maxResponseBytes?: number;
  maxMarkdownChars?: number;
  allowPrivateHosts?: boolean;
};

export type CachedEntry = Source & {
  description: string;
  markdown: string | null;
  publishedDate: string;
  cachedPage: boolean;
};

export type ListedSource = Source & {
  description: string;
  hasMarkdown: boolean;
};

export type ListSourcesFilter = {
  query?: string;
  hasMarkdown?: boolean;
  withDateOnly?: boolean;
  limit?: number;
};

export type CacheSearchHit = Source & {
  description: string;
  snippet: string;
  hasMarkdown: boolean;
  score: number;
  matchedQueries: string[];
};

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'si',
  'igshid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  'vero_id',
  'yclid',
]);

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const DATE_METADATA_KEYS = [
  'publishedTime',
  'publishedDate',
  'published_date',
  'published_time',
  'datePublished',
  'article:published_time',
  'articlePublishedTime',
  'og:published_time',
  'publish_date',
  'pubdate',
  'dc.date',
  'dc.date.issued',
  'dcDate',
  'parsely-pub-date',
  'sailthru.date',
  'date',
  'created_at',
  'citation_date',
  'citation_publication_date',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function validateMonth(month: string): {
  year: number;
  month: number;
  start: string;
  end: string;
} {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new WebError(
      'INVALID_INPUT',
      `Invalid month "${String(month)}": expected YYYY-MM format (e.g. 2026-03).`,
    );
  }
  const year = Number(month.slice(0, 4));
  const monthNum = Number(month.slice(5, 7));
  if (year < 1970 || year > 2100) {
    throw new WebError('INVALID_INPUT', `Month year out of supported range: "${month}".`);
  }
  const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  return {
    year,
    month: monthNum,
    start: `${year}-${pad2(monthNum)}-01`,
    end: `${year}-${pad2(monthNum)}-${pad2(lastDay)}`,
  };
}

export function buildFirecrawlTbs(month: string): string {
  const { year, month: monthNum, end } = validateMonth(month);
  const lastDay = Number(end.slice(8, 10));
  return `cdr:1,cd_min:${monthNum}/1/${year},cd_max:${monthNum}/${lastDay}/${year}`;
}

export function parseAndNormalizeDate(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const raw = value.trim();
  if (raw.length === 0 || raw.length > 100) {
    return null;
  }

  // 1. Strict YYYY-MM-DD, YYYY/MM/DD, or YYYY年M月D日 (date-only)
  const isoDateOnly = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  if (isoDateOnly) {
    const year = Number(isoDateOnly[1]);
    const month = Number(isoDateOnly[2]);
    const day = Number(isoDateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  const cjkDateOnly = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(raw);
  if (cjkDateOnly) {
    const year = Number(cjkDateOnly[1]);
    const month = Number(cjkDateOnly[2]);
    const day = Number(cjkDateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    return `${year}-${pad2(month)}-${pad2(day)}`;
  }

  // 2. ISO 8601 timestamp: YYYY-MM-DD[T ]HH:MM(:SS(.sss)?)?(Z|[+-]HH:?MM)?
  const isoTimestamp =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      raw,
    );
  if (isoTimestamp) {
    const year = Number(isoTimestamp[1]);
    const month = Number(isoTimestamp[2]);
    const day = Number(isoTimestamp[3]);
    const hour = Number(isoTimestamp[4]);
    const minute = Number(isoTimestamp[5]);
    const second = isoTimestamp[6] !== undefined ? Number(isoTimestamp[6]) : 0;
    const tz = isoTimestamp[7];
    if (
      !isValidCalendarDate(year, month, day) ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    if (!tz) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    const normalizedTz =
      tz.toUpperCase() === 'Z'
        ? 'Z'
        : tz.includes(':')
          ? tz
          : `${tz.slice(0, 3)}:${tz.slice(3)}`;
    const parsed = Date.parse(
      `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${normalizedTz}`,
    );
    if (!Number.isFinite(parsed)) {
      return null;
    }
    const dt = new Date(parsed);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  // 3. Named month formats: "March 15, 2026" / "Mar 15 2026"
  const monthFirst = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i.exec(raw);
  if (monthFirst) {
    const month = MONTH_NAMES[monthFirst[1].toLowerCase()];
    const day = Number(monthFirst[2]);
    const year = Number(monthFirst[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return null;
  }

  // 4. Day-first named month: "15 March 2026" / "15 Mar, 2026"
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/i.exec(raw);
  if (dayFirst) {
    const day = Number(dayFirst[1]);
    const month = MONTH_NAMES[dayFirst[2].toLowerCase()];
    const year = Number(dayFirst[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return null;
  }

  // 5. RFC 2822 / HTTP date: "Sun, 15 Mar 2026 10:00:00 GMT"
  const rfc2822 =
    /^(?:[A-Za-z]{3},\s+)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?\s+(GMT|UTC|[+-]\d{4})$/i.exec(
      raw,
    );
  if (rfc2822) {
    const day = Number(rfc2822[1]);
    const month = MONTH_NAMES[rfc2822[2].toLowerCase()];
    const year = Number(rfc2822[3]);
    const hour = Number(rfc2822[4]);
    const minute = Number(rfc2822[5]);
    const second = rfc2822[6] !== undefined ? Number(rfc2822[6]) : 0;
    if (
      !month ||
      !isValidCalendarDate(year, month, day) ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) {
      return null;
    }
    const dt = new Date(parsed);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  return null;
}

export function isDateInMonth(date: string, month: string): boolean {
  const normalized = parseAndNormalizeDate(date);
  if (!normalized) {
    return false;
  }
  const bounds = validateMonth(month);
  return normalized >= bounds.start && normalized <= bounds.end;
}

function isPrivateOrReservedIpv4(host: string): boolean {
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!parts) {
    return false;
  }
  const octets = [Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4])];
  if (octets.some((n) => n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(rawHost: string): boolean {
  const host = rawHost.toLowerCase();
  if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:0' || host === '0:0:0:0:0:0:0:1') {
    return true;
  }
  // IPv4-mapped IPv6 dotted: ::ffff:127.0.0.1
  const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (mappedDotted) {
    return isPrivateOrReservedIpv4(mappedDotted[1]);
  }
  // IPv4-mapped IPv6 hex (WHATWG URL normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1)
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateOrReservedIpv4(ipv4);
  }
  // Unique local fc00::/7
  if (/^f[cd][0-9a-f]{0,2}:/.test(host)) {
    return true;
  }
  // Link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/.test(host)) {
    return true;
  }
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{2}:/.test(host)) {
    return true;
  }
  return false;
}

function assertSafeHostname(hostname: string, allowPrivateHosts: boolean): void {
  const bare = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1).toLowerCase()
    : hostname.toLowerCase();

  if (!bare) {
    throw new WebError('UNSAFE_URL', 'URL hostname is empty.');
  }
  if (allowPrivateHosts) {
    return;
  }
  if (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.local') ||
    bare.endsWith('.internal') ||
    bare.endsWith('.home.arpa')
  ) {
    throw new WebError('UNSAFE_URL', `Blocked private or local hostname: "${bare}".`);
  }
  if (bare.includes(':')) {
    if (isPrivateOrReservedIpv6(bare)) {
      throw new WebError('UNSAFE_URL', `Blocked private or reserved IPv6 address: "${bare}".`);
    }
    return;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(bare)) {
    if (isPrivateOrReservedIpv4(bare)) {
      throw new WebError('UNSAFE_URL', `Blocked private or reserved IPv4 address: "${bare}".`);
    }
    return;
  }
  if (!bare.includes('.')) {
    throw new WebError('UNSAFE_URL', `Blocked single-label internal hostname: "${bare}".`);
  }
}

export function validateAndCanonicalizeUrl(
  rawUrl: string,
  allowPrivateHosts = false,
): string {
  if (typeof rawUrl !== 'string') {
    throw new WebError('INVALID_INPUT', 'URL must be a string.');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH) {
    throw new WebError(
      'INVALID_INPUT',
      `URL must be between 1 and ${MAX_URL_LENGTH} characters.`,
    );
  }
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw new WebError('UNSAFE_URL', 'URL contains control characters or whitespace.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new WebError('INVALID_INPUT', `Invalid URL: "${trimmed}".`, { cause: err });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new WebError(
      'UNSAFE_URL',
      `Blocked URL protocol "${parsed.protocol}": only http: and https: are allowed.`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new WebError('UNSAFE_URL', 'URLs with embedded credentials are not allowed.');
  }

  assertSafeHostname(parsed.hostname, allowPrivateHosts);

  parsed.hash = '';
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }

  // Filter tracking parameters and sort remaining query parameters deterministically.
  const keptParams: [string, string][] = [];
  for (const [k, v] of parsed.searchParams.entries()) {
    const lower = k.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lower)) {
      continue;
    }
    keptParams.push([k, v]);
  }
  keptParams.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  parsed.search = '';
  for (const [k, v] of keptParams) {
    parsed.searchParams.append(k, v);
  }

  // Strip trailing slash on non-root paths.
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }

  return parsed.toString();
}

export function normalizeQuery(query: string): string {
  if (typeof query !== 'string') {
    throw new WebError('INVALID_INPUT', 'Search query must be a string.');
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(query)) {
    throw new WebError('INVALID_INPUT', 'Search query contains invalid control characters.');
  }
  const normalized = query.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0) {
    throw new WebError('INVALID_INPUT', 'Search query must not be empty.');
  }
  if (normalized.length > MAX_QUERY_LENGTH) {
    throw new WebError(
      'INVALID_INPUT',
      `Search query exceeds maximum length of ${MAX_QUERY_LENGTH} characters.`,
    );
  }
  return normalized;
}

export function makeSourceId(month: string, canonicalUrl: string): string {
  const digest = createHash('sha256')
    .update(`${month}\0${canonicalUrl}`)
    .digest('hex')
    .slice(0, 12);
  return `src_${digest}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function extractDateFromRecord(record: Record<string, unknown> | null): {
  rawFound: boolean;
  normalized: string | null;
} {
  if (!record) {
    return { rawFound: false, normalized: null };
  }
  let rawFound = false;
  for (const key of DATE_METADATA_KEYS) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      rawFound = true;
      const parsed = parseAndNormalizeDate(val);
      if (parsed) {
        return { rawFound: true, normalized: parsed };
      }
    }
  }
  return { rawFound, normalized: null };
}

/** schema.org data in the page. Used only when every article on the page, or else every page node, agrees on one date. */
export function extractDateFromJsonLd(value: unknown): string | null {
  const found: Record<'article' | 'page', Set<string>> = { article: new Set(), page: new Set() };
  const walk = (node: unknown, depth: number): void => {
    if (depth > 8) {
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(n => walk(n, depth + 1));
      return;
    }
    const record = asRecord(node);
    if (!record) {
      return;
    }
    const type = [record['@type']].flat().join(' ');
    const date = parseAndNormalizeDate(record.datePublished);
    if (date && /Article|BlogPosting|Report/.test(type)) {
      found.article.add(date);
    } else if (date && /WebPage/.test(type)) {
      found.page.add(date);
    }
    Object.values(record).forEach(v => walk(v, depth + 1));
  };
  walk(value, 0);
  const dates = found.article.size ? found.article : found.page;
  return dates.size === 1 ? [...dates][0] : null;
}

/** A full year, month and day in the path, as in /2026/11/09/story. A year alone proves nothing. */
export function extractDateFromUrl(url: string): string | null {
  const match = /(?<!\d)(20\d{2})([/-])(\d{2})\2(\d{2})(?!\d)/.exec(new URL(url).pathname);
  return match ? parseAndNormalizeDate(`${match[1]}-${match[3]}-${match[4]}`) : null;
}

function extractDateFromFrontmatter(markdown: string): string | null {
  const fm = /^---\r?\n([\s\S]{1,2000}?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!fm) {
    return null;
  }
  const lines = fm[1].split(/\r?\n/);
  for (const line of lines) {
    const match = /^(?:date|published|published_at|publishedDate|pubDate)\s*:\s*['"]?(.+?)['"]?\s*$/i.exec(
      line.trim(),
    );
    if (match) {
      const parsed = parseAndNormalizeDate(match[1]);
      if (parsed) {
        return parsed;
      }
    }
  }
  return null;
}

function sanitizeMarkdown(raw: string, maxChars: number): string {
  const cleaned = raw.replace(/\0/g, '').trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return cleaned.slice(0, maxChars);
}

function cleanText(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') {
    return '';
  }
  const cleaned = value.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function extractCreditsUsed(payload: Record<string, unknown>, fallback: number): number {
  const top = payload.creditsUsed;
  if (typeof top === 'number' && Number.isFinite(top) && top >= 0) {
    return Math.ceil(top);
  }
  const data = asRecord(payload.data);
  const dataCredits = data?.creditsUsed;
  if (typeof dataCredits === 'number' && Number.isFinite(dataCredits) && dataCredits >= 0) {
    return Math.ceil(dataCredits);
  }
  const meta = asRecord(data?.metadata);
  const metaCredits = meta?.creditsUsed;
  if (typeof metaCredits === 'number' && Number.isFinite(metaCredits) && metaCredits >= 0) {
    return Math.ceil(metaCredits);
  }
  return fallback;
}

function buildSnippet(text: string, terms: string[], maxLen = 220): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) {
    return '';
  }
  const lower = compact.toLowerCase();
  let bestIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }
  if (bestIdx === -1 || compact.length <= maxLen) {
    return compact.length <= maxLen ? compact : `${compact.slice(0, maxLen - 1)}…`;
  }
  const start = Math.max(0, bestIdx - 60);
  const end = Math.min(compact.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < compact.length ? '…' : '';
  return `${prefix}${compact.slice(start, end)}${suffix}`;
}

export class Web {
  readonly month: string;

  private readonly db: DatabaseSync;
  private readonly key: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly maxCredits: number;
  private readonly searchReserveCredits: number;
  private readonly scrapeReserveCredits: number;
  private readonly maxResponseBytes: number;
  private readonly maxMarkdownChars: number;
  private readonly allowPrivateHosts: boolean;

  private readonly inFlightSearches = new Map<string, Promise<Source[]>>();
  private readonly inFlightReads = new Map<string, Promise<string>>();

  constructor(db: DatabaseSync, month: string, key: string, options?: WebOptions) {
    if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
      throw new WebError('INVALID_INPUT', 'A valid node:sqlite DatabaseSync instance is required.');
    }
    validateMonth(month);
    if (typeof key !== 'string') {
      throw new WebError('INVALID_INPUT', 'Firecrawl API key must be a string.');
    }

    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new WebError('INVALID_INPUT', 'timeoutMs must be a positive finite number.');
    }

    const maxCredits = options?.maxCredits ?? DEFAULT_MONTHLY_CREDIT_CAP;
    if (!Number.isInteger(maxCredits) || maxCredits < 0) {
      throw new WebError('INVALID_INPUT', 'maxCredits must be a non-negative integer.');
    }

    const searchReserveCredits =
      options?.searchReserveCredits ?? DEFAULT_SEARCH_RESERVE_CREDITS;
    const scrapeReserveCredits =
      options?.scrapeReserveCredits ?? DEFAULT_SCRAPE_RESERVE_CREDITS;
    if (!Number.isInteger(searchReserveCredits) || searchReserveCredits <= 0) {
      throw new WebError('INVALID_INPUT', 'searchReserveCredits must be a positive integer.');
    }
    if (!Number.isInteger(scrapeReserveCredits) || scrapeReserveCredits <= 0) {
      throw new WebError('INVALID_INPUT', 'scrapeReserveCredits must be a positive integer.');
    }

    const rawBaseUrl = (options?.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    let parsedBase: URL;
    try {
      parsedBase = new URL(rawBaseUrl);
    } catch (err) {
      throw new WebError('INVALID_INPUT', `Invalid baseUrl: "${rawBaseUrl}".`, { cause: err });
    }
    if (parsedBase.protocol !== 'https:' && parsedBase.protocol !== 'http:') {
      throw new WebError('UNSAFE_URL', `Invalid baseUrl protocol: "${parsedBase.protocol}".`);
    }

    this.db = db;
    this.month = month;
    this.key = key.trim();
    this.baseUrl = rawBaseUrl;
    this.fetchImpl = options?.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = timeoutMs;
    this.maxCredits = maxCredits;
    this.searchReserveCredits = searchReserveCredits;
    this.scrapeReserveCredits = scrapeReserveCredits;
    this.maxResponseBytes = options?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.maxMarkdownChars = options?.maxMarkdownChars ?? DEFAULT_MAX_MARKDOWN_CHARS;
    this.allowPrivateHosts = options?.allowPrivateHosts ?? false;

    this.initSchema();
  }

  get credits(): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(
          CASE
            WHEN status = 'reserved' THEN reserved_credits
            WHEN status IN ('settled', 'uncertain') THEN actual_credits
            ELSE 0
          END
        ), 0) AS total
        FROM web_credit_ledger
        WHERE month = ?`,
      )
      .get(this.month) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  get remainingCredits(): number {
    return Math.max(0, this.maxCredits - this.credits);
  }

  get hits(): number {
    const row = this.db
      .prepare(`SELECT hits FROM web_stats WHERE month = ?`)
      .get(this.month) as { hits: number } | undefined;
    return Number(row?.hits ?? 0);
  }

  private recordHit(): void {
    this.db
      .prepare(
        `INSERT INTO web_stats (month, hits) VALUES (?, 1)
         ON CONFLICT(month) DO UPDATE SET hits = hits + 1`,
      )
      .run(this.month);
  }

  async search(query: string): Promise<Source[]> {
    const normalized = normalizeQuery(query);
    const queryKey = normalized.toLowerCase();

    const cached = this.getCachedQuerySources(queryKey);
    if (cached !== null) {
      this.recordHit();
      return cached;
    }

    const existingFlight = this.inFlightSearches.get(queryKey);
    if (existingFlight) {
      const result = await existingFlight;
      this.recordHit();
      return result.map((s) => ({ ...s }));
    }

    const promise = this.executeSearch(normalized, queryKey);
    this.inFlightSearches.set(queryKey, promise);
    try {
      const result = await promise;
      return result.map((s) => ({ ...s }));
    } finally {
      this.inFlightSearches.delete(queryKey);
    }
  }

  async read(url: string): Promise<string> {
    const canonicalUrl = validateAndCanonicalizeUrl(url, this.allowPrivateHosts);

    const cached = this.getCachedPageMarkdown(canonicalUrl);
    if (cached !== null) {
      this.recordHit();
      return cached;
    }

    const existingFlight = this.inFlightReads.get(canonicalUrl);
    if (existingFlight) {
      const result = await existingFlight;
      this.recordHit();
      return result;
    }

    const promise = this.executeRead(canonicalUrl);
    this.inFlightReads.set(canonicalUrl, promise);
    try {
      return await promise;
    } finally {
      this.inFlightReads.delete(canonicalUrl);
    }
  }

  lookup(urlOrId: string): CachedEntry | null {
    if (typeof urlOrId !== 'string' || urlOrId.trim().length === 0) {
      return null;
    }
    const raw = urlOrId.trim();

    if (/^https?:\/\//i.test(raw)) {
      let canonicalUrl: string;
      try {
        canonicalUrl = validateAndCanonicalizeUrl(raw, this.allowPrivateHosts);
      } catch {
        return null;
      }
      return this.lookupByCanonicalUrl(canonicalUrl);
    }

    const sourceRow = this.db
      .prepare(
        `SELECT s.id, s.title, s.url, s.date, s.description,
                p.markdown, p.published_date
         FROM web_sources s
         LEFT JOIN web_pages p ON p.month = s.month AND p.url = s.url
         WHERE s.month = ? AND s.id = ?`,
      )
      .get(this.month, raw) as
      | {
          id: string;
          title: string;
          url: string;
          date: string;
          description: string;
          markdown: string | null;
          published_date: string | null;
        }
      | undefined;

    if (!sourceRow) {
      return null;
    }
    return {
      id: sourceRow.id,
      title: sourceRow.title,
      url: sourceRow.url,
      date: sourceRow.date,
      description: sourceRow.description,
      markdown: sourceRow.markdown ?? null,
      publishedDate: sourceRow.published_date ?? sourceRow.date,
      cachedPage: sourceRow.markdown !== null,
    };
  }

  search_cache(query: string, limit = 10): CacheSearchHit[] {
    if (typeof query !== 'string') {
      return [];
    }
    const trimmed = query.trim().replace(/\s+/g, ' ');
    if (trimmed.length === 0) {
      return [];
    }
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const lowerQuery = trimmed.toLowerCase();
    const terms = Array.from(
      new Set(
        lowerQuery
          .split(/[^a-z0-9._-]+/i)
          .map((t) => t.trim())
          .filter((t) => t.length >= 2),
      ),
    );
    const matchTerms = terms.length > 0 ? terms : [lowerQuery];

    // Map canonical URL -> cached query strings that included it
    const urlToQueries = new Map<string, string[]>();
    const queryRows = this.db
      .prepare(
        `SELECT query_key, query, source_urls_json
         FROM web_queries
         WHERE month = ?`,
      )
      .all(this.month) as { query_key: string; query: string; source_urls_json: string }[];

    const exactQueryUrls = new Set<string>();
    for (const qRow of queryRows) {
      let urls: string[] = [];
      try {
        const parsed = JSON.parse(qRow.source_urls_json);
        if (Array.isArray(parsed)) {
          urls = parsed.filter((u): u is string => typeof u === 'string');
        }
      } catch {
        continue;
      }
      const isExact = qRow.query_key === lowerQuery;
      for (const u of urls) {
        if (isExact) {
          exactQueryUrls.add(u);
        }
        const list = urlToQueries.get(u);
        if (list) {
          list.push(qRow.query);
        } else {
          urlToQueries.set(u, [qRow.query]);
        }
      }
    }

    const rows = this.db
      .prepare(
        `SELECT s.id, s.title, s.url, s.date, s.description, p.markdown
         FROM web_sources s
         LEFT JOIN web_pages p ON p.month = s.month AND p.url = s.url
         WHERE s.month = ?
         ORDER BY s.first_seen_at ASC, s.id ASC`,
      )
      .all(this.month) as {
      id: string;
      title: string;
      url: string;
      date: string;
      description: string;
      markdown: string | null;
    }[];

    const hits: CacheSearchHit[] = [];
    for (const row of rows) {
      const titleLower = row.title.toLowerCase();
      const urlLower = row.url.toLowerCase();
      const descLower = row.description.toLowerCase();
      const mdLower = row.markdown ? row.markdown.toLowerCase() : '';
      const associatedQueries = urlToQueries.get(row.url) ?? [];
      const matchedQueries = associatedQueries.filter((q) => {
        const ql = q.toLowerCase();
        return ql === lowerQuery || matchTerms.every((t) => ql.includes(t));
      });

      let score = 0;
      if (exactQueryUrls.has(row.url)) {
        score += 100;
      }
      if (titleLower.includes(lowerQuery)) {
        score += 30;
      }
      if (descLower.includes(lowerQuery)) {
        score += 15;
      }
      if (mdLower && mdLower.includes(lowerQuery)) {
        score += 10;
      }

      let matchedTermCount = 0;
      for (const term of matchTerms) {
        let termMatched = false;
        if (titleLower.includes(term)) {
          score += 10;
          termMatched = true;
        }
        if (urlLower.includes(term)) {
          score += 6;
          termMatched = true;
        }
        if (descLower.includes(term)) {
          score += 5;
          termMatched = true;
        }
        if (mdLower && mdLower.includes(term)) {
          score += 3;
          termMatched = true;
        }
        if (matchedQueries.length > 0) {
          termMatched = true;
        }
        if (termMatched) {
          matchedTermCount += 1;
        }
      }

      if (score === 0 || (matchedTermCount === 0 && !exactQueryUrls.has(row.url))) {
        continue;
      }

      const snippetSource =
        row.markdown && matchTerms.some((t) => mdLower.includes(t))
          ? row.markdown
          : row.description || row.title;

      hits.push({
        id: row.id,
        title: row.title,
        url: row.url,
        date: row.date,
        description: row.description,
        snippet: buildSnippet(snippetSource, matchTerms),
        hasMarkdown: row.markdown !== null,
        score,
        matchedQueries,
      });
    }

    hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    return hits.slice(0, safeLimit);
  }

  searchCache(query: string, limit = 10): CacheSearchHit[] {
    return this.search_cache(query, limit);
  }

  list_sources(filter?: ListSourcesFilter): ListedSource[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.title, s.url, s.date, s.description,
                CASE WHEN p.url IS NOT NULL THEN 1 ELSE 0 END AS has_markdown
         FROM web_sources s
         LEFT JOIN web_pages p ON p.month = s.month AND p.url = s.url
         WHERE s.month = ?
         ORDER BY s.first_seen_at ASC, s.id ASC`,
      )
      .all(this.month) as {
      id: string;
      title: string;
      url: string;
      date: string;
      description: string;
      has_markdown: number;
    }[];

    let result: ListedSource[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      url: r.url,
      date: r.date,
      description: r.description,
      hasMarkdown: r.has_markdown === 1,
    }));

    if (filter?.hasMarkdown !== undefined) {
      result = result.filter((s) => s.hasMarkdown === filter.hasMarkdown);
    }
    if (filter?.withDateOnly) {
      result = result.filter((s) => s.date.length > 0);
    }
    if (filter?.query && filter.query.trim().length > 0) {
      const needle = filter.query.trim().toLowerCase();
      const queryMatch = this.getCachedQueryUrls(needle);
      const urlSet = queryMatch ? new Set(queryMatch) : null;
      result = result.filter(
        (s) =>
          (urlSet !== null && urlSet.has(s.url)) ||
          s.title.toLowerCase().includes(needle) ||
          s.url.toLowerCase().includes(needle) ||
          s.description.toLowerCase().includes(needle),
      );
    }
    if (filter?.limit !== undefined) {
      const safeLimit = Math.max(0, Math.floor(filter.limit));
      result = result.slice(0, safeLimit);
    }

    return result;
  }

  listSources(filter?: ListSourcesFilter): ListedSource[] {
    return this.list_sources(filter);
  }

  private initSchema(): void {
    try {
      this.db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      // Ignore on read-only or restricted handles
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS web_sources (
        month TEXT NOT NULL,
        url TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        first_seen_at TEXT NOT NULL,
        date_filled_from TEXT,
        PRIMARY KEY (month, url),
        UNIQUE (month, id)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS web_queries (
        month TEXT NOT NULL,
        query_key TEXT NOT NULL,
        query TEXT NOT NULL,
        source_urls_json TEXT NOT NULL,
        raw_count INTEGER NOT NULL DEFAULT 0,
        credits_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (month, query_key)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS web_pages (
        month TEXT NOT NULL,
        url TEXT NOT NULL,
        source_url TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        markdown TEXT NOT NULL,
        published_date TEXT NOT NULL DEFAULT '',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        credits_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (month, url)
      ) STRICT;

      CREATE TABLE IF NOT EXISTS web_credit_ledger (
        id TEXT PRIMARY KEY,
        month TEXT NOT NULL,
        op TEXT NOT NULL,
        target_key TEXT NOT NULL,
        reserved_credits INTEGER NOT NULL,
        actual_credits INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS web_stats (
        month TEXT PRIMARY KEY,
        hits INTEGER NOT NULL DEFAULT 0
      ) STRICT;

      CREATE INDEX IF NOT EXISTS idx_web_credit_ledger_month_status
        ON web_credit_ledger (month, status);

      CREATE INDEX IF NOT EXISTS idx_web_sources_month_date
        ON web_sources (month, date);
    `);
  }

  private lookupByCanonicalUrl(canonicalUrl: string): CachedEntry | null {
    const sourceRow = this.db
      .prepare(
        `SELECT s.id, s.title, s.url, s.date, s.description,
                p.markdown, p.published_date
         FROM web_sources s
         LEFT JOIN web_pages p ON p.month = s.month AND p.url = s.url
         WHERE s.month = ? AND s.url = ?`,
      )
      .get(this.month, canonicalUrl) as
      | {
          id: string;
          title: string;
          url: string;
          date: string;
          description: string;
          markdown: string | null;
          published_date: string | null;
        }
      | undefined;

    if (sourceRow) {
      return {
        id: sourceRow.id,
        title: sourceRow.title,
        url: sourceRow.url,
        date: sourceRow.date,
        description: sourceRow.description,
        markdown: sourceRow.markdown ?? null,
        publishedDate: sourceRow.published_date ?? sourceRow.date,
        cachedPage: sourceRow.markdown !== null,
      };
    }

    const pageRow = this.db
      .prepare(
        `SELECT url, title, markdown, published_date
         FROM web_pages
         WHERE month = ? AND url = ?`,
      )
      .get(this.month, canonicalUrl) as
      | {
          url: string;
          title: string;
          markdown: string;
          published_date: string;
        }
      | undefined;

    if (!pageRow) {
      return null;
    }

    const inMonthDate =
      pageRow.published_date && isDateInMonth(pageRow.published_date, this.month)
        ? pageRow.published_date
        : '';

    return {
      id: makeSourceId(this.month, pageRow.url),
      title: pageRow.title || pageRow.url,
      url: pageRow.url,
      date: inMonthDate,
      description: '',
      markdown: pageRow.markdown,
      publishedDate: pageRow.published_date,
      cachedPage: true,
    };
  }

  private getCachedQueryUrls(queryKey: string): string[] | null {
    const row = this.db
      .prepare(
        `SELECT source_urls_json
         FROM web_queries
         WHERE month = ? AND query_key = ?`,
      )
      .get(this.month, queryKey) as { source_urls_json: string } | undefined;

    if (!row) {
      return null;
    }
    try {
      const parsed = JSON.parse(row.source_urls_json);
      if (Array.isArray(parsed)) {
        return parsed.filter((u): u is string => typeof u === 'string');
      }
      return [];
    } catch {
      return [];
    }
  }

  private getCachedQuerySources(queryKey: string): Source[] | null {
    const urls = this.getCachedQueryUrls(queryKey);
    if (urls === null) {
      return null;
    }
    return this.hydrateSourcesByUrls(urls);
  }

  private hydrateSourcesByUrls(urls: string[]): Source[] {
    if (urls.length === 0) {
      return [];
    }
    const stmt = this.db.prepare(
      `SELECT id, title, url, date
       FROM web_sources
       WHERE month = ? AND url = ?`,
    );
    const out: Source[] = [];
    for (const url of urls) {
      const row = stmt.get(this.month, url) as Source | undefined;
      if (row) {
        out.push({
          id: row.id,
          title: row.title,
          url: row.url,
          date: row.date,
        });
      }
    }
    return out;
  }

  private getCachedPageMarkdown(canonicalUrl: string): string | null {
    const row = this.db
      .prepare(
        `SELECT markdown
         FROM web_pages
         WHERE month = ? AND url = ?`,
      )
      .get(this.month, canonicalUrl) as { markdown: string } | undefined;
    return row ? row.markdown : null;
  }

  private reserveCredits(op: 'search' | 'scrape', targetKey: string, amount: number): string {
    const id = randomUUID();
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(
            CASE
              WHEN status = 'reserved' THEN reserved_credits
              WHEN status IN ('settled', 'uncertain') THEN actual_credits
              ELSE 0
            END
          ), 0) AS total
          FROM web_credit_ledger
          WHERE month = ?`,
        )
        .get(this.month) as { total: number } | undefined;

      const currentUsed = Number(row?.total ?? 0);
      if (currentUsed + amount > this.maxCredits) {
        this.db.exec('ROLLBACK');
        throw new WebError(
          'CREDIT_CAP_EXCEEDED',
          `Monthly Firecrawl credit cap exceeded for ${this.month}: ${currentUsed} used + ${amount} needed > ${this.maxCredits} cap.`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO web_credit_ledger
            (id, month, op, target_key, reserved_credits, actual_credits, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, 'reserved', ?, ?)`,
        )
        .run(id, this.month, op, targetKey, amount, now, now);

      this.db.exec('COMMIT');
      return id;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Already rolled back
      }
      throw err;
    }
  }

  private finalizeReservation(
    reservationId: string,
    status: 'settled' | 'released' | 'uncertain',
    actualCredits: number,
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE web_credit_ledger
         SET status = ?, actual_credits = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, Math.max(0, Math.floor(actualCredits)), now, reservationId);
  }

  private redactSecret(text: string): string {
    if (!this.key) {
      return text;
    }
    return text.split(this.key).join('[REDACTED]');
  }

  private async callFirecrawl(
    endpoint: '/search' | '/scrape',
    body: Record<string, unknown>,
    reservationId: string,
    reservedCredits: number,
  ): Promise<{ payload: Record<string, unknown>; creditsUsed: number }> {
    if (!this.key) {
      this.finalizeReservation(reservationId, 'released', 0);
      throw new WebError(
        'MISSING_API_KEY',
        'Firecrawl API key is required for uncached web requests.',
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    timer.unref?.();

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
        // Request may have reached Firecrawl before timing out; keep reservation conservatively.
        this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
        throw new WebError(
          'TIMEOUT',
          `Firecrawl ${endpoint} timed out after ${this.timeoutMs}ms.`,
          { retryable: true, cause: err },
        );
      }
      this.finalizeReservation(reservationId, 'released', 0);
      const detail = err instanceof Error ? this.redactSecret(err.message) : 'Network failure';
      throw new WebError('NETWORK_ERROR', `Firecrawl ${endpoint} network error: ${detail}`, {
        retryable: true,
        cause: err,
      });
    }

    let rawText: string;
    try {
      rawText = await this.readResponseTextWithLimit(response, controller.signal);
    } catch (err) {
      clearTimeout(timer);
      if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
        this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
        throw new WebError(
          'TIMEOUT',
          `Firecrawl ${endpoint} body read timed out after ${this.timeoutMs}ms.`,
          { retryable: true, cause: err },
        );
      }
      if (err instanceof WebError) {
        this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
        throw err;
      }
      this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
      const detail = err instanceof Error ? this.redactSecret(err.message) : 'Stream read failure';
      throw new WebError('NETWORK_ERROR', `Firecrawl ${endpoint} read error: ${detail}`, {
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    let parsedJson: Record<string, unknown> | null = null;
    if (rawText.trim().length > 0) {
      try {
        parsedJson = asRecord(JSON.parse(rawText));
      } catch {
        parsedJson = null;
      }
    }

    if (!response.ok) {
      const apiMsg =
        (typeof parsedJson?.error === 'string' && parsedJson.error) ||
        (typeof parsedJson?.message === 'string' && parsedJson.message) ||
        `HTTP ${response.status}`;
      const safeMsg = this.redactSecret(apiMsg);

      if (response.status === 401 || response.status === 403) {
        this.finalizeReservation(reservationId, 'released', 0);
        throw new WebError('AUTH_ERROR', `Firecrawl authentication failed: ${safeMsg}`, {
          status: response.status,
          retryable: false,
        });
      }
      if (response.status === 429) {
        this.finalizeReservation(reservationId, 'released', 0);
        throw new WebError('RATE_LIMITED', `Firecrawl rate limit exceeded: ${safeMsg}`, {
          status: response.status,
          retryable: true,
        });
      }
      if (response.status >= 400 && response.status < 500) {
        this.finalizeReservation(reservationId, 'released', 0);
        throw new WebError('API_ERROR', `Firecrawl client error (${response.status}): ${safeMsg}`, {
          status: response.status,
          retryable: false,
        });
      }

      // 5xx: server may have executed and billed unless it explicitly reported creditsUsed: 0
      const explicitZero = parsedJson?.creditsUsed === 0;
      if (explicitZero) {
        this.finalizeReservation(reservationId, 'released', 0);
      } else {
        this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
      }
      throw new WebError('API_ERROR', `Firecrawl server error (${response.status}): ${safeMsg}`, {
        status: response.status,
        retryable: true,
      });
    }

    if (!parsedJson) {
      this.finalizeReservation(reservationId, 'uncertain', reservedCredits);
      throw new WebError(
        'INVALID_RESPONSE',
        `Firecrawl ${endpoint} returned non-JSON response.`,
      );
    }

    if (parsedJson.success === false) {
      const creditsUsed = extractCreditsUsed(parsedJson, 0);
      if (creditsUsed > 0) {
        this.finalizeReservation(reservationId, 'settled', creditsUsed);
      } else {
        this.finalizeReservation(reservationId, 'released', 0);
      }
      const apiMsg =
        (typeof parsedJson.error === 'string' && parsedJson.error) ||
        'Firecrawl returned success: false';
      throw new WebError('API_ERROR', this.redactSecret(apiMsg), {
        status: response.status,
        retryable: false,
      });
    }

    const creditsUsed = extractCreditsUsed(parsedJson, reservedCredits);
    this.finalizeReservation(reservationId, 'settled', creditsUsed);
    return { payload: parsedJson, creditsUsed };
  }

  private async readResponseTextWithLimit(
    response: Response,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (!response.body) {
      const text = await new Promise<string>((resolve, reject) => {
        const onAbort = () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        response.text().then(
          (val) => {
            signal.removeEventListener('abort', onAbort);
            resolve(val);
          },
          (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
      if (Buffer.byteLength(text, 'utf8') > this.maxResponseBytes) {
        throw new WebError(
          'INVALID_RESPONSE',
          `Firecrawl response exceeded ${this.maxResponseBytes} byte safety limit.`,
        );
      }
      return text;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        if (signal.aborted) {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        const readResult = await new Promise<ReadableStreamReadResult<Uint8Array>>(
          (resolve, reject) => {
            const abortRead = () => {
              const abortErr = new Error('The operation was aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            };
            if (signal.aborted) {
              abortRead();
              return;
            }
            signal.addEventListener('abort', abortRead, { once: true });
            reader.read().then(
              (res) => {
                signal.removeEventListener('abort', abortRead);
                resolve(res);
              },
              (err) => {
                signal.removeEventListener('abort', abortRead);
                reject(err);
              },
            );
          },
        );
        if (readResult.done) {
          break;
        }
        if (readResult.value) {
          totalBytes += readResult.value.byteLength;
          if (totalBytes > this.maxResponseBytes) {
            await reader.cancel().catch(() => {});
            throw new WebError(
              'INVALID_RESPONSE',
              `Firecrawl response exceeded ${this.maxResponseBytes} byte safety limit.`,
            );
          }
          chunks.push(readResult.value);
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }

  private async executeSearch(normalized: string, queryKey: string): Promise<Source[]> {
    // Re-check cache right before reserving in case another process/handle populated it
    const cachedBeforeReserve = this.getCachedQuerySources(queryKey);
    if (cachedBeforeReserve !== null) {
      this.recordHit();
      return cachedBeforeReserve;
    }

    if (!this.key) {
      throw new WebError(
        'MISSING_API_KEY',
        'Firecrawl API key is required for uncached search requests.',
      );
    }

    const reservationId = this.reserveCredits('search', queryKey, this.searchReserveCredits);
    const tbs = buildFirecrawlTbs(this.month);

    const { payload, creditsUsed } = await this.callFirecrawl(
      '/search',
      {
        query: normalized,
        limit: SEARCH_RESULT_LIMIT,
        sources: ['web', 'news'],
        tbs,
      },
      reservationId,
      this.searchReserveCredits,
    );

    const rawItems = this.extractSearchItems(payload);
    const deduped = new Map<
      string,
      { url: string; title: string; date: string; description: string }
    >();

    for (const rawItem of rawItems) {
      const item = asRecord(rawItem);
      if (!item) {
        continue;
      }
      const meta = asRecord(item.metadata);
      const candidateUrl =
        (typeof item.url === 'string' && item.url) ||
        (typeof meta?.sourceURL === 'string' && meta.sourceURL) ||
        (typeof meta?.url === 'string' && meta.url) ||
        '';
      if (!candidateUrl) {
        continue;
      }

      let canonicalUrl: string;
      try {
        canonicalUrl = validateAndCanonicalizeUrl(candidateUrl, this.allowPrivateHosts);
      } catch {
        continue;
      }

      const topDate = extractDateFromRecord(item);
      const metaDate = topDate.normalized ? topDate : extractDateFromRecord(meta);
      const parsedDate = topDate.normalized ?? metaDate.normalized ?? extractDateFromUrl(canonicalUrl);

      // Reject results whose known date falls outside this.month.
      if (parsedDate !== null && !isDateInMonth(parsedDate, this.month)) {
        continue;
      }

      // Never fabricate dates: if missing or unparseable, check if a prior read() already verified the page date.
      let validatedDate = parsedDate ?? '';
      if (!validatedDate) {
        const cachedPage = this.db
          .prepare(`SELECT published_date FROM web_pages WHERE month = ? AND url = ?`)
          .get(this.month, canonicalUrl) as { published_date: string } | undefined;
        if (cachedPage?.published_date) {
          if (!isDateInMonth(cachedPage.published_date, this.month)) {
            continue;
          }
          validatedDate = cachedPage.published_date;
        }
      }
      const title = cleanText(item.title ?? meta?.title ?? meta?.ogTitle, 300);
      const description = cleanText(
        item.description ?? meta?.description ?? meta?.ogDescription,
        600,
      );

      const existing = deduped.get(canonicalUrl);
      if (existing) {
        if (!existing.date && validatedDate) {
          existing.date = validatedDate;
        }
        if (!existing.title && title) {
          existing.title = title;
        }
        if (!existing.description && description) {
          existing.description = description;
        }
        continue;
      }

      if (deduped.size >= MERGED_RESULT_LIMIT) {
        break;
      }

      deduped.set(canonicalUrl, {
        url: canonicalUrl,
        title: title || canonicalUrl,
        date: validatedDate,
        description,
      });
    }

    const entries = Array.from(deduped.values());
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insertSource = this.db.prepare(
        `INSERT OR IGNORE INTO web_sources
          (month, url, id, title, date, description, first_seen_at, date_filled_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const backfillDate = this.db.prepare(
        `UPDATE web_sources
         SET date = ?, date_filled_from = 'search'
         WHERE month = ? AND url = ? AND date = ''`,
      );
      const backfillTitle = this.db.prepare(
        `UPDATE web_sources
         SET title = ?
         WHERE month = ? AND url = ? AND title = ''`,
      );

      for (const entry of entries) {
        const id = makeSourceId(this.month, entry.url);
        insertSource.run(
          this.month,
          entry.url,
          id,
          entry.title,
          entry.date,
          entry.description,
          now,
          entry.date ? 'search' : null,
        );
        if (entry.date) {
          backfillDate.run(entry.date, this.month, entry.url);
        }
        if (entry.title) {
          backfillTitle.run(entry.title, this.month, entry.url);
        }
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO web_queries
            (month, query_key, query, source_urls_json, raw_count, credits_used, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.month,
          queryKey,
          normalized,
          JSON.stringify(entries.map((e) => e.url)),
          rawItems.length,
          creditsUsed,
          now,
        );

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }

    // Re-read from immutable snapshot + sources so filled dates are reflected
    return this.getCachedQuerySources(queryKey) ?? [];
  }

  private extractSearchItems(payload: Record<string, unknown>): unknown[] {
    const data = payload.data;
    if (Array.isArray(data)) {
      return data;
    }
    const dataObj = asRecord(data);
    if (dataObj) {
      const { web, news } = dataObj;
      if (Array.isArray(web) || Array.isArray(news)) {
        // Alternate, so the merged limit cannot drop either kind.
        const lists = [web, news].map(list => (Array.isArray(list) ? list : []));
        const longest = Math.max(...lists.map(list => list.length));
        return Array.from({ length: longest }, (_, i) => lists.flatMap(list => list.slice(i, i + 1))).flat();
      }
      if (Array.isArray(dataObj.results)) {
        return dataObj.results;
      }
    }
    if (data === undefined || data === null) {
      return [];
    }
    throw new WebError(
      'INVALID_RESPONSE',
      'Firecrawl /search returned unexpected data structure.',
    );
  }

  private async executeRead(canonicalUrl: string): Promise<string> {
    // Re-check cache right before reserving
    const cachedBeforeReserve = this.getCachedPageMarkdown(canonicalUrl);
    if (cachedBeforeReserve !== null) {
      this.recordHit();
      return cachedBeforeReserve;
    }

    if (!this.key) {
      throw new WebError(
        'MISSING_API_KEY',
        'Firecrawl API key is required for uncached read requests.',
      );
    }

    const reservationId = this.reserveCredits('scrape', canonicalUrl, this.scrapeReserveCredits);

    const { payload, creditsUsed } = await this.callFirecrawl(
      '/scrape',
      {
        url: canonicalUrl,
        formats: ['markdown'],
        onlyMainContent: true,
      },
      reservationId,
      this.scrapeReserveCredits,
    );

    const data = asRecord(payload.data);
    if (!data) {
      throw new WebError('INVALID_RESPONSE', 'Firecrawl /scrape returned missing data object.');
    }

    const rawMarkdown = typeof data.markdown === 'string' ? data.markdown : '';
    const markdown = sanitizeMarkdown(rawMarkdown, this.maxMarkdownChars);
    if (markdown.length === 0) {
      throw new WebError(
        'EMPTY_CONTENT',
        `Firecrawl /scrape returned empty markdown for "${canonicalUrl}".`,
      );
    }

    const meta = asRecord(data.metadata) ?? {};
    const title = cleanText(meta.title ?? meta.ogTitle ?? data.title, 300);
    const description = cleanText(meta.description ?? meta.ogDescription, 600);
    const sourceUrl =
      typeof meta.sourceURL === 'string' && meta.sourceURL.trim().length > 0
        ? meta.sourceURL.trim()
        : canonicalUrl;

    const metaDate = extractDateFromRecord(meta).normalized;
    const topDate = metaDate ?? extractDateFromRecord(data).normalized;
    const frontmatterDate = topDate ?? extractDateFromFrontmatter(markdown);
    const parsedDate =
      frontmatterDate ?? extractDateFromJsonLd(meta.jsonLd) ?? extractDateFromUrl(canonicalUrl) ?? '';
    const inMonthDate =
      parsedDate && isDateInMonth(parsedDate, this.month) ? parsedDate : '';

    const now = new Date().toISOString();
    let safeMetaJson = '{}';
    try {
      safeMetaJson = JSON.stringify(meta);
    } catch {
      safeMetaJson = '{}';
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO web_pages
            (month, url, source_url, title, markdown, published_date, metadata_json, credits_used, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.month,
          canonicalUrl,
          sourceUrl,
          title,
          markdown,
          parsedDate,
          safeMetaJson,
          creditsUsed,
          now,
        );

      const existingSource = this.db
        .prepare(`SELECT date, title FROM web_sources WHERE month = ? AND url = ?`)
        .get(this.month, canonicalUrl) as { date: string; title: string } | undefined;

      if (existingSource) {
        if (existingSource.date === '' && inMonthDate !== '') {
          this.db
            .prepare(
              `UPDATE web_sources
               SET date = ?, date_filled_from = 'read'
               WHERE month = ? AND url = ? AND date = ''`,
            )
            .run(inMonthDate, this.month, canonicalUrl);
        }
        if (existingSource.title === '' && title !== '') {
          this.db
            .prepare(
              `UPDATE web_sources
               SET title = ?
               WHERE month = ? AND url = ? AND title = ''`,
            )
            .run(title, this.month, canonicalUrl);
        }
      } else if (!parsedDate || inMonthDate !== '') {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO web_sources
              (month, url, id, title, date, description, first_seen_at, date_filled_from)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            this.month,
            canonicalUrl,
            makeSourceId(this.month, canonicalUrl),
            title || canonicalUrl,
            inMonthDate,
            description,
            now,
            inMonthDate ? 'read' : null,
          );
      }

      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }

    return this.getCachedPageMarkdown(canonicalUrl) ?? markdown;
  }
}
