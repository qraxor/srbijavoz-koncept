import graphJson from '../data/graph.json';
import scheduleStationMapJson from '../data/schedule-station-map.json';
import { BG_VOZ_PUBLISHED_RUNS, type PublishedRun } from './data';
import {
  appStationIdForMapStation,
  getRailGraphAudit,
  mostFrequentDirectTemplate,
  nextMapRouteDepartures,
  polylineLength,
  polylinePath,
  polylinePointAt,
  resolveMapRoute,
  savedRouteDraftForMapRoute,
  shortestRailSteps,
  slicePolyline,
  type MapRoute,
} from './map-route';
import { MAP_STATIONS, MAP_STATION_BY_ID, baseToScreen, fitCameraToBounds, pickStationAtPoint, projectLngLat, stationScreenPoints, type MapDetailLevel } from './rail-map';
import { sanitizeSavedRoute } from './saved-routes';

const schedule = scheduleStationMapJson as Record<string, string>;
const stationByAppId = (appId: string) => {
  const osmId = schedule[appId];
  const station = osmId ? MAP_STATION_BY_ID.get(osmId) : undefined;
  if (!station) throw new Error(`Missing map station for ${appId}`);
  return station;
};
const routeBetween = (fromId: string, toId: string): MapRoute => {
  const from = schedule[fromId] ?? fromId;
  const to = schedule[toId] ?? toId;
  const route = resolveMapRoute(from, to);
  if (!route) throw new Error(`No route between ${from} and ${to}`);
  return route;
};
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

type RawGraph = {
  nodes: Array<{ id: string; lat: number; lng: number; stationId?: string }>;
  edges: Array<{ id: string; from: string; to: string; lod: Record<MapDetailLevel, Array<[number, number]>> }>;
};
const graph = graphJson as unknown as RawGraph;
const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));

describe('rail graph connectivity', () => {
  it('keeps the whole rail graph and every map station connected', () => {
    const audit = getRailGraphAudit();
    expect(audit.connected).toBe(true);
    expect(audit.components).toBe(1);
    expect(audit.nodes).toBe(502);
    expect(audit.edges).toBe(546);
    expect(audit.stationNodes).toBe(MAP_STATIONS.length);
    expect(audit.stationNodes).toBe(367);

    const root = MAP_STATIONS[0];
    expect(root).toBeDefined();
    const rootNode = graph.nodes.find((node) => node.stationId === root?.id);
    expect(rootNode).toBeDefined();
    for (const station of MAP_STATIONS) {
      const node = graph.nodes.find((candidate) => candidate.stationId === station.id);
      expect(node).toBeDefined();
    }
    for (const station of [MAP_STATIONS[90], MAP_STATIONS[180], MAP_STATIONS[270], MAP_STATIONS[366]]) {
      const node = graph.nodes.find((candidate) => candidate.stationId === station?.id);
      expect(node).toBeDefined();
      expect(shortestRailSteps(rootNode!.id, node!.id)?.length).toBeGreaterThan(0);
    }
  });

  it('stores every edge geometry in from-to order with real endpoints', () => {
    for (const edge of graph.edges) {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      expect(from).toBeDefined();
      expect(to).toBeDefined();
      for (const level of ['overview', 'medium', 'detailed'] as const) {
        const points = edge.lod[level];
        expect(points.length).toBeGreaterThanOrEqual(2);
        const first = points[0];
        const last = points[points.length - 1];
        expect(first).toBeDefined();
        expect(last).toBeDefined();
        expect(Math.abs((first?.[0] ?? 0) - (from?.lng ?? 0))).toBeLessThan(1e-7);
        expect(Math.abs((first?.[1] ?? 0) - (from?.lat ?? 0))).toBeLessThan(1e-7);
        expect(Math.abs((last?.[0] ?? 0) - (to?.lng ?? 0))).toBeLessThan(1e-7);
        expect(Math.abs((last?.[1] ?? 0) - (to?.lat ?? 0))).toBeLessThan(1e-7);
      }
    }
  });
});

describe('direct train templates', () => {
  it('picks the most frequent stop template between two timetable stations', () => {
    expect(mostFrequentDirectTemplate('beograd', 'ovca')).toEqual(['beograd', 'karadjordjevpark', 'vukovspomenik', 'pancevackimost', 'krnjacamost', 'krnjaca', 'sebes', 'ovca']);
    expect(mostFrequentDirectTemplate('batajnica', 'ovca')).toHaveLength(14);
    expect(mostFrequentDirectTemplate('ovca', 'resnik')).toHaveLength(11);
    expect(mostFrequentDirectTemplate('beograd', 'resnik')).toEqual(['beograd', 'rakovica', 'knezevac', 'kijevo', 'resnik']);
    expect(mostFrequentDirectTemplate('rakovica', 'ovca')).toEqual(['rakovica', 'karadjordjevpark', 'vukovspomenik', 'pancevackimost', 'krnjacamost', 'krnjaca', 'sebes', 'ovca']);
    expect(mostFrequentDirectTemplate('lazarevac', 'beograd')).toHaveLength(12);
    expect(mostFrequentDirectTemplate('lazarevac', 'zemun')).toBeNull();
    expect(mostFrequentDirectTemplate('batajnica', 'resnik')).toBeNull();
    expect(mostFrequentDirectTemplate('beograd', 'beograd')).toBeNull();
  });

  it('breaks frequency ties deterministically', () => {
    const run = (number: number, stops: string[]): PublishedRun => ({
      number,
      group: 'test',
      stops: stops.map((stationId) => ({ stationId, time: 480 })),
    });
    expect(mostFrequentDirectTemplate('a', 'c', [run(1, ['a', 'b', 'c']), run(2, ['a', 'd', 'c'])])).toEqual(['a', 'b', 'c']);
    expect(mostFrequentDirectTemplate('a', 'c', [run(1, ['a', 'b', 'c']), run(2, ['a', 'd', 'c']), run(3, ['a', 'd', 'c'])])).toEqual(['a', 'd', 'c']);
    expect(mostFrequentDirectTemplate('a', 'c', [run(1, ['a', 'b', 'c', 'd']), run(2, ['x', 'a', 'c'])])).toEqual(['a', 'b', 'c']);
  });

  it('has every timetable stop mapped to a connected station node', () => {
    for (const appId of Object.keys(schedule)) {
      expect(stationByAppId(appId).isSchedule).toBe(true);
    }
    const adjacentPairs = new Set<string>();
    for (const run of BG_VOZ_PUBLISHED_RUNS) {
      for (let index = 0; index < run.stops.length - 1; index += 1) {
        const from = run.stops[index]?.stationId;
        const to = run.stops[index + 1]?.stationId;
        if (from && to) adjacentPairs.add(`${from}>${to}`);
      }
    }
    expect(adjacentPairs.size).toBeGreaterThan(20);
    for (const pair of adjacentPairs) {
      const [from = '', to = ''] = pair.split('>');
      expect(routeBetween(from, to).direct).toBe(true);
    }
  });
});

describe('routes between ten station pairs', () => {
  const directPairs: Array<[string, string, string]> = [
    ['Beograd → Ovca', 'beograd', 'ovca'],
    ['Batajnica → Beograd', 'batajnica', 'beograd'],
    ['Ovca → Resnik', 'ovca', 'resnik'],
    ['Resnik → Lazarevac', 'resnik', 'lazarevac'],
    ['Beograd → Resnik', 'beograd', 'resnik'],
    ['Lazarevac → Beograd', 'lazarevac', 'beograd'],
    ['Rakovica → Ovca', 'rakovica', 'ovca'],
  ];
  const nonDirectPairs: Array<[string, string, string]> = [
    ['Beograd centar → Kraljevo', schedule.beograd ?? '', 'osm-475575393'],
    ['Kraljevo → Subotica', 'osm-475575393', 'osm-893439322'],
    ['Smederevo → Zrenjanin', 'osm-7825940182', 'osm-10015543358'],
    ['Kragujevac → Valjevo', 'osm-11501870140', 'osm-10120966244'],
  ];
  const pairs = [...directPairs, ...nonDirectPairs];

  it('has ten distinct pairs with direct and no-direct cases', () => {
    expect(pairs).toHaveLength(11);
    expect(new Set(pairs.map(([, from, to]) => `${from}>${to}`)).size).toBe(pairs.length);
    expect(pairs.filter(([, ,], index) => index < directPairs.length)).toHaveLength(7);
    expect(pairs.filter(([, ,], index) => index >= directPairs.length)).toHaveLength(4);
  });

  it.each(pairs)('%s has a continuous jump-free rail route from A to B', (_label, fromId, toId) => {
    const isDirectCase = directPairs.some(([, from, to]) => from === fromId && to === toId);
    const route = routeBetween(fromId, toId);
    const fromOsm = schedule[fromId] ?? fromId;
    const toOsm = schedule[toId] ?? toId;
    const fromStation = MAP_STATION_BY_ID.get(fromOsm);
    const toStation = MAP_STATION_BY_ID.get(toOsm);
    if (!fromStation || !toStation) throw new Error('Missing endpoint station');
    expect(route.direct).toBe(isDirectCase);
    expect(route.lengthM).toBeGreaterThan(0);
    expect(route.points.detailed.length).toBeGreaterThanOrEqual(2);
    expect(route.bounds.minX).toBeLessThanOrEqual(route.bounds.maxX);
    expect(route.bounds.minY).toBeLessThanOrEqual(route.bounds.maxY);

    for (const level of ['overview', 'medium', 'detailed'] as const) {
      const points = route.points[level];
      expect(points.length).toBeGreaterThanOrEqual(2);
      const first = points[0];
      const last = points[points.length - 1];
      expect(first).toBeDefined();
      expect(last).toBeDefined();
      expect(distance(first!, fromStation)).toBeLessThan(0.01);
      expect(distance(last!, toStation)).toBeLessThan(0.01);
      for (let index = 1; index < points.length; index += 1) {
        const gap = distance(points[index - 1]!, points[index]!);
        expect(gap).toBeGreaterThan(0);
        expect(gap).toBeLessThanOrEqual(level === 'detailed' ? 40 : 60);
      }
    }

    if (isDirectCase) {
      expect(route.templateAppIds.length).toBeGreaterThanOrEqual(2);
      expect(route.stopStationIds).toHaveLength(route.templateAppIds.length);
      expect(route.stopStationIds[0]).toBe(fromOsm);
      expect(route.stopStationIds.at(-1)).toBe(toOsm);
      for (const stopId of route.stopStationIds) {
        const stop = MAP_STATION_BY_ID.get(stopId);
        if (!stop) throw new Error(`Missing template stop ${stopId}`);
        expect(route.points.detailed.some((point) => distance(point, stop) < 0.01)).toBe(true);
      }
    } else {
      expect(route.templateAppIds).toEqual([]);
      expect(route.stopStationIds).toEqual([]);
    }
  });

  it('maps OSM stations back to active timetable station ids only for BG:VOZ stops', () => {
    expect(appStationIdForMapStation(schedule.beograd ?? '')).toBe('beograd');
    expect(appStationIdForMapStation(schedule.ovca ?? '')).toBe('ovca');
    expect(appStationIdForMapStation('osm-475575393')).toBeNull();
    expect(appStationIdForMapStation('osm-missing')).toBeNull();
  });

  it('stays continuous while the red highlight slices the route from A to B', () => {
    const route = routeBetween('beograd', 'ovca');
    const points = route.points.detailed;
    let previousLength = 0;
    for (const progress of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      const visible = slicePolyline(points, progress);
      if (progress === 0) {
        expect(visible).toEqual([]);
        continue;
      }
      expect(visible[0]).toEqual(points[0]);
      expect(polylineLength(visible)).toBeGreaterThanOrEqual(previousLength);
      previousLength = polylineLength(visible);
      for (let index = 1; index < visible.length; index += 1) {
        expect(distance(visible[index - 1]!, visible[index]!)).toBeLessThanOrEqual(40);
      }
    }
    expect(polylineLength(slicePolyline(points, 1))).toBeCloseTo(polylineLength(points), 6);
  });

  it.each(pairs)('%s fits its route on screen and taps hit the correct endpoint station', (_label, fromId, toId) => {
    const route = routeBetween(fromId, toId);
    const fromOsm = schedule[fromId] ?? fromId;
    const toOsm = schedule[toId] ?? toId;
    const viewport = { width: 360, height: 420 };
    const camera = fitCameraToBounds(route.bounds, viewport, 28);
    const fromStation = MAP_STATION_BY_ID.get(fromOsm);
    const toStation = MAP_STATION_BY_ID.get(toOsm);
    if (!fromStation || !toStation) throw new Error('Missing endpoint station');
    const fromScreen = baseToScreen(fromStation, camera, viewport);
    const toScreen = baseToScreen(toStation, camera, viewport);
    expect(fromScreen.x).toBeGreaterThanOrEqual(0);
    expect(fromScreen.x).toBeLessThanOrEqual(viewport.width);
    expect(fromScreen.y).toBeGreaterThanOrEqual(0);
    expect(fromScreen.y).toBeLessThanOrEqual(viewport.height);
    expect(toScreen.x).toBeGreaterThanOrEqual(0);
    expect(toScreen.x).toBeLessThanOrEqual(viewport.width);
    expect(toScreen.y).toBeGreaterThanOrEqual(0);
    expect(toScreen.y).toBeLessThanOrEqual(viewport.height);
    const padded = [fromScreen, toScreen].every((point) => point.x >= 28 - 16 && point.x <= viewport.width - 28 + 16 && point.y >= 28 - 16 && point.y <= viewport.height - 28 + 16);
    expect(padded).toBe(true);
    const points = stationScreenPoints(camera, viewport);
    expect(pickStationAtPoint(fromScreen, points)?.id).toBe(fromOsm);
    expect(pickStationAtPoint(toScreen, points)?.id).toBe(toOsm);
    const fromNode = points.find((point) => point.station.id === fromOsm);
    const toNode = points.find((point) => point.station.id === toOsm);
    if (!fromNode || !toNode) throw new Error('Missing endpoint screen point');
    expect(pickStationAtPoint({ x: fromNode.x, y: fromNode.y }, points)?.id).toBe(fromOsm);
    expect(pickStationAtPoint({ x: toNode.x, y: toNode.y }, points)?.id).toBe(toOsm);
  });

  it('uses the most frequent direct template and Dijkstra per adjacent stop pair', () => {
    const route = routeBetween(schedule.beograd ?? '', schedule.ovca ?? '');
    expect(route.direct).toBe(true);
    expect(route.fromAppId).toBe('beograd');
    expect(route.toAppId).toBe('ovca');
    expect(route.templateAppIds).toEqual(mostFrequentDirectTemplate('beograd', 'ovca'));
    expect(route.templateAppIds).toEqual(['beograd', 'karadjordjevpark', 'vukovspomenik', 'pancevackimost', 'krnjacamost', 'krnjaca', 'sebes', 'ovca']);
    expect(route.stopStationIds).toEqual(route.templateAppIds.map((appId) => schedule[appId]));
    expect(route.lengthM).toBeGreaterThan(10_000);
  });

  it('rejects the same station, unknown station ids and returns the reverse route independently', () => {
    expect(resolveMapRoute(schedule.beograd ?? '', schedule.beograd ?? '')).toBeNull();
    expect(resolveMapRoute('osm-missing', schedule.beograd ?? '')).toBeNull();
    expect(resolveMapRoute(schedule.beograd ?? '', 'osm-missing')).toBeNull();
    const forward = routeBetween(schedule.beograd ?? '', schedule.ovca ?? '');
    const reverse = routeBetween(schedule.ovca ?? '', schedule.beograd ?? '');
    expect(forward.direct).toBe(true);
    expect(reverse.direct).toBe(true);
    expect(reverse.templateAppIds[0]).toBe('ovca');
    expect(reverse.templateAppIds.at(-1)).toBe('beograd');
    expect(reverse.points.detailed[0]).toEqual(forward.points.detailed.at(-1));
    expect(reverse.points.detailed.at(-1)).toEqual(forward.points.detailed[0]);
  });
});

describe('next scheduled departures for a map route', () => {
  it('returns the next published trains for a direct pair and respects the limit', () => {
    const morning = new Date(2027, 4, 10, 7, 0);
    const next = nextMapRouteDepartures('beograd', 'ovca', morning, 3);
    expect(next).not.toBeNull();
    expect(next?.dayOffset).toBe(0);
    expect(next?.trips).toHaveLength(3);
    for (const trip of next?.trips ?? []) {
      expect(trip.depart).toBeGreaterThanOrEqual(7 * 60 - 1);
      expect(trip.arrive).toBeGreaterThan(trip.depart);
      expect(trip.from.id).toBe('beograd');
      expect(trip.to.id).toBe('ovca');
      expect(trip.type).toBe('BG:VOZ');
    }
    const departures = (next?.trips ?? []).map((trip) => trip.depart);
    expect(departures).toEqual([...departures].sort((a, b) => a - b));
    expect(nextMapRouteDepartures('beograd', 'ovca', morning, 1)?.trips).toHaveLength(1);
  });

  it('falls back to tomorrow only after the last train and reports empty when nothing runs', () => {
    const lateNight = new Date(2027, 4, 10, 23, 59);
    const tomorrow = nextMapRouteDepartures('beograd', 'ovca', lateNight, 2);
    expect(tomorrow?.dayOffset).toBe(1);
    expect(tomorrow?.trips.length).toBeGreaterThan(0);
    for (const trip of tomorrow?.trips ?? []) expect(trip.dayOffset).toBe(1);

    const expired = new Date(2028, 0, 15, 8, 0);
    expect(nextMapRouteDepartures('beograd', 'ovca', expired, 3)).toEqual({ dayOffset: 0, trips: [] });
    expect(nextMapRouteDepartures('beograd', 'beograd', morning(), 3)).toBeNull();
    expect(nextMapRouteDepartures(null, 'ovca', morning(), 3)).toBeNull();
    expect(nextMapRouteDepartures('beograd', 'ovca', new Date(Number.NaN), 3)).toBeNull();
    expect(nextMapRouteDepartures('beograd', 'ovca', morning(), 0)).toBeNull();
    expect(nextMapRouteDepartures('batajnica', 'resnik', morning(), 3)?.trips).toEqual([]);
  });

  function morning(): Date {
    return new Date(2027, 4, 10, 7, 0);
  }
});

describe('saving a map route to My route', () => {
  it('builds a valid saved-route draft for a direct pair with a stable pair id', () => {
    const direct = routeBetween('beograd', 'ovca');
    const draft = savedRouteDraftForMapRoute(direct, 7 * 60 + 5, 7);
    expect(draft).toEqual({
      id: 'map-beograd-ovca',
      name: '',
      from: 'beograd',
      to: 'ovca',
      departureTime: '07:05',
      warnMinutes: 10,
      walkMinutes: 7,
      enabled: true,
    });
    expect(draft && sanitizeSavedRoute(draft)).toEqual(draft);
    expect(savedRouteDraftForMapRoute(direct, 0, 0)?.departureTime).toBe('00:00');
    expect(savedRouteDraftForMapRoute(direct, 23 * 60 + 59, 999)?.walkMinutes).toBe(120);
    expect(savedRouteDraftForMapRoute(direct, 12 * 60, -5)?.walkMinutes).toBe(0);
    expect(savedRouteDraftForMapRoute(direct, 12 * 60, Number.NaN)?.walkMinutes).toBe(5);
    const reverse = routeBetween('ovca', 'beograd');
    expect(savedRouteDraftForMapRoute(reverse, 12 * 60, 5)?.id).toBe('map-ovca-beograd');
  });

  it('refuses non-direct routes and invalid departure times', () => {
    const nonDirect = routeBetween(schedule.beograd ?? '', 'osm-475575393');
    expect(nonDirect.direct).toBe(false);
    expect(savedRouteDraftForMapRoute(nonDirect, 8 * 60, 5)).toBeNull();
    const direct = routeBetween('beograd', 'ovca');
    expect(savedRouteDraftForMapRoute(direct, Number.NaN, 5)).toBeNull();
    expect(savedRouteDraftForMapRoute(direct, Number.POSITIVE_INFINITY, 5)).toBeNull();
  });
});

describe('route polyline helpers', () => {
  const line = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ];

  it('measures, slices and labels polylines by real length', () => {
    expect(polylineLength(line)).toBe(20);
    expect(polylineLength([])).toBe(0);
    expect(polylineLength([line[0]!])).toBe(0);
    expect(slicePolyline(line, 0)).toEqual([]);
    expect(slicePolyline(line, -1)).toEqual([]);
    expect(slicePolyline(line, 0.25)).toEqual([
      { x: 0, y: 0 },
      { x: 5, y: 0 },
    ]);
    expect(slicePolyline(line, 0.5)).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    expect(slicePolyline(line, 0.75)).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
    ]);
    expect(slicePolyline(line, 1)).toEqual(line);
    expect(slicePolyline(line, 2)).toEqual(line);
    expect(slicePolyline(line, 1)).not.toBe(line);
    expect(slicePolyline([], 0.5)).toEqual([]);
    expect(slicePolyline([{ x: 3, y: 4 }], 0.5)).toEqual([{ x: 3, y: 4 }]);
    expect(polylinePointAt(line, 0.5)).toEqual({ x: 10, y: 0 });
    expect(polylinePointAt(line, 0.75)).toEqual({ x: 10, y: 5 });
    expect(polylinePointAt([], 0.5)).toBeNull();
  });

  it('builds SVG path data and evaluates the real routes through it', () => {
    expect(polylinePath(line)).toBe('M0.00,0.00L10.00,0.00L10.00,10.00');
    expect(polylinePath([])).toBe('');
    const route = routeBetween(schedule.beograd ?? '', schedule.ovca ?? '');
    const detailed = route.points.detailed;
    const path = polylinePath(slicePolyline(detailed, 0.5));
    expect(path.startsWith('M')).toBe(true);
    expect((path.match(/L/g) ?? []).length).toBeGreaterThan(5);
    const end = polylinePointAt(detailed, 0.5);
    expect(end).not.toBeNull();
    expect(end!.x).toBeGreaterThanOrEqual(route.bounds.minX);
    expect(end!.x).toBeLessThanOrEqual(route.bounds.maxX);
    expect(projectLngLat(20, 44).x).toBeGreaterThan(0);
  });
});
