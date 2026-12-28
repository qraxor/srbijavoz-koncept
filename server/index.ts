import bundledTimetable from '../src/bgvoz-2026-2027-timetable.json';
import { infoPostsToLiveUpdates, mergeNewsFeeds, parseOfficialInfoPosts, parseOfficialRssNews, parseOfficialWordPressNews } from '../src/news';
import type { LiveUpdate } from '../src/live';

// Cloudflare Worker API compatible with src/api.ts and src/push-registration.ts.
// Live status is derived from Srbija Voz's official `info_post` service notices.

export type PublishedStop = { stationId: string; time: number; departureTime?: number };
export type PublishedRun = { number: number; officialTrainId?: string; group: string; stops: PublishedStop[]; weekdays?: number[]; noServiceDates?: string[]; officialNote?: string };
export type PublishedTimetable = {
  version?: string;
  validFrom: string;
  validTo: string;
  noServiceDates: string[];
  runs: PublishedRun[];
};
export type LivePayload = {
  updates: LiveUpdate[];
  fetchedAt: number;
  feedConfigured: boolean;
  available: boolean;
  stale: boolean;
  source: 'official-info-post' | 'unavailable';
};

type KVNamespaceLike = {
  get(key: string, type?: 'text' | 'json'): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

type D1ResultLike = { success?: boolean; meta?: { changes?: number } };
type D1PreparedStatementLike = {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = RecordValue>(): Promise<T | null>;
  run(): Promise<D1ResultLike>;
};
type D1DatabaseLike = {
  prepare(query: string): D1PreparedStatementLike;
};

export type Env = {
  SRBIJAVOZ_KV: KVNamespaceLike;
  /** Shared D1 database used for the strict global rate limiter. */
  DB?: D1DatabaseLike;
  /** Optional shared key for the write-only push-subscription endpoint. */
  API_KEY?: string;
};

type ExecutionContextLike = { waitUntil(promise: Promise<unknown>): void };
type ScheduledControllerLike = { scheduledTime: number; cron: string };
type NewsArticle = { id: number; title: string; excerpt: string; publishedAt: string; url: string };
type NewsFailureCode = 'source-blocked' | 'source-unavailable';
type NewsCache = {
  items: NewsArticle[];
  fetchedAt: number | null;
  available: boolean;
  lastAttemptAt: number | null;
  failureCode?: NewsFailureCode;
  contentHash?: string;
};
type LiveCache = {
  updates: LiveUpdate[];
  notices: NewsArticle[];
  fetchedAt: number | null;
  available: boolean;
  lastAttemptAt: number | null;
  source: 'official-info-post';
  failureCode?: NewsFailureCode;
  contentHash?: string;
};
type WriteBudgetState = { day: string; writes: number; unflushed: number; exhausted: boolean };
type WriteOutcome = { ok: boolean; limitReached: boolean };
type PollOutcome = { attempted: boolean; wrote: boolean; writeFailed: boolean; paused: boolean };
type QuietHours = { enabled?: boolean; startHour?: number; endHour?: number };
type PushRoute = {
  id: string;
  name: string;
  from: string;
  to: string;
  departureTime: string;
  warnMinutes: number;
  walkMinutes: number;
  enabled: boolean;
  numbers: number[];
};
type PushSubscription = {
  token: string;
  enabled: boolean;
  myRoute: Record<string, unknown> | null;
  routes: PushRoute[];
  trackedNumbers: number[];
  watchedNumbers: number[];
  watchedTrips: Array<{ number: number; arriveMin: number; stationName: string }>;
  myRouteNumbers: number[];
  quietHours: QuietHours;
  updatedAt: number;
  clientHash?: string;
};
type PendingPushReceipt = {
  id: string;
  token: string;
  sentAt: number;
};
type NewsPushPending = {
  article: NewsArticle;
  tokens: string[];
  delivered: string[];
  lastAttemptAt: Record<string, number>;
  receipts?: PendingPushReceipt[];
  receiptsAttemptAt?: number;
};

type RecordValue = Record<string, unknown>;

const BUNDLED_TIMETABLE = bundledTimetable as PublishedTimetable;
const TIMETABLE_VERSION = BUNDLED_TIMETABLE.version ?? '2026/2027 BG:VOZ · official PDF timetable';
const OFFICIAL_NEWS_URL = 'https://srbijavoz.rs/wp-json/wp/v2/posts?per_page=20&_fields=id,date,date_gmt,link,title,excerpt,categories&rstr_script=lat';
const OFFICIAL_NEWS_RSS_URL = 'https://srbijavoz.rs/feed/?rstr_script=lat';
const OFFICIAL_INFO_URL = 'https://www.srbvoz.rs/wp-json/wp/v2/info_post?per_page=30&rstr_script=lat&_fields=id,date,date_gmt,link,title,content';
const OFFICIAL_LIVE_SOURCE = 'official-info-post' as const;
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const NEWS_POLL_INTERVAL_MS = 15 * 60_000;
const LIVE_POLL_INTERVAL_MS = 2 * 60_000;
const NEWS_MAX_AGE_MS = 24 * 60 * 60_000;
const LIVE_MAX_AGE_MS = 24 * 60 * 60_000;
const EXPO_RECEIPT_DELAY_MS = 15 * 60_000;
const EXPO_RECEIPT_MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_SUBSCRIPTIONS = 500;
const MAX_SUBSCRIPTIONS_PER_IP = 5;
const MAX_PUSH_REQUESTS_PER_IP_PER_MINUTE = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_NUMBER_LIST = 100;
const MAX_EXPO_TOKEN_LENGTH = 160;
const EXPO_TOKEN_PATTERN = /^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{1,128}\]$/;
// D1 Free includes 100,000 rows written and 5 million rows read per day.
// https://developers.cloudflare.com/d1/platform/pricing/
// The limiter uses one row per IP per minute in D1, independent of the KV write budget.
const RATE_LIMIT_UPSERT_SQL = `INSERT INTO rate_limits (key, hits, reset_at)
VALUES (?1, 1, ?2)
ON CONFLICT(key) DO UPDATE SET
  hits = CASE WHEN rate_limits.reset_at <= ?3 THEN 1 ELSE rate_limits.hits + 1 END,
  reset_at = CASE WHEN rate_limits.reset_at <= ?3 THEN ?2 ELSE rate_limits.reset_at END
RETURNING hits, reset_at`;
const RATE_LIMIT_PRUNE_SQL = 'DELETE FROM rate_limits WHERE reset_at <= ?1';
// Cloudflare Workers KV free plan: 1,000 writes/day across different keys, 1 write/sec/key.
// https://developers.cloudflare.com/kv/platform/limits/ and https://developers.cloudflare.com/kv/platform/pricing/
// Keep background polling below the hard limit so subscriptions and burst writes still fit.
const KV_FREE_DAILY_WRITES = 1000;
const POLL_WRITE_BUDGET = 650;
const SUBSCRIPTION_WRITE_SOFT_LIMIT = KV_FREE_DAILY_WRITES - 100;
const WRITE_BUDGET_FLUSH_EVERY = 10;
const WRITE_BUDGET_TTL_SECONDS = 2 * 24 * 60 * 60;
// Unchanged feeds are verified without writing; their freshness marker is refreshed twice an hour.
const CACHE_HEARTBEAT_MS = 30 * 60_000;
const KV_KEYS = {
  subscriptions: 'state:push-subscriptions',
  news: 'state:official-news',
  newsQueue: 'state:official-news-push-queue',
  live: 'state:official-live',
  writeBudget: 'state:write-budget',
} as const;

const writeBudgets = new WeakMap<KVNamespaceLike, WriteBudgetState>();
type PollMemory = { live?: number; news?: number };
const pollMemory = new WeakMap<KVNamespaceLike, PollMemory>();

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const CYRILLIC_TO_LATIN: Record<string, string> = {
  А: 'A',
  а: 'a',
  Б: 'B',
  б: 'b',
  В: 'V',
  в: 'v',
  Г: 'G',
  г: 'g',
  Д: 'D',
  д: 'd',
  Ђ: 'Đ',
  ђ: 'đ',
  Е: 'E',
  е: 'e',
  Ж: 'Ž',
  ж: 'ž',
  З: 'Z',
  з: 'z',
  И: 'I',
  и: 'i',
  Ј: 'J',
  ј: 'j',
  К: 'K',
  к: 'k',
  Л: 'L',
  л: 'l',
  Љ: 'Lj',
  љ: 'lj',
  М: 'M',
  м: 'm',
  Н: 'N',
  н: 'n',
  Њ: 'Nj',
  њ: 'nj',
  О: 'O',
  о: 'o',
  П: 'P',
  п: 'p',
  Р: 'R',
  р: 'r',
  С: 'S',
  с: 's',
  Т: 'T',
  т: 't',
  Ћ: 'Ć',
  ћ: 'ć',
  У: 'U',
  у: 'u',
  Ф: 'F',
  ф: 'f',
  Х: 'H',
  х: 'h',
  Ц: 'C',
  ц: 'c',
  Ч: 'Č',
  ч: 'č',
  Џ: 'Dž',
  џ: 'dž',
  Ш: 'Š',
  ш: 'š',
};

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readKVJson<T>(env: Env, key: string, fallback: T): Promise<T> {
  try {
    const value = await env.SRBIJAVOZ_KV.get(key, 'json');
    return value === null || value === undefined ? fallback : (value as T);
  } catch {
    return fallback;
  }
}

function isKvLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /429|too many requests|daily.*limit|limit.*exceed|quota/i.test(message);
}

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function clientAddress(request: Request): string {
  return request.headers.get('CF-Connecting-IP')?.trim() || 'unknown';
}

async function hashClientAddress(ip: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall back to the local non-cryptographic hash below.
  }
  return hashString(ip);
}

async function readBoundedBody(request: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  const declared = request.headers.get('Content-Length');
  if (declared !== null) {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > maxBytes) return { ok: false, tooLarge: true };
  }
  if (!request.body) return { ok: true, text: '' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // The stream may already be closed.
        }
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: false };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore an already released reader.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

type RateLimitDecision = { status: 'allowed' } | { status: 'limited' | 'unavailable'; retryAfterSec: number };

async function checkRateLimit(env: Env, key: string, limit: number, nowMs: number): Promise<RateLimitDecision> {
  try {
    if (!env.DB) throw new Error('D1 binding is not configured');
    const row = await env.DB.prepare(RATE_LIMIT_UPSERT_SQL)
      .bind(key, nowMs + RATE_LIMIT_WINDOW_MS, nowMs)
      .first<{ hits?: unknown; reset_at?: unknown }>();
    const hits = Number(row?.hits);
    const resetAt = Number(row?.reset_at);
    if (!Number.isFinite(hits) || !Number.isFinite(resetAt)) throw new Error('Invalid rate limit row');
    if (hits <= limit) return { status: 'allowed' };
    return { status: 'limited', retryAfterSec: Math.max(1, Math.ceil((resetAt - nowMs) / 1000)) };
  } catch {
    // Fail closed if D1 is missing, over quota, or unreachable.
    return { status: 'unavailable', retryAfterSec: 60 };
  }
}

async function pruneRateLimits(env: Env, nowMs: number): Promise<void> {
  try {
    if (!env.DB) return;
    await env.DB.prepare(RATE_LIMIT_PRUNE_SQL).bind(nowMs).run();
  } catch {
    // Best-effort cleanup; expired rows are reset in place by the next UPSERT.
  }
}

async function getWriteBudget(env: Env, nowMs: number): Promise<WriteBudgetState> {
  const day = utcDay(nowMs);
  let budget = writeBudgets.get(env.SRBIJAVOZ_KV);
  if (!budget) {
    const stored = await readKVJson<unknown>(env, KV_KEYS.writeBudget, null);
    const writes = isRecord(stored) && stored.day === day && typeof stored.writes === 'number' && Number.isFinite(stored.writes) && stored.writes > 0 ? Math.floor(stored.writes) : 0;
    budget = { day, writes, unflushed: 0, exhausted: false };
    writeBudgets.set(env.SRBIJAVOZ_KV, budget);
    return budget;
  }
  if (budget.day !== day) {
    budget.day = day;
    budget.writes = 0;
    budget.unflushed = 0;
    budget.exhausted = false;
  }
  return budget;
}

function markBudgetExhausted(budget: WriteBudgetState): void {
  budget.exhausted = true;
  budget.writes = Math.max(budget.writes, POLL_WRITE_BUDGET);
}

async function persistWriteBudget(env: Env, budget: WriteBudgetState): Promise<void> {
  try {
    await env.SRBIJAVOZ_KV.put(KV_KEYS.writeBudget, JSON.stringify({ day: budget.day, writes: budget.writes }), { expirationTtl: WRITE_BUDGET_TTL_SECONDS });
  } catch (error) {
    if (isKvLimitError(error)) markBudgetExhausted(budget);
  }
}

async function recordWrite(env: Env, nowMs: number): Promise<WriteBudgetState> {
  const budget = await getWriteBudget(env, nowMs);
  budget.writes += 1;
  budget.unflushed += 1;
  if (budget.unflushed >= WRITE_BUDGET_FLUSH_EVERY) {
    budget.unflushed = 0;
    budget.writes += 1;
    await persistWriteBudget(env, budget);
  }
  return budget;
}

/** Best-effort single KV write; never throws, records the write budget and marks limit errors. */
async function writeKVJson(env: Env, key: string, value: unknown, nowMs: number, expirationTtl?: number): Promise<WriteOutcome> {
  const budget = await getWriteBudget(env, nowMs);
  if (budget.exhausted) return { ok: false, limitReached: true };
  await recordWrite(env, nowMs);
  if (budget.exhausted) return { ok: false, limitReached: true };
  try {
    await env.SRBIJAVOZ_KV.put(key, JSON.stringify(value), expirationTtl ? { expirationTtl } : undefined);
    return { ok: true, limitReached: false };
  } catch (error) {
    const limitReached = isKvLimitError(error);
    if (limitReached) markBudgetExhausted(budget);
    return { ok: false, limitReached };
  }
}

function pollIntervalMs(baseMs: number, budget: WriteBudgetState): number {
  if (budget.exhausted || budget.writes >= POLL_WRITE_BUDGET) return Number.POSITIVE_INFINITY;
  const ratio = budget.writes / POLL_WRITE_BUDGET;
  if (ratio >= 0.9) return baseMs * 8;
  if (ratio >= 0.75) return baseMs * 4;
  if (ratio >= 0.5) return baseMs * 2;
  return baseMs;
}

function getPollMemory(env: Env): PollMemory {
  let memory = pollMemory.get(env.SRBIJAVOZ_KV);
  if (!memory) {
    memory = {};
    pollMemory.set(env.SRBIJAVOZ_KV, memory);
  }
  return memory;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (isRecord(value)) {
    const sorted: RecordValue = {};
    for (const key of Object.keys(value).sort()) sorted[key] = stableValue(value[key]);
    return sorted;
  }
  return value;
}

function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

function hashContent(value: unknown): string {
  return hashString(JSON.stringify(stableValue(value)));
}

function liveContentHash(updates: LiveUpdate[], notices: NewsArticle[], available: boolean, failureCode?: NewsFailureCode): string {
  return hashContent({ kind: 'live', updates, notices, available, failureCode: failureCode ?? null });
}

function newsContentHash(items: NewsArticle[], available: boolean, failureCode?: NewsFailureCode): string {
  return hashContent({ kind: 'news', items, available, failureCode: failureCode ?? null });
}

function jsonResponse(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function optionsResponse(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function belgradeParts(date: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Belgrade',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  const weekdayName = get('weekday');
  const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[weekdayName] ?? -1;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday,
  };
}

function normalize(value: unknown): string {
  return String(value ?? '')
    .replace(/[А-Яа-яЂђЈјЉљЊњЋћЏџ]/g, (letter) => CYRILLIC_TO_LATIN[letter] ?? letter)
    .toLocaleLowerCase('sr-Latn')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'dj')
    .replace(/\s+/g, ' ')
    .trim();
}

/** News is accepted only from Srbija Voz's HTTPS domain; w3.srbvoz.rs is not used for news. */
export function officialSrbijaVozUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && ['srbijavoz.rs', 'www.srbijavoz.rs', 'srbvoz.rs', 'www.srbvoz.rs'].includes(url.hostname.toLowerCase())
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

const TRAIN_NOUN = String.raw`voz(?:|a|u|om|ovi|ova|ove|ovima|evima)`;
const TRAIN_DISRUPTION = new RegExp(
  String.raw`\b(?:otkaz\w*|obustav\w*)\s+(?:(?:je|su|svi|svih|pojedini|pojedinih|odredjeni|odredjenih)\s+){0,3}\b${TRAIN_NOUN}\b|\b${TRAIN_NOUN}\b\s+(?:je\s+)?(?:otkaz\w*|obustav\w*)\b`,
);
const STATION_PASSENGER_CONTEXT = /\bstanic\w*\b.{0,60}\b(?:putnik\w*|ulazak|izlazak|ukrc\w*|iskrc\w*|peron\w*)\b|\b(?:putnik\w*|ulazak|izlazak|ukrc\w*|iskrc\w*|peron\w*)\b.{0,60}\bstanic\w*\b/;
const REPLACEMENT_TRANSPORT = /\b(?:alternativn\w*|zamensk\w*) prevoz\w*\b|\bautobus\w* prevoz\w* (?:umesto|zbog)\b/;
const ORGANIZED_TRAFFIC_CHANGE = /\b(?:izmen\w*|promen\w*) (?:u )?organizacij\w* (?:saobrac\w*|voz\w*)/;
const EXPLICIT_TRAFFIC_CHANGE =
  /\b(?:ne saobrac\w*|uspostavljanj\w* saobrac\w*|(?:obustav\w*|prekid\w*|zatvaranj\w*|zatvoren\w*).{0,60}(?:saobrac\w*|prug\w*|relacij\w*|linij\w*)|(?:saobrac\w*|prug\w*|relacij\w*|linij\w*).{0,60}(?:obustav\w*|prekid\w*|zatvaranj\w*|zatvoren\w*))\b/;
const TICKET_OR_SALES_CONTEXT = /\b(?:kart\w*|karat\w*|prodaj\w*|cen\w*|blagajn\w*|rezervacij\w*)\b/;
const MOVEMENT_CONTEXT = new RegExp(String.raw`\b(?:saobrac\w*|${TRAIN_NOUN}|prug\w*|relacij\w*|linij\w*|stanic\w*|putnick\w*|polazak\w*|dolas\w*|prevoz\w*|autobus\w*|kolosek\w*)\b`);

/** Conservative port of the app's allowlist-style critical-service-news classifier. */
export function isCriticalServiceNotice(article: Pick<NewsArticle, 'title' | 'excerpt'>): boolean {
  const text = normalize(`${article.title} ${article.excerpt}`);
  if (!text || (/\bteretn\w*/.test(text) && !/\bputnick\w*/.test(text))) return false;
  const criticalChange =
    /\botkaz\w*|\bobustav\w*|\bzatvaranj\w*|\bzatvoren\w*|\bprekid\w*|\bne saobrac\w*|\bzaustavlj\w*/.test(text) ||
    ORGANIZED_TRAFFIC_CHANGE.test(text) ||
    REPLACEMENT_TRANSPORT.test(text) ||
    /\buspostavljanj\w* saobrac\w*/.test(text);
  if (!criticalChange || !MOVEMENT_CONTEXT.test(text)) return false;
  if (
    TICKET_OR_SALES_CONTEXT.test(text) &&
    !EXPLICIT_TRAFFIC_CHANGE.test(text) &&
    !REPLACEMENT_TRANSPORT.test(text) &&
    !ORGANIZED_TRAFFIC_CHANGE.test(text) &&
    !STATION_PASSENGER_CONTEXT.test(text) &&
    !TRAIN_DISRUPTION.test(text)
  )
    return false;
  return true;
}

function normalizeNewsPosts(value: unknown): NewsArticle[] {
  return parseOfficialWordPressNews(value).items;
}

function normalizeNewsRss(value: string): NewsArticle[] {
  return parseOfficialRssNews(value).items;
}

const EMPTY_NEWS: NewsCache = { items: [], fetchedAt: null, available: false, lastAttemptAt: null };
const EMPTY_LIVE: LiveCache = {
  updates: [],
  notices: [],
  fetchedAt: null,
  available: false,
  lastAttemptAt: null,
  source: OFFICIAL_LIVE_SOURCE,
};

async function getLiveCache(env: Env): Promise<LiveCache> {
  const value = await readKVJson<unknown>(env, KV_KEYS.live, null);
  if (!isRecord(value) || value.source !== OFFICIAL_LIVE_SOURCE) return { ...EMPTY_LIVE };
  const failureCode = value.failureCode === 'source-blocked' || value.failureCode === 'source-unavailable' ? value.failureCode : undefined;
  return {
    updates: Array.isArray(value.updates) ? (value.updates as LiveUpdate[]) : [],
    notices: Array.isArray(value.notices) ? (value.notices as NewsArticle[]) : [],
    fetchedAt: typeof value.fetchedAt === 'number' && Number.isFinite(value.fetchedAt) ? value.fetchedAt : null,
    available: value.available === true,
    lastAttemptAt: typeof value.lastAttemptAt === 'number' && Number.isFinite(value.lastAttemptAt) ? value.lastAttemptAt : null,
    source: OFFICIAL_LIVE_SOURCE,
    ...(failureCode ? { failureCode } : {}),
    ...(typeof value.contentHash === 'string' ? { contentHash: value.contentHash } : {}),
  };
}

async function fetchOfficialInfoNotices(): Promise<NewsArticle[]> {
  const response = await fetch(OFFICIAL_INFO_URL, {
    headers: {
      Accept: 'application/json',
      Cookie: 'rstr_script=lat',
      'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
    },
    redirect: 'manual',
  });
  if (!response.ok) {
    const error = new Error(`Official info feed HTTP ${response.status}`) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  const feed = parseOfficialInfoPosts(await response.json(), Date.now());
  if (feed.items.length === 0) throw new Error('Official info feed returned no valid posts');
  return feed.items;
}

/** Poll Srbija Voz's official `info_post` notices; write the result and attempt marker together once. */
async function pollOfficialLive(env: Env, now: Date): Promise<PollOutcome> {
  const nowMs = now.getTime();
  const cached = await getLiveCache(env);
  const budget = await getWriteBudget(env, nowMs);
  const interval = pollIntervalMs(LIVE_POLL_INTERVAL_MS, budget);
  const idle: PollOutcome = { attempted: false, wrote: false, writeFailed: false, paused: !Number.isFinite(interval) };
  if (!Number.isFinite(interval)) return idle;
  const memory = getPollMemory(env);
  const lastAttempt = Math.max(cached.lastAttemptAt ?? 0, memory.live ?? 0);
  if (lastAttempt > 0 && nowMs - lastAttempt < interval) return idle;
  memory.live = nowMs;

  let next: LiveCache;
  try {
    const notices = await fetchOfficialInfoNotices();
    const updates = infoPostsToLiveUpdates(notices, nowMs, LIVE_MAX_AGE_MS);
    next = {
      updates,
      notices,
      fetchedAt: nowMs,
      available: true,
      lastAttemptAt: nowMs,
      source: OFFICIAL_LIVE_SOURCE,
      contentHash: liveContentHash(updates, notices, true),
    };
  } catch (error) {
    const status = (error as { status?: number }).status;
    const failureCode: NewsFailureCode = status !== undefined && [401, 403, 406, 429].includes(status) ? 'source-blocked' : 'source-unavailable';
    const stillFresh = cached.fetchedAt !== null && nowMs - cached.fetchedAt <= LIVE_MAX_AGE_MS;
    next = {
      ...cached,
      available: stillFresh,
      lastAttemptAt: nowMs,
      failureCode,
      contentHash: liveContentHash(cached.updates, cached.notices, stillFresh, failureCode),
    };
  }

  const heartbeatDue = cached.lastAttemptAt === null || nowMs - cached.lastAttemptAt >= CACHE_HEARTBEAT_MS;
  if (!heartbeatDue && cached.contentHash === next.contentHash && cached.available === next.available) {
    return { attempted: true, wrote: false, writeFailed: false, paused: false };
  }
  const outcome = await writeKVJson(env, KV_KEYS.live, next, nowMs, 7 * 24 * 60 * 60);
  return { attempted: true, wrote: outcome.ok, writeFailed: !outcome.ok, paused: false };
}

function isQuietHours(now: Date, quiet: QuietHours): boolean {
  if (quiet.enabled !== true) return false;
  const hour = belgradeParts(now).hour;
  const start = Number.isInteger(quiet.startHour) ? Number(quiet.startHour) : 22;
  const end = Number.isInteger(quiet.endHour) ? Number(quiet.endHour) : 7;
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

async function getSubscriptions(env: Env): Promise<PushSubscription[]> {
  const value = await readKVJson<unknown>(env, KV_KEYS.subscriptions, []);
  return Array.isArray(value) ? value.filter((item): item is PushSubscription => isRecord(item) && typeof item.token === 'string') : [];
}

type ExpoPushResult = { sent: boolean; invalidToken: boolean; ticketId?: string };
type ExpoReceipt = { status?: string; details?: { error?: string } };

async function sendExpoPush(token: string, title: string, body: string, data: Record<string, unknown>): Promise<ExpoPushResult> {
  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify([{ to: token, sound: 'default', priority: 'high', title, body, data }]),
    });
    if (!response.ok) return { sent: false, invalidToken: false };
    const result = (await response.json()) as { data?: Array<{ status?: string; id?: string; details?: { error?: string } }> };
    const ticket = result.data?.[0];
    if (ticket?.status === 'error') return { sent: false, invalidToken: ticket.details?.error === 'DeviceNotRegistered' };
    if (ticket?.status !== 'ok') return { sent: false, invalidToken: false };
    return { sent: true, invalidToken: false, ...(typeof ticket.id === 'string' && ticket.id ? { ticketId: ticket.id } : {}) };
  } catch {
    return { sent: false, invalidToken: false };
  }
}

async function fetchExpoReceipts(ids: string[]): Promise<Record<string, ExpoReceipt> | null> {
  try {
    const response = await fetch(EXPO_RECEIPTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!response.ok) return null;
    const result = (await response.json()) as { data?: unknown };
    if (!isRecord(result.data)) return null;
    return result.data as Record<string, ExpoReceipt>;
  } catch {
    return null;
  }
}

async function removeSubscriptionsByToken(env: Env, tokens: Set<string>, nowMs: number): Promise<void> {
  if (tokens.size === 0) return;
  const subscriptions = await getSubscriptions(env);
  const remaining = subscriptions.filter((subscriber) => !tokens.has(subscriber.token));
  if (remaining.length === subscriptions.length) return;
  await writeKVJson(env, KV_KEYS.subscriptions, remaining, nowMs, 365 * 24 * 60 * 60);
}

async function pollOfficialNews(env: Env, now: Date): Promise<PollOutcome> {
  const nowMs = now.getTime();
  const cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
  const budget = await getWriteBudget(env, nowMs);
  const interval = pollIntervalMs(NEWS_POLL_INTERVAL_MS, budget);
  const idle: PollOutcome = { attempted: false, wrote: false, writeFailed: false, paused: !Number.isFinite(interval) };
  if (!Number.isFinite(interval)) return idle;
  const liveCached = await getLiveCache(env);
  const liveUsable = liveCached.available && liveCached.fetchedAt !== null && nowMs - liveCached.fetchedAt <= LIVE_MAX_AGE_MS;
  const memory = getPollMemory(env);
  const lastAttempt = Math.max(cached.lastAttemptAt ?? 0, memory.news ?? 0);
  const retryBlocked = lastAttempt > 0 && nowMs - lastAttempt < interval;
  // If the regular news cache is empty but official live notices are available,
  // serve those immediately instead of waiting for the retry window; degraded polling always respects the interval.
  if (retryBlocked && (cached.available || !liveUsable || interval > NEWS_POLL_INTERVAL_MS)) {
    return { attempted: false, wrote: false, writeFailed: false, paused: false };
  }
  memory.news = nowMs;

  // The info feed powers both the news tab and live status, so refresh it first.
  const livePoll = await pollOfficialLive(env, now);
  if (livePoll.paused || livePoll.writeFailed) {
    const afterLive = await getWriteBudget(env, nowMs);
    if (afterLive.exhausted || afterLive.writes >= POLL_WRITE_BUDGET) {
      return { attempted: true, wrote: livePoll.wrote, writeFailed: livePoll.writeFailed, paused: true };
    }
  }
  const live = await getLiveCache(env);

  let regular: NewsArticle[] = [];
  let regularAvailable = false;
  let regularFailure: NewsFailureCode = 'source-unavailable';
  try {
    const response = await fetch(OFFICIAL_NEWS_URL, {
      headers: {
        Accept: 'application/json',
        Cookie: 'rstr_script=lat',
        'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
      },
      redirect: 'manual',
    });
    if (!response.ok) {
      if ([401, 403, 406, 429].includes(response.status)) regularFailure = 'source-blocked';
      throw new Error(`Official WordPress news HTTP ${response.status}`);
    }
    regular = normalizeNewsPosts(await response.json());
    if (regular.length === 0) throw new Error('Official WordPress news returned no valid posts');
    regularAvailable = true;
  } catch {
    try {
      const response = await fetch(OFFICIAL_NEWS_RSS_URL, {
        headers: {
          Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
          Cookie: 'rstr_script=lat',
          'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
        },
        redirect: 'manual',
      });
      if (!response.ok) {
        if ([401, 403, 406, 429].includes(response.status)) regularFailure = 'source-blocked';
        throw new Error(`Official RSS news HTTP ${response.status}`);
      }
      regular = normalizeNewsRss(await response.text());
      regularAvailable = regular.length > 0;
    } catch {
      regularAvailable = false;
    }
  }

  const liveFresh = live.available && live.fetchedAt !== null && nowMs - live.fetchedAt <= LIVE_MAX_AGE_MS;
  const merged = mergeNewsFeeds(
    {
      items: regular,
      fetchedAt: regularAvailable ? nowMs : null,
      available: regularAvailable,
      isStale: !regularAvailable,
      ...(regularAvailable ? {} : { failureCode: regularFailure }),
    },
    {
      items: live.notices,
      fetchedAt: live.fetchedAt,
      available: liveFresh,
      isStale: !liveFresh,
      ...(live.failureCode ? { failureCode: live.failureCode } : {}),
    },
  );
  let next: NewsCache;
  let criticalNew: NewsArticle[] = [];
  if (!merged.available || merged.items.length === 0) {
    const failureCode = merged.failureCode ?? (regularFailure === 'source-blocked' || live.failureCode === 'source-blocked' ? 'source-blocked' : 'source-unavailable');
    next = {
      ...cached,
      available: false,
      lastAttemptAt: nowMs,
      failureCode,
      contentHash: newsContentHash(cached.items, false, failureCode),
    };
  } else {
    const seen = new Set(cached.items.map((article) => article.id));
    criticalNew =
      cached.fetchedAt === null
        ? []
        : merged.items.filter((article) => {
            const publishedAt = Date.parse(article.publishedAt);
            return (
              !seen.has(article.id) &&
              Number.isFinite(publishedAt) &&
              publishedAt > cached.fetchedAt! &&
              publishedAt <= nowMs &&
              nowMs - publishedAt <= NEWS_MAX_AGE_MS &&
              isCriticalServiceNotice(article)
            );
          });
    next = {
      items: merged.items,
      fetchedAt: merged.fetchedAt ?? nowMs,
      available: true,
      lastAttemptAt: nowMs,
      ...(merged.failureCode ? { failureCode: merged.failureCode } : {}),
      contentHash: newsContentHash(merged.items, true, merged.failureCode),
    };
  }

  const heartbeatDue = cached.lastAttemptAt === null || nowMs - cached.lastAttemptAt >= CACHE_HEARTBEAT_MS;
  const unchanged = !heartbeatDue && cached.contentHash === next.contentHash && cached.available === next.available;
  if (!unchanged) {
    const outcome = await writeKVJson(env, KV_KEYS.news, next, nowMs, 7 * 24 * 60 * 60);
    if (!outcome.ok) return { attempted: true, wrote: livePoll.wrote, writeFailed: true, paused: false };
  }

  let writeFailed = livePoll.writeFailed;
  if (criticalNew.length) {
    const subscriptions = (await getSubscriptions(env)).filter((subscription) => subscription.enabled !== false);
    if (subscriptions.length) {
      const queue = await readKVJson<Record<string, NewsPushPending>>(env, KV_KEYS.newsQueue, {});
      let queued = false;
      for (const article of criticalNew) {
        if (queue[String(article.id)]) continue;
        queue[String(article.id)] = {
          article,
          tokens: [...new Set(subscriptions.map((subscription) => subscription.token))],
          delivered: [],
          lastAttemptAt: {},
        };
        queued = true;
      }
      if (queued) {
        const queueOutcome = await writeKVJson(env, KV_KEYS.newsQueue, queue, nowMs, 7 * 24 * 60 * 60);
        if (!queueOutcome.ok) writeFailed = true;
      }
    }
  }
  return { attempted: true, wrote: livePoll.wrote || !unchanged, writeFailed, paused: false };
}

function isPendingPushReceipt(value: unknown): value is PendingPushReceipt {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0 && typeof value.token === 'string' && typeof value.sentAt === 'number' && Number.isFinite(value.sentAt);
}

async function sendQueuedOfficialNewsPushes(env: Env, now: Date): Promise<void> {
  const nowMs = now.getTime();
  const budget = await getWriteBudget(env, nowMs);
  if (budget.exhausted || budget.writes >= POLL_WRITE_BUDGET) return;
  const queue = await readKVJson<Record<string, NewsPushPending>>(env, KV_KEYS.newsQueue, {});
  const subscriptions = await getSubscriptions(env);
  const invalidTokens = new Set<string>();
  let changed = false;
  for (const [articleId, pending] of Object.entries(queue)) {
    const article = pending?.article;
    const publishedAt = article ? Date.parse(article.publishedAt) : Number.NaN;
    if (
      !article ||
      String(article.id) !== articleId ||
      !officialSrbijaVozUrl(article.url) ||
      !Number.isFinite(publishedAt) ||
      nowMs - publishedAt > NEWS_MAX_AGE_MS ||
      !isCriticalServiceNotice(article)
    ) {
      delete queue[articleId];
      changed = true;
      continue;
    }
    const delivered = new Set(Array.isArray(pending.delivered) ? pending.delivered : []);
    pending.lastAttemptAt = isRecord(pending.lastAttemptAt) ? (pending.lastAttemptAt as Record<string, number>) : {};

    if (Array.isArray(pending.receipts)) {
      const validReceipts = pending.receipts.filter(isPendingPushReceipt);
      if (validReceipts.length !== pending.receipts.length) changed = true;
      const unexpired = validReceipts.filter((receipt) => nowMs - receipt.sentAt < EXPO_RECEIPT_MAX_AGE_MS);
      if (unexpired.length !== validReceipts.length) changed = true;
      pending.receipts = unexpired;
      const due = unexpired.filter((receipt) => nowMs - receipt.sentAt >= EXPO_RECEIPT_DELAY_MS);
      const lastReceiptAttempt = Number(pending.receiptsAttemptAt ?? 0);
      if (due.length > 0 && nowMs - lastReceiptAttempt >= EXPO_RECEIPT_DELAY_MS) {
        pending.receiptsAttemptAt = nowMs;
        changed = true;
        const receipts = await fetchExpoReceipts(due.map((receipt) => receipt.id));
        if (receipts) {
          const resolved = new Set<string>();
          for (const receipt of due) {
            const status = receipts[receipt.id];
            if (!status) continue;
            resolved.add(receipt.id);
            if (status.status === 'error' && status.details?.error === 'DeviceNotRegistered') {
              invalidTokens.add(receipt.token);
              delivered.add(receipt.token);
            }
          }
          if (resolved.size > 0) pending.receipts = pending.receipts.filter((receipt) => !resolved.has(receipt.id));
        }
      }
      if (pending.receipts.length === 0) delete pending.receipts;
    }

    for (const token of pending.tokens) {
      if (delivered.has(token)) continue;
      const subscription = subscriptions.find((item) => item.token === token);
      if (!subscription || subscription.enabled === false) {
        delivered.add(token);
        changed = true;
        continue;
      }
      if (isQuietHours(now, subscription.quietHours)) continue;
      const lastAttempt = Number(pending.lastAttemptAt[token] ?? 0);
      if (nowMs - lastAttempt < 5 * 60_000) continue;
      pending.lastAttemptAt[token] = nowMs;
      const body = article.excerpt ? `${article.title} — ${article.excerpt}` : article.title;
      const sent = await sendExpoPush(subscription.token, 'Važna promena saobraćaja', body.slice(0, 240), {
        type: 'official-news',
        articleId: article.id,
        url: article.url,
      });
      if (sent.sent) {
        delivered.add(token);
        if (sent.ticketId) {
          pending.receipts = Array.isArray(pending.receipts) ? pending.receipts : [];
          pending.receipts.push({ id: sent.ticketId, token, sentAt: nowMs });
        }
      } else if (sent.invalidToken) {
        invalidTokens.add(token);
        delivered.add(token);
      }
      changed = true;
    }
    pending.delivered = [...delivered];
    const receiptsPending = Array.isArray(pending.receipts) && pending.receipts.length > 0;
    if (pending.tokens.every((token) => delivered.has(token)) && !receiptsPending) {
      delete queue[articleId];
      changed = true;
    }
  }
  if (invalidTokens.size > 0) await removeSubscriptionsByToken(env, invalidTokens, nowMs);
  if (changed) await writeKVJson(env, KV_KEYS.newsQueue, queue, nowMs, 7 * 24 * 60 * 60);
}

async function runScheduledWork(env: Env, now: Date): Promise<void> {
  if (now.getUTCMinutes() === 0) await pruneRateLimits(env, now.getTime());
  try {
    await pollOfficialNews(env, now);
  } catch {
    // Keep cached state; the next cron tick retries.
  }
  try {
    await sendQueuedOfficialNewsPushes(env, now);
  } catch {
    // Push delivery is best-effort; never fail the scheduled invocation.
  }
}

function isTrustedExpoToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_EXPO_TOKEN_LENGTH && EXPO_TOKEN_PATTERN.test(value);
}

function numberList(value: unknown, max = MAX_NUMBER_LIST): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is number => typeof item === 'number' && Number.isInteger(item) && item > 0))].slice(0, max);
}

function sanitizePushRoutes(value: unknown): PushRoute[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((route, index) => {
      if (!isRecord(route) || typeof route.from !== 'string' || typeof route.to !== 'string' || route.from === route.to) return [];
      if (typeof route.departureTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(route.departureTime)) return [];
      const number = (input: unknown, fallback: number, min: number, max: number): number => {
        const parsed = Number(input);
        return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : fallback;
      };
      return [
        {
          id: typeof route.id === 'string' && route.id.trim() ? route.id.trim().slice(0, 64) : `route-${index}`,
          name: typeof route.name === 'string' ? route.name.trim().slice(0, 80) : '',
          from: route.from.slice(0, 64),
          to: route.to.slice(0, 64),
          departureTime: route.departureTime,
          warnMinutes: number(route.warnMinutes, 10, 1, 120),
          walkMinutes: number(route.walkMinutes, 5, 0, 120),
          enabled: route.enabled !== false,
          numbers: numberList(route.numbers, 10),
        },
      ];
    })
    .slice(0, 20);
}

function sanitizeSubscription(value: unknown, now: number): PushSubscription | null {
  if (!isRecord(value) || !isTrustedExpoToken(value.token)) return null;
  const rawQuiet = isRecord(value.quietHours) ? value.quietHours : {};
  const startHour = Number.isInteger(rawQuiet.startHour) && Number(rawQuiet.startHour) >= 0 && Number(rawQuiet.startHour) <= 23 ? Number(rawQuiet.startHour) : 22;
  const endHour = Number.isInteger(rawQuiet.endHour) && Number(rawQuiet.endHour) >= 0 && Number(rawQuiet.endHour) <= 23 ? Number(rawQuiet.endHour) : 7;
  const watchedTrips = Array.isArray(value.watchedTrips)
    ? value.watchedTrips
        .flatMap((item) => {
          if (!isRecord(item) || typeof item.number !== 'number' || !Number.isInteger(item.number) || item.number <= 0 || typeof item.arriveMin !== 'number' || !Number.isFinite(item.arriveMin))
            return [];
          return [{ number: item.number, arriveMin: item.arriveMin, stationName: typeof item.stationName === 'string' ? item.stationName.slice(0, 100) : '' }];
        })
        .slice(0, MAX_NUMBER_LIST)
    : [];
  const myRoute = isRecord(value.myRoute) ? value.myRoute : null;
  const routes = sanitizePushRoutes(value.routes);
  const routeNumbers = routes.filter((route) => route.enabled).flatMap((route) => route.numbers);
  return {
    token: value.token,
    enabled: value.enabled !== false,
    myRoute,
    routes,
    trackedNumbers: numberList(value.trackedNumbers),
    watchedNumbers: numberList(value.watchedNumbers),
    watchedTrips,
    myRouteNumbers: numberList([...(Array.isArray(value.myRouteNumbers) ? value.myRouteNumbers : []), ...routeNumbers], 100),
    quietHours: { enabled: rawQuiet.enabled === true, startHour, endHour },
    updatedAt: now,
  };
}

async function handlePushSubscription(request: Request, env: Env): Promise<Response> {
  if (env.API_KEY && request.headers.get('X-API-Key') !== env.API_KEY) return jsonResponse({ error: 'unauthorized' }, 401);
  const declaredLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return jsonResponse({ error: 'body too large' }, 413);
  const nowMs = Date.now();
  const ipHash = await hashClientAddress(clientAddress(request));
  const rate = await checkRateLimit(env, `push-ip:${ipHash}`, MAX_PUSH_REQUESTS_PER_IP_PER_MINUTE, nowMs);
  if (rate.status === 'unavailable') return jsonResponse({ error: 'rate limiter unavailable' }, 503, { 'Retry-After': String(rate.retryAfterSec) });
  if (rate.status === 'limited') return jsonResponse({ error: 'rate limit exceeded' }, 429, { 'Retry-After': String(rate.retryAfterSec) });
  const bodyResult = await readBoundedBody(request, MAX_BODY_BYTES);
  if (!bodyResult.ok) return bodyResult.tooLarge ? jsonResponse({ error: 'body too large' }, 413) : jsonResponse({ error: 'invalid body' }, 400);
  let body: unknown;
  try {
    body = JSON.parse(bodyResult.text) as unknown;
  } catch {
    return jsonResponse({ error: 'invalid JSON' }, 400);
  }
  const subscription = sanitizeSubscription(body, nowMs);
  if (!subscription) return jsonResponse({ error: 'valid Expo token is required' }, 400);
  const budget = await getWriteBudget(env, nowMs);
  if (budget.exhausted || budget.writes >= SUBSCRIPTION_WRITE_SOFT_LIMIT) return jsonResponse({ error: 'storage limit reached' }, 503);
  const subscriptions = await getSubscriptions(env);
  const index = subscriptions.findIndex((item) => item.token === subscription.token);
  if (index < 0) {
    if (subscriptions.filter((item) => item.clientHash === ipHash).length >= MAX_SUBSCRIPTIONS_PER_IP) {
      return jsonResponse({ error: 'subscription limit for this client reached' }, 429);
    }
    if (subscriptions.length >= MAX_SUBSCRIPTIONS) return jsonResponse({ error: 'subscription limit reached' }, 429);
    subscriptions.push({ ...subscription, clientHash: ipHash });
  } else {
    subscriptions[index] = { ...subscription, clientHash: subscriptions[index].clientHash ?? ipHash };
  }
  const outcome = await writeKVJson(env, KV_KEYS.subscriptions, subscriptions, nowMs, 365 * 24 * 60 * 60);
  if (!outcome.ok) return jsonResponse({ error: outcome.limitReached ? 'storage limit reached' : 'storage temporarily unavailable' }, 503);
  return jsonResponse({ ok: true });
}

function newsResponse(cache: NewsCache, now: Date, degraded = false) {
  const fresh = cache.fetchedAt !== null && now.getTime() - cache.fetchedAt <= NEWS_MAX_AGE_MS;
  const available = cache.available && fresh;
  const stale = !available || degraded;
  return {
    items: cache.items,
    fetchedAt: cache.fetchedAt,
    available,
    isStale: stale,
    stale,
    failureCode: available ? null : (cache.failureCode ?? 'source-unavailable'),
  };
}

function liveResponse(cache: LiveCache, now: Date, degraded = false): LivePayload {
  const fresh = cache.fetchedAt !== null && now.getTime() - cache.fetchedAt <= LIVE_MAX_AGE_MS;
  const available = cache.available && fresh;
  return {
    updates: available ? cache.updates : [],
    fetchedAt: cache.fetchedAt ?? now.getTime(),
    feedConfigured: true,
    available,
    stale: !available || degraded,
    source: available ? OFFICIAL_LIVE_SOURCE : 'unavailable',
  };
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return optionsResponse();
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') {
    const news = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
    const live = await getLiveCache(env);
    const liveFresh = live.available && live.fetchedAt !== null && Date.now() - live.fetchedAt <= LIVE_MAX_AGE_MS;
    const subscriptions = await getSubscriptions(env);
    const budget = await getWriteBudget(env, Date.now());
    return jsonResponse({
      ok: true,
      feedConfigured: true,
      liveMode: liveFresh ? 'official' : 'unavailable',
      liveFetchedAt: live.fetchedAt,
      liveUpdates: liveFresh ? live.updates.length : 0,
      liveFailureCode: live.failureCode ?? null,
      newsConfigured: true,
      newsFetchedAt: news.fetchedAt,
      newsFailureCode: news.failureCode ?? null,
      subscriptions: subscriptions.length,
      writeBudget: { day: budget.day, writes: budget.writes, pollLimit: POLL_WRITE_BUDGET, exhausted: budget.exhausted },
      timetableSource: 'bundled',
    });
  }
  if (request.method === 'GET' && url.pathname === '/live') {
    const now = new Date();
    let outcome: PollOutcome = { attempted: false, wrote: false, writeFailed: false, paused: false };
    try {
      outcome = await pollOfficialLive(env, now);
    } catch {
      outcome = { ...outcome, writeFailed: true };
    }
    return jsonResponse(liveResponse(await getLiveCache(env), now, outcome.writeFailed || outcome.paused));
  }
  if (request.method === 'GET' && url.pathname === '/news') {
    const now = new Date();
    let outcome: PollOutcome = { attempted: false, wrote: false, writeFailed: false, paused: false };
    let cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
    if (cached.fetchedAt === null || !cached.available) {
      try {
        outcome = await pollOfficialNews(env, now);
      } catch {
        outcome = { ...outcome, writeFailed: true };
      }
      cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
    }
    const budget = await getWriteBudget(env, now.getTime());
    const degraded = outcome.writeFailed || outcome.paused || budget.exhausted || budget.writes >= POLL_WRITE_BUDGET;
    return jsonResponse(newsResponse(cached, now, degraded));
  }
  if (request.method === 'GET' && url.pathname === '/reliability') {
    const trainNumber = Number(url.searchParams.get('train'));
    const hour = url.searchParams.has('hour') ? Number(url.searchParams.get('hour')) : undefined;
    if (!Number.isInteger(trainNumber) || trainNumber <= 0) return jsonResponse({ error: 'train query is required' }, 400);
    if (hour !== undefined && (!Number.isInteger(hour) || hour < 0 || hour > 23)) return jsonResponse({ error: 'hour must be an integer from 0 to 23' }, 400);
    // Reliability history is recorded client-side; this Worker keeps no live observations.
    return jsonResponse({ count: 0, delayedCount: 0, cancelledCount: 0, pctDelayed: 0, avgDelayMin: 0 });
  }
  if (request.method === 'GET' && url.pathname === '/timetable-version') {
    return jsonResponse({ version: TIMETABLE_VERSION, validFrom: BUNDLED_TIMETABLE.validFrom, validTo: BUNDLED_TIMETABLE.validTo });
  }
  if (request.method === 'GET' && url.pathname === '/timetable') {
    return jsonResponse({ ...BUNDLED_TIMETABLE, version: TIMETABLE_VERSION });
  }
  if (request.method === 'POST' && url.pathname === '/push-subscriptions') return handlePushSubscription(request, env);
  return jsonResponse({ error: 'not found' }, 404);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
  scheduled(controller: ScheduledControllerLike, env: Env, context: ExecutionContextLike): void {
    context.waitUntil(runScheduledWork(env, new Date(controller.scheduledTime)));
  },
};
