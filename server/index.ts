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
  source: 'official-info-post' | 'unavailable';
};

type KVNamespaceLike = {
  get(key: string, type?: 'text' | 'json'): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

export type Env = {
  SRBIJAVOZ_KV: KVNamespaceLike;
  /** Optional shared key for the write-only push-subscription endpoint. */
  API_KEY?: string;
};

type ExecutionContextLike = { waitUntil(promise: Promise<unknown>): void };
type ScheduledControllerLike = { scheduledTime: number; cron: string };
type NewsArticle = { id: number; title: string; excerpt: string; publishedAt: string; url: string };
type NewsFailureCode = 'source-blocked' | 'source-unavailable';
type NewsCache = { items: NewsArticle[]; fetchedAt: number | null; available: boolean; lastAttemptAt: number | null; failureCode?: NewsFailureCode };
type LiveCache = {
  updates: LiveUpdate[];
  notices: NewsArticle[];
  fetchedAt: number | null;
  available: boolean;
  lastAttemptAt: number | null;
  source: 'official-info-post';
  failureCode?: NewsFailureCode;
};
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
};
type NewsPushPending = {
  article: NewsArticle;
  tokens: string[];
  delivered: string[];
  lastAttemptAt: Record<string, number>;
};

type RecordValue = Record<string, unknown>;

const BUNDLED_TIMETABLE = bundledTimetable as PublishedTimetable;
const TIMETABLE_VERSION = BUNDLED_TIMETABLE.version ?? '2026/2027 BG:VOZ · official PDF timetable';
const OFFICIAL_NEWS_URL = 'https://srbijavoz.rs/wp-json/wp/v2/posts?per_page=20&_fields=id,date,date_gmt,link,title,excerpt,categories&rstr_script=lat';
const OFFICIAL_NEWS_RSS_URL = 'https://srbijavoz.rs/feed/?rstr_script=lat';
const OFFICIAL_INFO_URL = 'https://www.srbvoz.rs/wp-json/wp/v2/info_post?per_page=30&rstr_script=lat&_fields=id,date,date_gmt,link,title,content';
const OFFICIAL_LIVE_SOURCE = 'official-info-post' as const;
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const NEWS_POLL_INTERVAL_MS = 15 * 60_000;
const LIVE_POLL_INTERVAL_MS = 2 * 60_000;
const NEWS_MAX_AGE_MS = 24 * 60 * 60_000;
const LIVE_MAX_AGE_MS = 24 * 60 * 60_000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_SUBSCRIPTIONS = 500;
const MAX_NUMBER_LIST = 100;
const KV_KEYS = {
  subscriptions: 'state:push-subscriptions',
  news: 'state:official-news',
  newsQueue: 'state:official-news-push-queue',
  live: 'state:official-live',
} as const;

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

async function writeKVJson(env: Env, key: string, value: unknown, expirationTtl?: number): Promise<void> {
  await env.SRBIJAVOZ_KV.put(key, JSON.stringify(value), expirationTtl ? { expirationTtl } : undefined);
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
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

/** Poll Srbija Voz's official `info_post` notices and cache derived live updates. */
async function pollOfficialLive(env: Env, now: Date): Promise<void> {
  const cached = await getLiveCache(env);
  const nowMs = now.getTime();
  if (cached.lastAttemptAt !== null && nowMs - cached.lastAttemptAt < LIVE_POLL_INTERVAL_MS) return;
  await writeKVJson(env, KV_KEYS.live, { ...cached, lastAttemptAt: nowMs });
  let failureCode: NewsFailureCode = 'source-unavailable';
  try {
    const notices = await fetchOfficialInfoNotices();
    const updates = infoPostsToLiveUpdates(notices, nowMs, LIVE_MAX_AGE_MS);
    await writeKVJson(
      env,
      KV_KEYS.live,
      {
        updates,
        notices,
        fetchedAt: nowMs,
        available: true,
        lastAttemptAt: nowMs,
        source: OFFICIAL_LIVE_SOURCE,
      },
      7 * 24 * 60 * 60,
    );
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status !== undefined && [401, 403, 406, 429].includes(status)) failureCode = 'source-blocked';
    const stillFresh = cached.fetchedAt !== null && nowMs - cached.fetchedAt <= LIVE_MAX_AGE_MS;
    await writeKVJson(
      env,
      KV_KEYS.live,
      {
        ...cached,
        available: stillFresh,
        lastAttemptAt: nowMs,
        failureCode,
      },
      7 * 24 * 60 * 60,
    );
  }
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

async function sendExpoPush(token: string, title: string, body: string, data: Record<string, unknown>): Promise<boolean> {
  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify([{ to: token, sound: 'default', priority: 'high', title, body, data }]),
    });
    if (!response.ok) return false;
    const result = (await response.json()) as { data?: Array<{ status?: string }> };
    return result.data?.[0]?.status !== 'error';
  } catch {
    return false;
  }
}

async function pollOfficialNews(env: Env, now: Date): Promise<void> {
  const cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
  const nowMs = now.getTime();
  const liveCached = await getLiveCache(env);
  const liveUsable = liveCached.available && liveCached.fetchedAt !== null && nowMs - liveCached.fetchedAt <= LIVE_MAX_AGE_MS;
  const retryBlocked = cached.lastAttemptAt !== null && nowMs - cached.lastAttemptAt < NEWS_POLL_INTERVAL_MS;
  // If the regular news cache is empty but official live notices are available,
  // serve those immediately instead of waiting for the 15-minute retry window.
  if (retryBlocked && (cached.available || !liveUsable)) return;
  await writeKVJson(env, KV_KEYS.news, { ...cached, lastAttemptAt: nowMs });

  // The info feed powers both the news tab and live status, so refresh it first.
  await pollOfficialLive(env, now);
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
  if (!merged.available || merged.items.length === 0) {
    const failureCode = merged.failureCode ?? (regularFailure === 'source-blocked' || live.failureCode === 'source-blocked' ? 'source-blocked' : 'source-unavailable');
    await writeKVJson(env, KV_KEYS.news, { ...cached, available: false, lastAttemptAt: nowMs, failureCode }, 7 * 24 * 60 * 60);
    return;
  }

  const seen = new Set(cached.items.map((article) => article.id));
  const criticalNew =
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
  const next: NewsCache = {
    items: merged.items,
    fetchedAt: merged.fetchedAt ?? nowMs,
    available: true,
    lastAttemptAt: nowMs,
    ...(merged.failureCode ? { failureCode: merged.failureCode } : {}),
  };
  await writeKVJson(env, KV_KEYS.news, next, 7 * 24 * 60 * 60);
  if (criticalNew.length) {
    const subscriptions = (await getSubscriptions(env)).filter((subscription) => subscription.enabled !== false);
    const queue = await readKVJson<Record<string, NewsPushPending>>(env, KV_KEYS.newsQueue, {});
    for (const article of criticalNew) {
      if (subscriptions.length === 0) continue;
      queue[String(article.id)] ??= {
        article,
        tokens: [...new Set(subscriptions.map((subscription) => subscription.token))],
        delivered: [],
        lastAttemptAt: {},
      };
    }
    await writeKVJson(env, KV_KEYS.newsQueue, queue, 7 * 24 * 60 * 60);
  }
}

async function sendQueuedOfficialNewsPushes(env: Env, now: Date): Promise<void> {
  const queue = await readKVJson<Record<string, NewsPushPending>>(env, KV_KEYS.newsQueue, {});
  const subscriptions = await getSubscriptions(env);
  const nowMs = now.getTime();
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
      if (sent) delivered.add(token);
      changed = true;
    }
    pending.delivered = [...delivered];
    if (pending.tokens.every((token) => delivered.has(token))) {
      delete queue[articleId];
      changed = true;
    }
  }
  if (changed) await writeKVJson(env, KV_KEYS.newsQueue, queue, 7 * 24 * 60 * 60);
}

async function runScheduledWork(env: Env, now: Date): Promise<void> {
  await pollOfficialNews(env, now);
  await sendQueuedOfficialNewsPushes(env, now);
}

function isTrustedExpoToken(value: unknown): value is string {
  return typeof value === 'string' && /^ExponentPushToken\[[A-Za-z0-9_-]+\]$/.test(value);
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
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse({ error: 'invalid body' }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) return jsonResponse({ error: 'body too large' }, 413);
  let body: unknown;
  try {
    body = JSON.parse(rawBody || '{}') as unknown;
  } catch {
    return jsonResponse({ error: 'invalid JSON' }, 400);
  }
  const subscription = sanitizeSubscription(body, Date.now());
  if (!subscription) return jsonResponse({ error: 'valid Expo token is required' }, 400);
  const subscriptions = await getSubscriptions(env);
  const index = subscriptions.findIndex((item) => item.token === subscription.token);
  if (index < 0 && subscriptions.length >= MAX_SUBSCRIPTIONS) return jsonResponse({ error: 'subscription limit reached' }, 429);
  if (index < 0) subscriptions.push(subscription);
  else subscriptions[index] = subscription;
  await writeKVJson(env, KV_KEYS.subscriptions, subscriptions, 365 * 24 * 60 * 60);
  return jsonResponse({ ok: true });
}

function newsResponse(cache: NewsCache, now: Date) {
  const fresh = cache.fetchedAt !== null && now.getTime() - cache.fetchedAt <= NEWS_MAX_AGE_MS;
  const available = cache.available && fresh;
  return {
    items: cache.items,
    fetchedAt: cache.fetchedAt,
    available,
    isStale: !available,
    failureCode: available ? null : (cache.failureCode ?? 'source-unavailable'),
  };
}

function liveResponse(cache: LiveCache, now: Date): LivePayload {
  const fresh = cache.fetchedAt !== null && now.getTime() - cache.fetchedAt <= LIVE_MAX_AGE_MS;
  const available = cache.available && fresh;
  return {
    updates: available ? cache.updates : [],
    fetchedAt: cache.fetchedAt ?? now.getTime(),
    feedConfigured: true,
    available,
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
      timetableSource: 'bundled',
    });
  }
  if (request.method === 'GET' && url.pathname === '/live') {
    const now = new Date();
    await pollOfficialLive(env, now);
    return jsonResponse(liveResponse(await getLiveCache(env), now));
  }
  if (request.method === 'GET' && url.pathname === '/news') {
    const now = new Date();
    let cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
    if (cached.fetchedAt === null || !cached.available) {
      await pollOfficialNews(env, now);
      cached = await readKVJson<NewsCache>(env, KV_KEYS.news, EMPTY_NEWS);
    }
    return jsonResponse(newsResponse(cached, now));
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
