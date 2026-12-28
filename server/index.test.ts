import worker, { handleRequest, isCriticalServiceNotice, officialSrbijaVozUrl, type Env } from './index';

type MemoryRateLimitRow = { hits: number; reset_at: number };

function memoryEnv(): Env & {
  values: Map<string, string>;
  putKeys: string[];
  rateLimits: Map<string, MemoryRateLimitRow>;
  DB: NonNullable<Env['DB']>;
} {
  const values = new Map<string, string>();
  const putKeys: string[] = [];
  const rateLimits = new Map<string, MemoryRateLimitRow>();
  const DB: NonNullable<Env['DB']> = {
    prepare(query: string) {
      const params: unknown[] = [];
      const statement = {
        bind(...next: unknown[]) {
          params.splice(0, params.length, ...next);
          return statement;
        },
        async first<T>() {
          if (query.includes('INSERT INTO rate_limits')) {
            const key = String(params[0]);
            const resetAt = Number(params[1]);
            const now = Number(params[2]);
            const previous = rateLimits.get(key);
            const row = !previous || previous.reset_at <= now ? { hits: 1, reset_at: resetAt } : { hits: previous.hits + 1, reset_at: previous.reset_at };
            rateLimits.set(key, row);
            return row as T;
          }
          throw new Error(`Unexpected D1 first query: ${query}`);
        },
        async run() {
          if (query.includes('DELETE FROM rate_limits')) {
            const now = Number(params[0]);
            let changes = 0;
            for (const [key, row] of rateLimits) {
              if (row.reset_at <= now) {
                rateLimits.delete(key);
                changes += 1;
              }
            }
            return { success: true, meta: { changes } };
          }
          throw new Error(`Unexpected D1 run query: ${query}`);
        },
      };
      return statement;
    },
  };
  return {
    SRBIJAVOZ_KV: {
      async get(key, type) {
        const value = values.get(key);
        if (value === undefined) return null;
        return type === 'json' ? (JSON.parse(value) as unknown) : value;
      },
      async put(key, value) {
        putKeys.push(key);
        values.set(key, value);
      },
    },
    DB,
    values,
    putKeys,
    rateLimits,
  };
}

const EXPO_SEND_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

function postSubscription(env: Env, body: unknown, ip = '198.51.100.10', headers: Record<string, string> = {}) {
  return handleRequest(
    new Request('https://worker.test/push-subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    env,
  );
}

async function runScheduled(env: Env, now: Date): Promise<void> {
  let pending: Promise<unknown> = Promise.resolve();
  worker.scheduled({ scheduledTime: now.getTime(), cron: '* * * * *' }, env, {
    waitUntil(promise) {
      pending = promise;
    },
  });
  await pending;
}

const newsPost = (overrides: Record<string, unknown> = {}) => ({
  id: 7495,
  date_gmt: '2026-12-11T08:39:14',
  link: 'https://srbijavoz.rs/vesti/raspored/',
  title: { rendered: 'Red vožnje 2026/2027' },
  excerpt: { rendered: 'Zvanično obaveštenje' },
  ...overrides,
});

const INFO_URL = 'https://www.srbvoz.rs/wp-json/wp/v2/info_post?per_page=30&rstr_script=lat&_fields=id,date,date_gmt,link,title,content';
const NEWS_URL = 'https://srbijavoz.rs/wp-json/wp/v2/posts?per_page=20&_fields=id,date,date_gmt,link,title,excerpt,categories&rstr_script=lat';
const RSS_URL = 'https://srbijavoz.rs/feed/?rstr_script=lat';

const infoPost = (overrides: Record<string, unknown> = {}) => ({
  id: 41042,
  date_gmt: '2026-12-11T10:00:00',
  link: 'https://www.srbvoz.rs/info_post/izmena-organizacije/',
  title: { rendered: 'Izmena organizacije saobraćaja' },
  content: { rendered: '<p>Voz br. 2760 neće saobraćati.</p>' },
  ...overrides,
});

describe('Cloudflare Worker API and official live status', () => {
  it('derives live status from official info_post notices and ignores legacy cache rows', async () => {
    const env = memoryEnv();
    const now = new Date('2026-12-11T12:30:00+01:00');
    await env.SRBIJAVOZ_KV.put(
      'state:live',
      JSON.stringify({
        updates: [{ trainNumber: 7100, status: 'delayed', delayMin: 5, publishedAt: now.toISOString() }],
        fetchedAt: now.getTime(),
        feedConfigured: false,
        available: true,
        source: 'legacy-cache',
      }),
    );
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      async json() {
        return [infoPost()];
      },
    } as Response);
    jest.useFakeTimers();
    try {
      jest.setSystemTime(now);
      const response = await handleRequest(new Request('https://worker.test/live'), env);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as {
        source: string;
        available: boolean;
        feedConfigured: boolean;
        updates: Array<{ trainNumber: number; status?: string }>;
      };
      expect(payload).toMatchObject({
        feedConfigured: true,
        available: true,
        source: 'official-info-post',
        updates: [expect.objectContaining({ trainNumber: 2760, status: 'cancelled' })],
      });
      const health = await handleRequest(new Request('https://worker.test/health'), env);
      expect(await health.json()).toMatchObject({ feedConfigured: true, liveMode: 'official', liveUpdates: 1 });
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('accepts official Srbija Voz links and sends news alerts only for critical service changes', () => {
    expect(officialSrbijaVozUrl('https://srbijavoz.rs/vesti/obustava')).toBe('https://srbijavoz.rs/vesti/obustava');
    expect(officialSrbijaVozUrl('https://www.srbvoz.rs/info_post/obustava/')).toBe('https://www.srbvoz.rs/info_post/obustava/');
    expect(officialSrbijaVozUrl('https://srbijavoz.rs.example.invalid/vesti')).toBeNull();
    expect(officialSrbijaVozUrl('http://srbijavoz.rs/vesti')).toBeNull();
    expect(isCriticalServiceNotice({ title: 'Obustava saobraćaja na pruzi Beograd–Novi Sad', excerpt: '' })).toBe(true);
    expect(isCriticalServiceNotice({ title: 'Počinje prodaja voznih karata', excerpt: '' })).toBe(false);
  });

  it('requests official news and service notices on the first GET when KV is empty', async () => {
    const env = memoryEnv();
    const posts = [
      {
        id: 7495,
        date_gmt: '2026-12-11T08:39:14',
        link: 'https://srbijavoz.rs/vesti/raspored/',
        title: { rendered: 'Red vožnje 2026/2027' },
        excerpt: { rendered: 'Zvanično obaveštenje' },
      },
    ];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL)
        return {
          ok: true,
          status: 200,
          async json() {
            return [];
          },
        } as Response;
      if (url === NEWS_URL)
        return {
          ok: true,
          status: 200,
          async json() {
            return posts;
          },
        } as Response;
      throw new Error(`Unexpected fetch: ${url}`);
    });
    try {
      const response = await handleRequest(new Request('https://worker.test/news'), env);
      const payload = (await response.json()) as { available: boolean; failureCode: string | null; items: Array<{ id: number }> };
      expect(payload).toMatchObject({ available: true, failureCode: null, items: [{ id: 7495 }] });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const newsCall = fetchSpy.mock.calls.find(([url]) => String(url) === NEWS_URL);
      expect(newsCall?.[1]?.headers).toMatchObject({
        Accept: 'application/json',
        Cookie: 'rstr_script=lat',
        'User-Agent': expect.stringContaining('SrbijaVozKoncept/0.2.0'),
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('falls back to the official RSS feed when the WordPress API fails', async () => {
    const env = memoryEnv();
    const rss = `<rss><channel><item><title>Обавештење</title><link>https://srbijavoz.rs/vesti/obavestenje/</link><pubDate>Fri, 11 Dec 2026 08:39:14 +0000</pubDate><guid>https://srbijavoz.rs/?p=7495</guid><description>Проверите званичне информације.</description></item></channel></rss>`;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response('Service unavailable', { status: 503 });
      if (url === NEWS_URL) return new Response('Forbidden', { status: 403 });
      if (url === RSS_URL) return new Response(rss, { status: 200, headers: { 'Content-Type': 'application/rss+xml' } });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    try {
      const response = await handleRequest(new Request('https://worker.test/news'), env);
      const payload = (await response.json()) as { available: boolean; items: Array<{ id: number; title: string }> };
      expect(payload).toMatchObject({ available: true, items: [{ id: 7495, title: 'Обавештење' }] });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      const rssCall = fetchSpy.mock.calls.find(([url]) => String(url) === RSS_URL);
      expect(rssCall?.[1]?.headers).toMatchObject({ Cookie: 'rstr_script=lat' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns an actionable source-blocked hint after a 403 and rate-limits retries', async () => {
    const env = memoryEnv();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Forbidden', { status: 403 }));
    try {
      const firstResponse = await handleRequest(new Request('https://worker.test/news'), env);
      expect(await firstResponse.json()).toMatchObject({
        available: false,
        isStale: true,
        fetchedAt: null,
        failureCode: 'source-blocked',
      });
      const secondResponse = await handleRequest(new Request('https://worker.test/news'), env);
      expect(await secondResponse.json()).toMatchObject({ failureCode: 'source-blocked' });
      expect(fetchSpy).toHaveBeenCalledTimes(3); // info_post, REST API, then RSS fallback.
      const healthResponse = await handleRequest(new Request('https://worker.test/health'), env);
      expect(await healthResponse.json()).toMatchObject({ newsFailureCode: 'source-blocked' });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('exposes the app-compatible live, timetable, news and reliability responses', async () => {
    const env = memoryEnv();
    await env.SRBIJAVOZ_KV.put(
      'state:official-news',
      JSON.stringify({
        items: [],
        fetchedAt: Date.now(),
        available: false,
        lastAttemptAt: Date.now(),
        failureCode: 'source-unavailable',
      }),
    );
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('[]', { status: 200 }));
    try {
      const liveResponse = await handleRequest(new Request('https://worker.test/live'), env);
      const live = (await liveResponse.json()) as { source: string; available: boolean; feedConfigured: boolean; updates: unknown[] };
      expect(live).toMatchObject({ source: 'unavailable', available: false, feedConfigured: true, updates: [] });

      const timetableResponse = await handleRequest(new Request('https://worker.test/timetable-version'), env);
      expect(await timetableResponse.json()).toMatchObject({
        validFrom: '2026-12-13',
        validTo: '2027-12-11',
        version: '2026/2027 BG:VOZ · official PDF timetable',
      });

      const newsResponse = await handleRequest(new Request('https://worker.test/news'), env);
      expect(await newsResponse.json()).toMatchObject({ items: [], available: false, isStale: true });

      const reliabilityResponse = await handleRequest(new Request('https://worker.test/reliability?train=7100'), env);
      expect(await reliabilityResponse.json()).toMatchObject({ count: 0, delayedCount: 0, pctDelayed: 0 });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('stores only validated Expo subscriptions and supports the optional API key gate', async () => {
    const env = memoryEnv();
    const body = {
      token: 'ExponentPushToken[demoToken_123]',
      enabled: true,
      trackedNumbers: [7100, 8001, -2],
      watchedNumbers: [],
      watchedTrips: [],
      myRouteNumbers: [],
      routes: [
        { id: 'work', name: 'Posao', from: 'beograd', to: 'batajnica', departureTime: '07:45', warnMinutes: 10, walkMinutes: 5, enabled: true, numbers: [7100, 7100, -4] },
        { id: 'broken', from: 'beograd', to: 'beograd', departureTime: '08:00', numbers: [9999] },
      ],
      quietHours: { enabled: false, startHour: 22, endHour: 7 },
    };
    const registered = await handleRequest(
      new Request('https://worker.test/push-subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
    expect(registered.status).toBe(200);
    expect(await registered.json()).toEqual({ ok: true });
    const stored = JSON.parse(env.values.get('state:push-subscriptions') ?? '[]') as Array<{ routes: Array<{ id: string; numbers: number[] }>; myRouteNumbers: number[] }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]?.routes).toHaveLength(1);
    expect(stored[0]?.routes[0]).toMatchObject({ id: 'work', numbers: [7100] });
    expect(stored[0]?.myRouteNumbers).toEqual([7100]);

    const gated = await handleRequest(
      new Request('https://worker.test/push-subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { ...env, API_KEY: 'configured-secret' },
    );
    expect(gated.status).toBe(401);
  });
});

describe('Cloudflare Worker push subscription security', () => {
  it('rejects empty, malformed, oversized bodies and fake tokens without KV writes', async () => {
    const env = memoryEnv();
    expect((await postSubscription(env, undefined, '198.51.100.1')).status).toBe(400);
    expect((await postSubscription(env, '{', '198.51.100.2')).status).toBe(400);
    expect((await postSubscription(env, [], '198.51.100.3')).status).toBe(400);

    const huge = await postSubscription(env, 'x'.repeat(64 * 1024 + 1), '198.51.100.4');
    expect(huge.status).toBe(413);
    expect(await huge.json()).toEqual({ error: 'body too large' });

    for (const [index, token] of ['fake-token', 'ExponentPushToken[]', 'ExponentPushToken[bad token]', `ExponentPushToken[${'a'.repeat(140)}]`, 'ExpoPushToken[abc'].entries()) {
      const response = await postSubscription(env, { token }, `198.51.100.${20 + index}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'valid Expo token is required' });
    }
    expect(env.putKeys).toEqual([]);
  });

  it('uses a shared D1 limiter per IP across Worker instances and fails closed when unavailable', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-12-11T12:30:00Z'));
      const first = memoryEnv();
      const second = memoryEnv();
      second.DB = first.DB;
      const body = { token: 'ExponentPushToken[shared_1]' };
      for (let index = 0; index < 10; index += 1) {
        const response = await postSubscription(index % 2 === 0 ? first : second, body, '198.51.100.50');
        expect(response.status).toBe(200);
      }
      const limited = await postSubscription(second, body, '198.51.100.50');
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: 'rate limit exceeded' });
      expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
      expect(first.rateLimits.size).toBe(1);
      expect([...first.rateLimits.values()][0]?.hits).toBe(11);

      jest.setSystemTime(new Date('2026-12-11T12:31:00Z'));
      expect((await postSubscription(second, body, '198.51.100.50')).status).toBe(200);

      const unavailable = memoryEnv();
      unavailable.DB = {
        prepare() {
          throw new Error('D1 unavailable');
        },
      };
      const failed = await postSubscription(unavailable, { token: 'ExponentPushToken[not_stored]' }, '198.51.100.51');
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({ error: 'rate limiter unavailable' });
      expect(unavailable.putKeys).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('limits registration bursts and caps subscriptions per IP well below MAX_SUBSCRIPTIONS', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-12-11T12:30:00Z'));
      const env = memoryEnv();
      const statuses: number[] = [];
      for (let index = 0; index < 30; index += 1) {
        const response = await postSubscription(env, { token: `ExponentPushToken[mass_${index}]` }, '198.51.100.70');
        statuses.push(response.status);
      }
      expect(statuses.filter((status) => status === 200)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(25);
      expect(env.putKeys.filter((key) => key === 'state:push-subscriptions')).toHaveLength(5);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toHaveLength(5);

      // After the per-minute D1 window resets, this IP still cannot add new tokens.
      jest.setSystemTime(new Date('2026-12-11T12:32:00Z'));
      const overCap = await postSubscription(env, { token: 'ExponentPushToken[mass_after_reset]' }, '198.51.100.70');
      expect(overCap.status).toBe(429);
      expect(await overCap.json()).toEqual({ error: 'subscription limit for this client reached' });

      const updateExisting = await postSubscription(env, { token: 'ExponentPushToken[mass_0]', enabled: false }, '198.51.100.70');
      expect(updateExisting.status).toBe(200);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toHaveLength(5);

      const otherClient = await postSubscription(env, { token: 'ExpoPushToken[other_client]' }, '198.51.100.71');
      expect(otherClient.status).toBe(200);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toHaveLength(6);
      expect(env.putKeys.filter((key) => key === 'state:push-subscriptions')).toHaveLength(7);
    } finally {
      jest.useRealTimers();
    }
  });

  it('deletes subscriptions when Expo reports DeviceNotRegistered in a push ticket', async () => {
    const env = memoryEnv();
    const now = new Date('2026-12-11T12:30:00Z');
    const article = { id: 9001, title: 'Obustava saobraćaja', excerpt: '', publishedAt: now.toISOString(), url: 'https://srbijavoz.rs/vesti/obustava/' };
    const subscription = {
      token: 'ExponentPushToken[dead_ticket]',
      enabled: true,
      myRoute: null,
      routes: [],
      trackedNumbers: [],
      watchedNumbers: [],
      watchedTrips: [],
      myRouteNumbers: [],
      quietHours: { enabled: false, startHour: 22, endHour: 7 },
      updatedAt: now.getTime(),
    };
    await env.SRBIJAVOZ_KV.put('state:push-subscriptions', JSON.stringify([subscription]));
    await env.SRBIJAVOZ_KV.put('state:official-news-push-queue', JSON.stringify({ '9001': { article, tokens: [subscription.token], delivered: [], lastAttemptAt: {} } }));
    await env.SRBIJAVOZ_KV.put('state:official-news', JSON.stringify({ items: [], fetchedAt: now.getTime(), available: true, lastAttemptAt: now.getTime(), contentHash: 'seed' }));
    env.putKeys.length = 0;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === EXPO_SEND_URL) {
        return new Response(JSON.stringify({ data: [{ status: 'error', message: 'Device not registered', details: { error: 'DeviceNotRegistered' } }] }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(now);
      await runScheduled(env, now);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toEqual([]);
      expect(JSON.parse(env.values.get('state:official-news-push-queue') ?? '{}')).toEqual({});
      expect(env.putKeys).toContain('state:push-subscriptions');
      expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual([EXPO_SEND_URL]);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('checks Expo push receipts and deletes subscriptions on DeviceNotRegistered', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00Z');
    const article = { id: 9002, title: 'Obustava saobraćaja', excerpt: '', publishedAt: t0.toISOString(), url: 'https://srbijavoz.rs/vesti/obustava-2/' };
    const subscription = {
      token: 'ExponentPushToken[dead_receipt]',
      enabled: true,
      myRoute: null,
      routes: [],
      trackedNumbers: [],
      watchedNumbers: [],
      watchedTrips: [],
      myRouteNumbers: [],
      quietHours: { enabled: false, startHour: 22, endHour: 7 },
      updatedAt: t0.getTime(),
    };
    await env.SRBIJAVOZ_KV.put('state:push-subscriptions', JSON.stringify([subscription]));
    await env.SRBIJAVOZ_KV.put('state:official-news-push-queue', JSON.stringify({ '9002': { article, tokens: [subscription.token], delivered: [], lastAttemptAt: {} } }));
    await env.SRBIJAVOZ_KV.put('state:official-news', JSON.stringify({ items: [], fetchedAt: t0.getTime(), available: true, lastAttemptAt: t0.getTime(), contentHash: 'seed' }));
    env.putKeys.length = 0;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === EXPO_SEND_URL) return new Response(JSON.stringify({ data: [{ status: 'ok', id: 'ticket-abc' }] }), { status: 200 });
      if (url === EXPO_RECEIPTS_URL) {
        return new Response(JSON.stringify({ data: { 'ticket-abc': { status: 'error', message: 'Device not registered', details: { error: 'DeviceNotRegistered' } } } }), { status: 200 });
      }
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost()]), { status: 200 });
      if (url === NEWS_URL) return new Response(JSON.stringify([newsPost()]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(t0);
      await runScheduled(env, t0);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toHaveLength(1);
      const queued = JSON.parse(env.values.get('state:official-news-push-queue') ?? '{}') as Record<string, { receipts?: Array<{ id: string; token: string; sentAt: number }> }>;
      expect(queued['9002']?.receipts).toEqual([{ id: 'ticket-abc', token: 'ExponentPushToken[dead_receipt]', sentAt: t0.getTime() }]);
      expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual([EXPO_SEND_URL]);

      const t16 = new Date(t0.getTime() + 16 * 60_000);
      jest.setSystemTime(t16);
      await runScheduled(env, t16);
      expect(fetchSpy.mock.calls.map(([input]) => String(input)).filter((url) => url === EXPO_RECEIPTS_URL)).toHaveLength(1);
      expect(JSON.parse(env.values.get('state:push-subscriptions') ?? '[]')).toEqual([]);
      expect(JSON.parse(env.values.get('state:official-news-push-queue') ?? '{}')).toEqual({});
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });
});

describe('Cloudflare Worker KV write budget', () => {
  it('writes the live result and attempt marker in one KV put, skips unchanged results and refreshes on heartbeat', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    let title = 'Izmena organizacije saobraćaja';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost({ title: { rendered: title } })]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(t0);
      const first = await handleRequest(new Request('https://worker.test/live'), env);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ available: true, stale: false, source: 'official-info-post' });
      const stored = JSON.parse(env.values.get('state:official-live') ?? '{}') as { fetchedAt?: number; lastAttemptAt?: number; contentHash?: string };
      expect(stored.fetchedAt).toBe(t0.getTime());
      expect(stored.lastAttemptAt).toBe(t0.getTime());
      expect(typeof stored.contentHash).toBe('string');
      expect(env.putKeys).toEqual(['state:official-live']);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      const t3 = new Date(t0.getTime() + 3 * 60_000);
      jest.setSystemTime(t3);
      const second = await handleRequest(new Request('https://worker.test/live'), env);
      expect(await second.json()).toMatchObject({ available: true, stale: false });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(env.putKeys).toEqual(['state:official-live']);
      expect((JSON.parse(env.values.get('state:official-live') ?? '{}') as { fetchedAt?: number }).fetchedAt).toBe(t0.getTime());

      const t31 = new Date(t0.getTime() + 31 * 60_000);
      jest.setSystemTime(t31);
      const third = await handleRequest(new Request('https://worker.test/live'), env);
      expect(await third.json()).toMatchObject({ available: true, stale: false });
      expect(env.putKeys).toEqual(['state:official-live', 'state:official-live']);
      const heartbeat = JSON.parse(env.values.get('state:official-live') ?? '{}') as { fetchedAt?: number; contentHash?: string };
      expect(heartbeat.fetchedAt).toBe(t31.getTime());
      expect(heartbeat.contentHash).toBe(stored.contentHash);

      title = 'Obustava saobraćaja';
      const t34 = new Date(t0.getTime() + 34 * 60_000);
      jest.setSystemTime(t34);
      const fourth = await handleRequest(new Request('https://worker.test/live'), env);
      expect(await fourth.json()).toMatchObject({ available: true, stale: false });
      expect(env.putKeys).toEqual(['state:official-live', 'state:official-live', 'state:official-live']);
      const changed = JSON.parse(env.values.get('state:official-live') ?? '{}') as { fetchedAt?: number; contentHash?: string };
      expect(changed.fetchedAt).toBe(t34.getTime());
      expect(changed.contentHash).not.toBe(stored.contentHash);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('writes each scheduled live/news cycle once per key and skips unchanged results', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost()]), { status: 200 });
      if (url === NEWS_URL) return new Response(JSON.stringify([newsPost()]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(t0);
      await runScheduled(env, t0);
      expect(env.putKeys.filter((key) => key === 'state:official-live')).toHaveLength(1);
      expect(env.putKeys.filter((key) => key === 'state:official-news')).toHaveLength(1);
      expect(env.putKeys.filter((key) => key === 'state:write-budget')).toHaveLength(0);
      const firstLive = JSON.parse(env.values.get('state:official-live') ?? '{}') as { lastAttemptAt?: number };
      const firstNews = JSON.parse(env.values.get('state:official-news') ?? '{}') as { lastAttemptAt?: number };
      expect(firstLive.lastAttemptAt).toBe(t0.getTime());
      expect(firstNews.lastAttemptAt).toBe(t0.getTime());
      const callsAfterFirst = fetchSpy.mock.calls.length;
      expect(callsAfterFirst).toBe(2);

      const t16 = new Date(t0.getTime() + 16 * 60_000);
      jest.setSystemTime(t16);
      await runScheduled(env, t16);
      expect(fetchSpy.mock.calls.length).toBe(callsAfterFirst + 2);
      expect(env.putKeys.filter((key) => key === 'state:official-live')).toHaveLength(1);
      expect(env.putKeys.filter((key) => key === 'state:official-news')).toHaveLength(1);
      expect((JSON.parse(env.values.get('state:official-news') ?? '{}') as { fetchedAt?: number }).fetchedAt).toBe(t0.getTime());

      const t31 = new Date(t0.getTime() + 31 * 60_000);
      jest.setSystemTime(t31);
      await runScheduled(env, t31);
      expect(env.putKeys.filter((key) => key === 'state:official-live')).toHaveLength(2);
      expect(env.putKeys.filter((key) => key === 'state:official-news')).toHaveLength(2);
      expect((JSON.parse(env.values.get('state:official-live') ?? '{}') as { fetchedAt?: number }).fetchedAt).toBe(t31.getTime());
      expect((JSON.parse(env.values.get('state:official-news') ?? '{}') as { fetchedAt?: number }).fetchedAt).toBe(t31.getTime());
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('serves cached live data with stale flag when KV writes hit the daily limit and pauses further writes', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    let content = '<p>Voz br. 2760 neće saobraćati.</p>';
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost({ content: { rendered: content } })]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      jest.setSystemTime(t0);
      const initial = await handleRequest(new Request('https://worker.test/live'), env);
      expect(initial.status).toBe(200);
      expect(await initial.json()).toMatchObject({ available: true, stale: false });

      content = '<p>Voz br. 7100 neće saobraćati.</p>';
      let rejectedPuts = 0;
      env.SRBIJAVOZ_KV.put = async () => {
        rejectedPuts += 1;
        throw new Error('KV PUT failed: 429 Too Many Requests');
      };
      const t3 = new Date(t0.getTime() + 3 * 60_000);
      jest.setSystemTime(t3);
      const limited = await handleRequest(new Request('https://worker.test/live'), env);
      expect(limited.status).toBe(200);
      const limitedPayload = (await limited.json()) as { available: boolean; stale: boolean; fetchedAt: number; updates: Array<{ trainNumber: number }> };
      expect(limitedPayload.available).toBe(true);
      expect(limitedPayload.stale).toBe(true);
      expect(limitedPayload.fetchedAt).toBe(t0.getTime());
      expect(limitedPayload.updates.map((update) => update.trainNumber)).toEqual([2760]);
      expect(rejectedPuts).toBe(1);

      const callsAfterLimit = fetchSpy.mock.calls.length;
      const t6 = new Date(t0.getTime() + 6 * 60_000);
      jest.setSystemTime(t6);
      const paused = await handleRequest(new Request('https://worker.test/live'), env);
      expect(paused.status).toBe(200);
      const pausedPayload = (await paused.json()) as { available: boolean; stale: boolean; fetchedAt: number; updates: Array<{ trainNumber: number }> };
      expect(pausedPayload).toMatchObject({ available: true, stale: true, fetchedAt: t0.getTime() });
      expect(pausedPayload.updates.map((update) => update.trainNumber)).toEqual([2760]);
      expect(fetchSpy.mock.calls.length).toBe(callsAfterLimit);
      expect(rejectedPuts).toBe(1);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('serves cached news with stale flag when a scheduled write hits the daily limit', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    const oldArticle = {
      id: 7001,
      title: 'Prethodna vest',
      excerpt: 'Stari sadržaj',
      publishedAt: '2026-12-11T08:00:00.000Z',
      url: 'https://srbijavoz.rs/vesti/stara/',
    };
    await env.SRBIJAVOZ_KV.put('state:official-news', JSON.stringify({ items: [oldArticle], fetchedAt: t0.getTime(), available: true, lastAttemptAt: t0.getTime(), contentHash: 'seed-news' }));
    env.putKeys.length = 0;
    let rejectedPuts = 0;
    env.SRBIJAVOZ_KV.put = async () => {
      rejectedPuts += 1;
      throw new Error('KV PUT failed: 429 Too Many Requests');
    };
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost()]), { status: 200 });
      if (url === NEWS_URL) return new Response(JSON.stringify([newsPost({ id: 7500, title: { rendered: 'Nova vest' } })]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      const t16 = new Date(t0.getTime() + 16 * 60_000);
      jest.setSystemTime(t16);
      await runScheduled(env, t16);
      expect(rejectedPuts).toBe(1);
      expect(fetchSpy.mock.calls.some(([url]) => String(url) === NEWS_URL)).toBe(false);
      const response = await handleRequest(new Request('https://worker.test/news'), env);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { available: boolean; stale: boolean; isStale: boolean; items: Array<{ id: number }> };
      expect(payload).toMatchObject({ available: true, stale: true, isStale: true });
      expect(payload.items.map((item) => item.id)).toEqual([7001]);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('backs off polling as the daily write budget approaches its soft limit', async () => {
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    const day = t0.toISOString().slice(0, 10);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify([infoPost()]), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    async function seed(writes: number): Promise<ReturnType<typeof memoryEnv>> {
      const env = memoryEnv();
      await env.SRBIJAVOZ_KV.put('state:write-budget', JSON.stringify({ day, writes }));
      await env.SRBIJAVOZ_KV.put(
        'state:official-live',
        JSON.stringify({ updates: [], notices: [], fetchedAt: t0.getTime(), available: true, lastAttemptAt: t0.getTime(), source: 'official-info-post', contentHash: 'seed' }),
      );
      env.putKeys.length = 0;
      return env;
    }
    jest.useFakeTimers();
    try {
      // 50% of the budget: live interval doubles from 2 to 4 minutes.
      const half = await seed(330);
      jest.setSystemTime(new Date(t0.getTime() + 2.5 * 60_000));
      const callsBefore = fetchSpy.mock.calls.length;
      const throttled = await handleRequest(new Request('https://worker.test/live'), half);
      expect(throttled.status).toBe(200);
      expect(await throttled.json()).toMatchObject({ available: true, stale: false });
      expect(fetchSpy.mock.calls.length).toBe(callsBefore);
      expect(half.putKeys).toHaveLength(0);
      jest.setSystemTime(new Date(t0.getTime() + 4.5 * 60_000));
      await handleRequest(new Request('https://worker.test/live'), half);
      expect(fetchSpy.mock.calls.length).toBe(callsBefore + 1);
      expect(half.putKeys).toEqual(['state:official-live']);

      // 90% of the budget: live interval grows eightfold (16 minutes).
      const near = await seed(590);
      const callsBeforeNear = fetchSpy.mock.calls.length;
      jest.setSystemTime(new Date(t0.getTime() + 7 * 60_000));
      await handleRequest(new Request('https://worker.test/live'), near);
      expect(fetchSpy.mock.calls.length).toBe(callsBeforeNear);
      jest.setSystemTime(new Date(t0.getTime() + 17 * 60_000));
      await handleRequest(new Request('https://worker.test/live'), near);
      expect(fetchSpy.mock.calls.length).toBe(callsBeforeNear + 1);
      expect(near.putKeys).toEqual(['state:official-live']);

      // At the soft limit polling pauses and cached data is returned with stale=true.
      const capped = await seed(650);
      const callsBeforeCap = fetchSpy.mock.calls.length;
      jest.setSystemTime(new Date(t0.getTime() + 20 * 60_000));
      const paused = await handleRequest(new Request('https://worker.test/live'), capped);
      expect(paused.status).toBe(200);
      expect(await paused.json()).toMatchObject({ available: true, stale: true, fetchedAt: t0.getTime() });
      expect(fetchSpy.mock.calls.length).toBe(callsBeforeCap);
      expect(capped.putKeys).toHaveLength(0);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });

  it('persists the daily write budget in batches and handles subscription write failures gracefully', async () => {
    const env = memoryEnv();
    const t0 = new Date('2026-12-11T12:30:00+01:00');
    const day = t0.toISOString().slice(0, 10);
    jest.useFakeTimers();
    try {
      jest.setSystemTime(t0);
      await env.SRBIJAVOZ_KV.put('state:write-budget', JSON.stringify({ day, writes: 5 }));
      env.putKeys.length = 0;
      for (let index = 0; index < 10; index += 1) {
        const response = await postSubscription(env, { token: `ExponentPushToken[budget_${index}]` }, `198.51.100.${100 + index}`);
        expect(response.status).toBe(200);
      }
      expect(env.putKeys.filter((key) => key === 'state:push-subscriptions')).toHaveLength(10);
      expect(env.putKeys.filter((key) => key === 'state:write-budget')).toHaveLength(1);
      const persisted = JSON.parse(env.values.get('state:write-budget') ?? '{}') as { day?: string; writes?: number };
      expect(persisted).toEqual({ day, writes: 16 });
    } finally {
      jest.useRealTimers();
    }

    const failing = memoryEnv();
    failing.SRBIJAVOZ_KV.put = async () => {
      throw new Error('KV PUT failed: 429 Too Many Requests');
    };
    const failed = await handleRequest(
      new Request('https://worker.test/push-subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'ExponentPushToken[failed_1]' }),
      }),
      failing,
    );
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: 'storage limit reached' });
  });

  it('stays under 300 idle KV writes per day, including 100 new subscriptions', async () => {
    const env = memoryEnv();
    const start = new Date('2026-12-11T00:00:00Z');
    const info = [infoPost({ date_gmt: '2026-12-11T00:00:00' })];
    const news = [newsPost({ date_gmt: '2026-12-11T00:00:00' })];
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === INFO_URL) return new Response(JSON.stringify(info), { status: 200 });
      if (url === NEWS_URL) return new Response(JSON.stringify(news), { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    jest.useFakeTimers();
    try {
      let subscriptionsCreated = 0;
      for (let minute = 0; minute < 24 * 60; minute += 5) {
        const at = new Date(start.getTime() + minute * 60_000);
        jest.setSystemTime(at);
        if (subscriptionsCreated < 100) {
          const response = await postSubscription(env, { token: `ExponentPushToken[idle_${subscriptionsCreated}]` }, `203.0.113.${subscriptionsCreated + 1}`);
          expect(response.status).toBe(200);
          subscriptionsCreated += 1;
        }
        await runScheduled(env, at);
      }
      expect(subscriptionsCreated).toBe(100);
      expect(env.putKeys.length).toBe(215);
      expect(env.putKeys.length).toBeLessThanOrEqual(300);
      const budget = JSON.parse(env.values.get('state:write-budget') ?? '{}') as { writes?: number };
      expect(budget.writes).toBeLessThanOrEqual(env.putKeys.length);
      expect(env.putKeys.length - (budget.writes ?? 0)).toBeLessThanOrEqual(9);

      const idleEnv = memoryEnv();
      for (let minute = 0; minute < 24 * 60; minute += 5) {
        const at = new Date(start.getTime() + minute * 60_000);
        jest.setSystemTime(at);
        await runScheduled(idleEnv, at);
      }
      expect(idleEnv.putKeys.length).toBe(105);
      expect(idleEnv.putKeys.length).toBeLessThanOrEqual(300);
    } finally {
      jest.useRealTimers();
      fetchSpy.mockRestore();
    }
  });
});
