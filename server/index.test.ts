import { handleRequest, isCriticalServiceNotice, officialSrbijaVozUrl, type Env } from './index';

function memoryEnv(): Env & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    SRBIJAVOZ_KV: {
      async get(key, type) {
        const value = values.get(key);
        if (value === undefined) return null;
        return type === 'json' ? (JSON.parse(value) as unknown) : value;
      },
      async put(key, value) {
        values.set(key, value);
      },
    },
    values,
  };
}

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
