import http from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCriticalServiceNotice, officialSrbijaVozUrl, selectNewCriticalServiceNotices } from './news-policy.mjs';
import { normalizeOfficialRssPosts, normalizeOfficialWordPressPosts } from './news-source.mjs';
import { infoPostsToLiveUpdates, mergeNewsFeeds, parseOfficialInfoPosts } from './info-feed.mjs';
import { clientKey, createRateLimiter } from './rate-limit.mjs';
import { routeNumbers, sanitizePushRoutes, subscriptionRoutes } from './route-subscriptions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '0.0.0.0';
const feedUrl = process.env.SRBIJAVOZ_FEED_URL ?? '';
const configuredNewsUrl = officialSrbijaVozUrl(
  process.env.SRBIJAVOZ_NEWS_URL ?? 'https://srbijavoz.rs/wp-json/wp/v2/posts?per_page=20&_fields=id,date,date_gmt,link,title,excerpt,categories&rstr_script=lat',
);
const newsUrl = configuredNewsUrl
  ? (() => {
      const url = new URL(configuredNewsUrl);
      url.searchParams.set('rstr_script', 'lat');
      return url.toString();
    })()
  : '';
const newsRssUrl = 'https://srbijavoz.rs/feed/?rstr_script=lat';
const defaultInfoUrl = 'https://www.srbvoz.rs/wp-json/wp/v2/info_post?per_page=30&rstr_script=lat&_fields=id,date,date_gmt,link,title,content';
const infoUrl = officialSrbijaVozUrl(process.env.SRBIJAVOZ_INFO_URL ?? defaultInfoUrl) ?? defaultInfoUrl;
const apiKey = process.env.API_KEY ?? '';
const pollMs = Math.max(15_000, Number(process.env.POLL_MS ?? 30_000));
const newsPollMs = Math.max(5 * 60_000, Number(process.env.NEWS_POLL_MS ?? 15 * 60_000));
const NEWS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const LIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const dataDir = resolve(here, 'data');
const stateFile = resolve(dataDir, 'state.json');
const timetablePath = resolve(here, process.env.TIMETABLE_FILE ?? '../src/bgvoz-2026-2027-timetable.json');
const timetableVersion = process.env.TIMETABLE_VERSION ?? '2026/2027 BG:VOZ · official PDF timetable';
const expoPushUrl = 'https://exp.host/--/api/v2/push/send';
const MAX_BODY = 64 * 1024;
const MAX_HISTORY_PER_TRAIN = 2_000;
const MAX_SUBSCRIPTIONS = Math.max(1, Number(process.env.MAX_SUBSCRIPTIONS ?? 5_000));
const RATE_LIMIT_WINDOW_MS = Math.max(1_000, Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000));
const RATE_LIMIT_MAX = Math.max(1, Number(process.env.RATE_LIMIT_MAX ?? 120));
const RATE_LIMIT_WRITE_MAX = Math.max(1, Number(process.env.RATE_LIMIT_WRITE_MAX ?? 20));
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
const readLimiter = createRateLimiter({ windowMs: RATE_LIMIT_WINDOW_MS, max: RATE_LIMIT_MAX });
const writeLimiter = createRateLimiter({ windowMs: RATE_LIMIT_WINDOW_MS, max: RATE_LIMIT_WRITE_MAX });

await mkdir(dataDir, { recursive: true });

function emptyState() {
  return { live: [], liveNotices: [], liveFetchedAt: null, liveAttemptAt: null, history: {}, subscriptions: [], delivered: {}, news: [], newsFetchedAt: null, newsPushQueue: {} };
}

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

let state = await readJson(stateFile, emptyState());
if (!Array.isArray(state.live)) state.live = [];
if (!Array.isArray(state.liveNotices)) state.liveNotices = [];
if (typeof state.liveFetchedAt !== 'number' || !Number.isFinite(state.liveFetchedAt)) state.liveFetchedAt = null;
if (typeof state.liveAttemptAt !== 'number' || !Number.isFinite(state.liveAttemptAt)) state.liveAttemptAt = null;
if (!state.history || typeof state.history !== 'object') state.history = {};
if (!Array.isArray(state.subscriptions)) state.subscriptions = [];
if (!state.delivered || typeof state.delivered !== 'object') state.delivered = {};
if (!Array.isArray(state.news)) state.news = [];
if (typeof state.newsFetchedAt !== 'number' || !Number.isFinite(state.newsFetchedAt)) state.newsFetchedAt = null;
if (!state.newsPushQueue || typeof state.newsPushQueue !== 'object') state.newsPushQueue = {};
for (const subscription of state.subscriptions) {
  if (typeof subscription.enabled !== 'boolean') subscription.enabled = true;
  if (!Array.isArray(subscription.routes)) subscription.routes = [];
}
let newsAvailable = Boolean(state.newsFetchedAt && Date.now() - state.newsFetchedAt <= NEWS_MAX_AGE_MS);
let timetable = await readJson(timetablePath, null);

async function saveState() {
  const temp = `${stateFile}.tmp`;
  await writeFile(temp, JSON.stringify(state));
  await writeFile(stateFile, await readFile(temp));
}

function recordLike(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function timeMs(value) {
  if (typeof value !== 'string') return Number.NaN;
  const parsed = Date.parse(value);
  if (!Number.isNaN(parsed)) return parsed;
  const match = value.match(/^(?:[01]?\d|2[0-3]):[0-5]\d$/);
  if (!match) return Number.NaN;
  const [hour = '0', minute = '0'] = value.split(':');
  const date = belgradeNow();
  date.setHours(Number(hour), Number(minute), 0, 0);
  return date.getTime();
}

function normalizeStatus(raw, reason, delayMin) {
  const value = typeof raw === 'string' ? raw.toLocaleLowerCase() : '';
  if (['cancelled', 'canceled', 'cancel', 'otkazan', 'otkazano', 'otkaz'].includes(value)) return 'cancelled';
  if (['delayed', 'late', 'kasni', 'delay'].includes(value)) return 'delayed';
  if (['ontime', 'on_time', 'on-time', 'scheduled', 'na vreme', 'po redu vožnje', 'po redu voznje'].includes(value)) return 'onTime';
  const text = String(reason ?? '').toLocaleLowerCase();
  if (/otkaz|cancel|отказ/.test(text)) return 'cancelled';
  if (/kasni|zakašn|delay|касни|кашњ/.test(text) || Number(delayMin) > 0) return 'delayed';
  if (/po redu vožnje|po redu voznje|na vreme|na vrijeme|по реду|на време/.test(text)) return 'onTime';
  return undefined;
}

function normalizeFeed(json) {
  const rows = Array.isArray(json) ? json : recordLike(json) && Array.isArray(json.updates) ? json.updates : [];
  const result = [];
  for (const row of rows) {
    if (!recordLike(row)) continue;
    const numberRaw = row.trainNumber ?? row.train_number ?? row.trainNo ?? row.train_no ?? row.number ?? row.train;
    const trainNumber = typeof numberRaw === 'string' && /^\d+$/.test(numberRaw) ? Number(numberRaw) : numberRaw;
    const publishedRaw = row.publishedAt ?? row.published_at ?? row.publishTime ?? row.publish_time ?? row.published ?? row.createdAt ?? row.timestamp ?? row.time;
    const publishedAt = typeof publishedRaw === 'number' ? new Date(publishedRaw < 1_000_000_000_000 ? publishedRaw * 1000 : publishedRaw).toISOString() : publishedRaw;
    const reasonRaw = row.reason ?? row.cause ?? row.message;
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
    const delayRaw = row.delayMin ?? row.delay ?? row.delay_min;
    const delayMatch = reason.match(/(?:kasni|zakašn(?:jenje|juje)?|delay(?:ed)?|касни|кашњење)[^\d]{0,12}(\d{1,3})\s*(?:min|m|мин)?/i);
    const delayMin = Number.isFinite(Number(delayRaw)) && delayRaw !== undefined ? Math.max(0, Math.round(Number(delayRaw))) : delayMatch?.[1] ? Number(delayMatch[1]) : undefined;
    const platformRaw = row.platform ?? row.peron;
    const platformMatch = reason.match(/(?:peron|platform|перон)[^\d]{0,8}(\d{1,2})/i);
    const platform = Number.isFinite(Number(platformRaw)) && platformRaw !== undefined ? Math.round(Number(platformRaw)) : platformMatch?.[1] ? Number(platformMatch[1]) : undefined;
    if (!Number.isFinite(trainNumber) || !Number.isFinite(timeMs(publishedAt))) continue;
    const status = normalizeStatus(row.status, reason, delayMin);
    result.push({
      trainNumber,
      ...(status ? { status } : {}),
      ...(delayMin !== undefined ? { delayMin } : {}),
      ...(platform !== undefined ? { platform } : {}),
      ...(reason ? { reason } : {}),
      publishedAt,
    });
  }
  return result;
}

function delayBucket(update) {
  return Math.round((update.delayMin ?? 0) / 5);
}

function changed(prev, next) {
  return prev.status !== next.status || (prev.platform ?? null) !== (next.platform ?? null) || Math.abs((prev.delayMin ?? 0) - (next.delayMin ?? 0)) > 2;
}

function belgradeParts(date = new Date()) {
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
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: get('weekday'),
  };
}

function belgradeNow() {
  const { date, hour, minute } = belgradeParts();
  return new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+01:00`);
}

function isQuiet(nowParts, quiet) {
  if (!quiet?.enabled) return false;
  const h = nowParts.hour;
  const start = Number(quiet.startHour ?? 22);
  const end = Number(quiet.endHour ?? 7);
  return start <= end ? h >= start && h < end : h >= start || h < end;
}

function runByNumber(trainNumber) {
  return timetable?.runs?.find((item) => Number(item.number) === Number(trainNumber));
}

function isServiceToday(parts, run) {
  if (!run || !timetable) return false;
  if (parts.date < timetable.validFrom || parts.date > timetable.validTo) return false;
  if ((timetable.noServiceDates ?? []).includes(parts.date)) return false;
  const weekdayIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday];
  if (run.weekdays) return run.weekdays.includes(weekdayIndex);
  // Missing weekday metadata in the currently bundled BG:VOZ file means Mon–Fri.
  return weekdayIndex >= 1 && weekdayIndex <= 5;
}

function routeDepartureMinute(trainNumber, fromId, toId) {
  const run = runByNumber(trainNumber);
  if (!run) return null;
  const fromIndex = run.stops.findIndex((stop) => stop.stationId === fromId);
  const toIndex = run.stops.findIndex((stop, index) => index > fromIndex && stop.stationId === toId);
  if (fromIndex < 0 || toIndex < 0) return null;
  const departure = run.stops[fromIndex]?.departureTime ?? run.stops[fromIndex]?.time;
  return Number.isFinite(departure) ? departure : null;
}

function isRouteCancellationWithinHour(sub, update) {
  if (update.status !== 'cancelled') return false;
  const parts = belgradeParts();
  const run = runByNumber(update.trainNumber);
  if (!isServiceToday(parts, run)) return false;
  const nowMinute = parts.hour * 60 + parts.minute;
  return subscriptionRoutes(sub).some((route) => {
    if (route.enabled === false || !(route.numbers ?? []).includes(update.trainNumber)) return false;
    const departure = routeDepartureMinute(update.trainNumber, route.from, route.to);
    if (departure === null) return false;
    const delta = departure + Math.max(0, update.delayMin ?? 0) - nowMinute;
    return delta >= 0 && delta <= 60;
  });
}

function scheduledHours(trainNumber) {
  const run = timetable?.runs?.find((item) => Number(item.number) === Number(trainNumber));
  if (!Array.isArray(run?.stops)) return [];
  return [
    ...new Set(
      run.stops
        .map((stop) => {
          const departure = stop.departureTime ?? stop.time;
          return Number.isFinite(departure) ? Math.floor(departure / 60) : null;
        })
        .filter((hour) => hour !== null),
    ),
  ].sort((a, b) => a - b);
}

async function sendExpoPush(sub, title, body, dedupeKey, data = {}) {
  if (sub?.enabled === false) return false;
  const token = sub?.token;
  if (typeof token !== 'string' || !token.startsWith('ExponentPushToken[')) return false;
  const key = `${token}:${dedupeKey}`;
  if (state.delivered[key]) return false;
  try {
    const response = await fetch(expoPushUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify([{ to: token, sound: 'default', priority: 'high', title, body, data }]),
    });
    if (!response.ok) return false;
    const json = await response.json();
    if (json?.data?.[0]?.status === 'error') return false;
    state.delivered[key] = Date.now();
    return true;
  } catch {
    return false;
  }
}

function shouldSend(sub, update, nowParts) {
  if (isQuiet(nowParts, sub.quietHours)) return isRouteCancellationWithinHour(sub, update);
  const tracked = (sub.trackedNumbers ?? []).includes(update.trainNumber);
  const watched = (sub.watchedNumbers ?? []).includes(update.trainNumber);
  return tracked || watched || (sub.myRouteNumbers ?? []).includes(update.trainNumber);
}

function notifyDetails(update) {
  if (update.platform !== undefined) return { title: 'Promena perona', body: `Voz ${update.trainNumber}: peron ${update.platform}` };
  if (update.status === 'cancelled') return { title: 'Voz otkazan', body: update.reason || `Voz ${update.trainNumber} je otkazan.` };
  if (update.status === 'delayed') return { title: `Kašnjenje voza ${update.trainNumber}`, body: update.reason || `Kašnjenje ${update.delayMin ?? 0} min.` };
  return { title: `Status voza ${update.trainNumber}`, body: update.reason || 'Status je promenjen.' };
}

async function pollOfficialInfo({ force = false } = {}) {
  const now = Date.now();
  if (!force && state.liveAttemptAt && now - state.liveAttemptAt < 90_000) return;
  state.liveAttemptAt = now;
  try {
    const response = await fetch(infoUrl, {
      headers: {
        Accept: 'application/json',
        Cookie: 'rstr_script=lat',
        'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Official info HTTP ${response.status}`);
    const feed = parseOfficialInfoPosts(await response.json(), now);
    const incoming = infoPostsToLiveUpdates(feed.items, now, LIVE_MAX_AGE_MS);
    const live = new Map(state.live.map((item) => [item.trainNumber, item]));
    for (const update of incoming) {
      const previous = live.get(update.trainNumber);
      if (!previous || timeMs(update.publishedAt) >= timeMs(previous.publishedAt)) live.set(update.trainNumber, update);
    }
    state.live = [...live.values()].filter((item) => Number.isFinite(timeMs(item.publishedAt)) && now - timeMs(item.publishedAt) <= LIVE_MAX_AGE_MS).sort((a, b) => a.trainNumber - b.trainNumber);
    state.liveNotices = feed.items;
    state.liveFetchedAt = now;
    await saveState();
  } catch (error) {
    console.error('[live] official info poll failed:', error instanceof Error ? error.message : error);
  }
}

async function pollFeed() {
  if (!feedUrl) return;
  try {
    const response = await fetch(feedUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Feed HTTP ${response.status}`);
    const json = await response.json();
    const incoming = normalizeFeed(json);
    const live = new Map(state.live.map((item) => [item.trainNumber, item]));
    const nowParts = belgradeParts();
    for (const update of incoming) {
      const previous = live.get(update.trainNumber);
      if (!previous || timeMs(update.publishedAt) >= timeMs(previous.publishedAt)) live.set(update.trainNumber, update);
      if (previous && timeMs(update.publishedAt) <= timeMs(previous.publishedAt)) continue;

      const history = state.history[String(update.trainNumber)] ?? [];
      const observationParts = belgradeParts(new Date(timeMs(update.publishedAt)));
      const serviceDate = observationParts.date;
      const hours = isServiceToday(observationParts, runByNumber(update.trainNumber)) ? scheduledHours(update.trainNumber) : [];
      for (const hour of hours) {
        const observation = {
          trainNumber: update.trainNumber,
          hour,
          serviceDate,
          delayMin: update.delayMin ?? 0,
          cancelled: update.status === 'cancelled',
          at: update.publishedAt,
        };
        const previousIndex = history.findIndex((item) => {
          if (item.serviceDate) return item.serviceDate === serviceDate && item.hour === hour;
          if (typeof item.at !== 'string' || item.hour !== hour) return false;
          const previousTime = timeMs(item.at);
          return Number.isFinite(previousTime) && belgradeParts(new Date(previousTime)).date === serviceDate;
        });
        if (previousIndex < 0) history.push(observation);
        else if (timeMs(update.publishedAt) > timeMs(history[previousIndex]?.at)) history[previousIndex] = observation;
      }
      if (hours.length) state.history[String(update.trainNumber)] = history.slice(-MAX_HISTORY_PER_TRAIN);

      if (!previous || !changed(previous, update)) continue;
      const { title, body } = notifyDetails(update);
      for (const sub of state.subscriptions) {
        if (!shouldSend(sub, update, nowParts)) continue;
        const quietException = isRouteCancellationWithinHour(sub, update);
        if (isQuiet(nowParts, sub.quietHours) && !quietException) continue;
        const serviceDate = belgradeParts(new Date(timeMs(update.publishedAt))).date;
        await sendExpoPush(sub, title, body, `feed:${serviceDate}:${update.trainNumber}:${update.status ?? 'unknown'}:${delayBucket(update)}:${update.platform ?? ''}`, {
          trainNumber: update.trainNumber,
          status: update.status ?? 'unknown',
          platform: update.platform,
        });
      }
    }
    state.live = [...live.values()].filter((item) => Date.now() - timeMs(item.publishedAt) < 24 * 60 * 60 * 1000).sort((a, b) => a.trainNumber - b.trainNumber);
    await saveState();
  } catch (error) {
    console.error('[feed] poll failed:', error instanceof Error ? error.message : error);
  }
}

async function sendQueuedNewsAlerts() {
  const now = Date.now();
  const nowParts = belgradeParts();
  for (const [articleId, pending] of Object.entries(state.newsPushQueue)) {
    if (!recordLike(pending) || !recordLike(pending.article) || !Array.isArray(pending.tokens)) {
      delete state.newsPushQueue[articleId];
      continue;
    }
    const article = pending.article;
    const publishedAt = Date.parse(article.publishedAt);
    if (
      !Number.isInteger(article.id) ||
      article.id < 1 ||
      String(article.id) !== articleId ||
      !isCriticalServiceNotice(article) ||
      !officialSrbijaVozUrl(article.url) ||
      !Number.isFinite(publishedAt) ||
      now - publishedAt > NEWS_MAX_AGE_MS
    ) {
      delete state.newsPushQueue[articleId];
      continue;
    }
    const delivered = new Set(Array.isArray(pending.delivered) ? pending.delivered : []);
    pending.lastAttemptAt = recordLike(pending.lastAttemptAt) ? pending.lastAttemptAt : {};
    for (const token of pending.tokens) {
      if (delivered.has(token)) continue;
      const sub = state.subscriptions.find((item) => item.token === token);
      if (!sub || sub.enabled === false) {
        delivered.add(token);
        continue;
      }
      if (isQuiet(nowParts, sub.quietHours)) continue;
      const dedupeKey = `${token}:news:${articleId}`;
      if (state.delivered[dedupeKey]) {
        delivered.add(token);
        continue;
      }
      const lastAttempt = Number(pending.lastAttemptAt[token] ?? 0);
      if (now - lastAttempt < 5 * 60_000) continue;
      pending.lastAttemptAt[token] = now;
      const excerpt = typeof article.excerpt === 'string' ? article.excerpt.slice(0, 140) : '';
      const body = excerpt ? `${article.title} — ${excerpt}` : article.title;
      const sent = await sendExpoPush(sub, 'Važna promena saobraćaja', body.slice(0, 240), `news:${articleId}`, {
        type: 'official-news',
        articleId: Number(articleId),
        url: article.url,
      });
      if (sent) delivered.add(token);
    }
    pending.delivered = [...delivered];
    if (pending.tokens.every((token) => delivered.has(token))) delete state.newsPushQueue[articleId];
  }
}

async function pollNews() {
  try {
    await pollOfficialInfo();
    let incoming;
    let regularAvailable = false;
    try {
      if (!newsUrl) throw new Error('WordPress news URL is not configured');
      const response = await fetch(newsUrl, {
        headers: {
          Accept: 'application/json',
          Cookie: 'rstr_script=lat',
          'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`WordPress news HTTP ${response.status}`);
      incoming = normalizeOfficialWordPressPosts(await response.json());
      if (incoming.length === 0) throw new Error('WordPress news returned no posts');
      regularAvailable = true;
    } catch {
      try {
        const response = await fetch(newsRssUrl, {
          headers: {
            Accept: 'application/rss+xml, application/xml;q=0.9, text/xml;q=0.8',
            Cookie: 'rstr_script=lat',
            'User-Agent': 'Mozilla/5.0 (compatible; SrbijaVozKoncept/0.2.0)',
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`Official RSS news HTTP ${response.status}`);
        incoming = normalizeOfficialRssPosts(await response.text());
        regularAvailable = incoming.length > 0;
      } catch {
        incoming = [];
        regularAvailable = false;
      }
    }
    const checkedAt = Date.now();
    const liveFresh = Boolean(state.liveFetchedAt && checkedAt - state.liveFetchedAt <= LIVE_MAX_AGE_MS);
    const merged = mergeNewsFeeds(
      { items: incoming, fetchedAt: regularAvailable ? checkedAt : null, available: regularAvailable, isStale: !regularAvailable },
      { items: state.liveNotices, fetchedAt: state.liveFetchedAt, available: liveFresh, isStale: !liveFresh },
    );
    incoming = merged.items;
    if (!merged.available || incoming.length === 0) {
      newsAvailable = false;
      console.error('[news] no official news source is currently available');
      await saveState();
      return;
    }
    const previousFetchedAt = state.newsFetchedAt;
    const previousIds = new Set(state.news.map((item) => item.id));
    const criticalNewArticles = selectNewCriticalServiceNotices(incoming, previousIds, previousFetchedAt, checkedAt, NEWS_MAX_AGE_MS);
    const subscribers = [
      ...new Set(
        state.subscriptions
          .filter((sub) => sub.enabled !== false)
          .map((sub) => sub.token)
          .filter((token) => typeof token === 'string'),
      ),
    ];
    if (subscribers.length) {
      for (const article of criticalNewArticles) {
        state.newsPushQueue[String(article.id)] ??= { article, tokens: subscribers, detectedAt: checkedAt, delivered: [], lastAttemptAt: {} };
      }
    }
    state.news = incoming;
    state.newsFetchedAt = merged.fetchedAt ?? checkedAt;
    newsAvailable = true;
    await sendQueuedNewsAlerts();
    await saveState();
  } catch (error) {
    newsAvailable = false;
    console.error('[news] poll failed:', error instanceof Error ? error.message : error);
  }
}

async function sendScheduledMyRouteAlerts() {
  if (!timetable || !state.subscriptions.length) return;
  const parts = belgradeParts();
  const nowMinute = parts.hour * 60 + parts.minute;
  const byTrain = new Map(state.live.map((item) => [item.trainNumber, item]));
  for (const sub of state.subscriptions) {
    for (const route of subscriptionRoutes(sub)) {
      if (route.enabled === false) continue;
      const numbers = Array.isArray(route.numbers) ? route.numbers : [];
      for (const trainNumber of numbers) {
        const run = runByNumber(trainNumber);
        if (!isServiceToday(parts, run)) continue;
        const departure = routeDepartureMinute(trainNumber, route.from, route.to);
        if (departure === null) continue;
        const update = byTrain.get(trainNumber);
        if (update?.status === 'cancelled') continue;
        const effectiveDeparture = departure + Math.max(0, update?.delayMin ?? 0);
        const remaining = effectiveDeparture - nowMinute;
        const warn = Number(route.warnMinutes ?? 10);
        if (remaining < 0 || remaining > warn) continue;
        if (isQuiet(parts, sub.quietHours)) continue;
        const leaveIn = Math.max(0, remaining - Number(route.walkMinutes ?? 5) - 5);
        const platform = update?.platform === undefined ? '' : `, peron ${update.platform}`;
        const title = route.name ? `Moj put · ${route.name}` : 'Moj put';
        await sendExpoPush(sub, title, `Voz za ${remaining} min${platform}, krenite za ${leaveIn} min`, `myroute:${parts.date}:${route.id || `${route.from}-${route.to}`}:${trainNumber}`, {
          trainNumber,
          status: update?.status ?? 'scheduled',
        });
      }
    }
  }
}

async function sendMeetingAlerts() {
  const parts = belgradeParts();
  const nowMinute = parts.hour * 60 + parts.minute;
  const byTrain = new Map(state.live.map((item) => [item.trainNumber, item]));
  for (const sub of state.subscriptions) {
    for (const watched of sub.watchedTrips ?? []) {
      const update = byTrain.get(watched.number);
      const arrival = watched.arriveMin + Math.max(0, update?.delayMin ?? 0);
      const remaining = arrival - nowMinute;
      if (remaining < 0 || remaining > 10 || isQuiet(parts, sub.quietHours)) continue;
      await sendExpoPush(sub, 'Voz stiže', `Voz ${watched.number} stiže na ${watched.stationName} za ${remaining} min`, `meeting:${parts.date}:${watched.number}:${watched.stationName}`, {
        trainNumber: watched.number,
      });
    }
  }
}

async function backgroundTick() {
  await pollOfficialInfo();
  await pollFeed();
  await sendScheduledMyRouteAlerts();
  await sendMeetingAlerts();
  await sendQueuedNewsAlerts();
  // Keep deduplication bounded.
  const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
  for (const [key, at] of Object.entries(state.delivered)) if (Number(at) < cutoff) delete state.delivered[key];
  await saveState();
}

function send(res, status, body, headers = {}) {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(bytes);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Body too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const key = clientKey(req, TRUST_PROXY);
  const rate = (req.method === 'POST' ? writeLimiter : readLimiter).check(key);
  if (!rate.allowed) {
    return send(res, 429, { error: 'rate limit exceeded' }, { 'Retry-After': String(rate.retryAfterSec), 'X-RateLimit-Limit': String(rate.limit), 'X-RateLimit-Remaining': '0' });
  }
  const rateHeaders = { 'X-RateLimit-Limit': String(rate.limit), 'X-RateLimit-Remaining': String(rate.remaining) };
  res.setHeader('X-RateLimit-Limit', rateHeaders['X-RateLimit-Limit']);
  res.setHeader('X-RateLimit-Remaining', rateHeaders['X-RateLimit-Remaining']);
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/health') {
    const liveFresh = Boolean(state.liveFetchedAt && Date.now() - state.liveFetchedAt <= LIVE_MAX_AGE_MS);
    return send(res, 200, {
      ok: true,
      feedConfigured: true,
      liveMode: liveFresh ? 'official' : 'unavailable',
      liveFetchedAt: state.liveFetchedAt,
      liveUpdates: liveFresh ? state.live.length : 0,
      customFeedConfigured: Boolean(feedUrl),
      newsConfigured: true,
      newsFetchedAt: state.newsFetchedAt,
      subscriptions: state.subscriptions.length,
    });
  }
  if (req.method === 'GET' && url.pathname === '/live') {
    const now = Date.now();
    const liveFresh = Boolean(state.liveFetchedAt && now - state.liveFetchedAt <= LIVE_MAX_AGE_MS);
    const updates = liveFresh ? state.live.filter((item) => Number.isFinite(timeMs(item.publishedAt)) && now - timeMs(item.publishedAt) <= LIVE_MAX_AGE_MS) : [];
    return send(res, 200, {
      updates,
      fetchedAt: state.liveFetchedAt ?? now,
      feedConfigured: true,
      available: liveFresh,
      source: liveFresh ? 'official-info-post' : 'unavailable',
    });
  }
  if (req.method === 'GET' && url.pathname === '/news') {
    const tooOld = !state.newsFetchedAt || Date.now() - state.newsFetchedAt > NEWS_MAX_AGE_MS;
    return send(res, 200, { items: state.news, fetchedAt: state.newsFetchedAt, available: Boolean(newsAvailable && !tooOld), isStale: !newsAvailable || tooOld });
  }
  if (req.method === 'GET' && url.pathname === '/reliability') {
    const trainNumber = Number(url.searchParams.get('train'));
    const hour = url.searchParams.has('hour') ? Number(url.searchParams.get('hour')) : undefined;
    if (!Number.isFinite(trainNumber)) return send(res, 400, { error: 'train query is required' });
    if (hour !== undefined && (!Number.isInteger(hour) || hour < 0 || hour > 23)) return send(res, 400, { error: 'hour must be an integer from 0 to 23' });
    const all = state.history[String(trainNumber)] ?? [];
    const byDate = new Map();
    for (const item of all) {
      const timestamp = typeof item.at === 'string' ? timeMs(item.at) : Number.NaN;
      const date = typeof item.serviceDate === 'string' ? item.serviceDate : Number.isFinite(timestamp) ? belgradeParts(new Date(timestamp)).date : null;
      if (!date) continue;
      const key = hour === undefined ? date : `${date}|${item.hour}`;
      const previous = byDate.get(key);
      if (!previous || timeMs(item.at) >= timeMs(previous.at)) byDate.set(key, item);
    }
    const unique = [...byDate.values()];
    const rows = hour === undefined ? unique : unique.filter((item) => item.hour === hour);
    const delayed = rows.filter((item) => item.cancelled || item.delayMin > 2);
    const running = rows.filter((item) => !item.cancelled);
    return send(res, 200, {
      count: rows.length,
      delayedCount: delayed.length,
      cancelledCount: rows.filter((item) => item.cancelled).length,
      pctDelayed: rows.length ? Math.round((delayed.length / rows.length) * 100) : 0,
      avgDelayMin: running.length ? Math.round(running.reduce((sum, item) => sum + item.delayMin, 0) / running.length) : 0,
    });
  }
  if (req.method === 'GET' && url.pathname === '/timetable-version') return send(res, 200, { version: timetableVersion, validFrom: timetable?.validFrom ?? '', validTo: timetable?.validTo ?? '' });
  if (req.method === 'GET' && url.pathname === '/timetable') return timetable ? send(res, 200, { ...timetable, version: timetableVersion }) : send(res, 503, { error: 'timetable not configured' });
  if (req.method === 'POST' && url.pathname === '/push-subscriptions') {
    if (apiKey && req.headers['x-api-key'] !== apiKey) return send(res, 401, { error: 'unauthorized' });
    try {
      const body = await readBody(req);
      if (typeof body.token !== 'string' || !body.token.startsWith('ExponentPushToken[')) return send(res, 400, { error: 'valid Expo token is required' });
      const routes = sanitizePushRoutes(body.routes);
      const selectedRouteNumbers = [...new Set([...(Array.isArray(body.myRouteNumbers) ? body.myRouteNumbers.filter(Number.isFinite) : []), ...routeNumbers(routes)])].slice(0, 100);
      const next = {
        token: body.token,
        enabled: body.enabled !== false,
        myRoute: recordLike(body.myRoute) ? body.myRoute : null,
        routes,
        trackedNumbers: Array.isArray(body.trackedNumbers) ? body.trackedNumbers.filter(Number.isFinite).slice(0, 100) : [],
        watchedNumbers: Array.isArray(body.watchedNumbers) ? body.watchedNumbers.filter(Number.isFinite).slice(0, 100) : [],
        watchedTrips: Array.isArray(body.watchedTrips) ? body.watchedTrips.filter((item) => recordLike(item) && Number.isFinite(item.number) && Number.isFinite(item.arriveMin)).slice(0, 100) : [],
        myRouteNumbers: selectedRouteNumbers,
        quietHours: recordLike(body.quietHours) ? body.quietHours : { enabled: false },
        updatedAt: Date.now(),
      };
      const index = state.subscriptions.findIndex((item) => item.token === next.token);
      if (index < 0 && state.subscriptions.length >= MAX_SUBSCRIPTIONS) return send(res, 503, { error: 'subscription capacity reached' }, rateHeaders);
      if (index < 0) state.subscriptions.push(next);
      else state.subscriptions[index] = next;
      await saveState();
      return send(res, 200, { ok: true });
    } catch (error) {
      return send(res, 400, { error: error instanceof Error ? error.message : 'invalid JSON' });
    }
  }
  return send(res, 404, { error: 'not found' });
});

server.listen(port, host, () => {
  console.log(`SrbijaVoz live server listening on http://${host}:${port}`);
  console.log('Live status source: official Srbija Voz info_post notices.');
});

void backgroundTick();
void pollNews();
const timer = setInterval(() => {
  void backgroundTick();
}, pollMs);
const newsTimer = setInterval(() => {
  void pollNews();
}, newsPollMs);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    clearInterval(timer);
    clearInterval(newsTimer);
    server.close(() => {
      void saveState().finally(() => process.exit(0));
    });
  });
