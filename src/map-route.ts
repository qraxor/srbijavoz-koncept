import graphJson from '../data/graph.json';
import scheduleStationMapJson from '../data/schedule-station-map.json';
import { BG_VOZ_PUBLISHED_RUNS, fmt, generate, type Trip } from './data';
import { MAP_STATION_BY_ID, projectLngLat, type MapBounds, type MapDetailLevel, type MapPoint } from './rail-map';

/**
 * Map routing works on the stitched OSM rail graph from Stage 5.1.
 * Direct trains are taken from the active timetable's most frequent stop template;
 * geometry for each adjacent stop pair comes from Dijkstra over real track edges.
 */

type RawGraph = {
  nodes: Array<{ id: string; lat: number; lng: number; stationId?: string }>;
  edges: Array<{
    id: string;
    from: string;
    to: string;
    lengthM: number;
    major: boolean;
    lod: Record<MapDetailLevel, Array<[number, number]>>;
  }>;
};

type RawStationNode = RawGraph['nodes'][number];
type GraphEdge = RawGraph['edges'][number];
type AdjacencyEntry = { to: string; edge: GraphEdge; forward: boolean };
export type RailTraversalStep = { fromNodeId: string; toNodeId: string; edgeId: string; forward: boolean; lengthM: number };

export type RailGraphAudit = { nodes: number; edges: number; stationNodes: number; components: number; connected: boolean };
export type MapRoute = {
  /** Stable identity for animations and effects. */
  key: string;
  fromStationId: string;
  toStationId: string;
  /** Active timetable station ids when there is a direct BG:VOZ train, otherwise null. */
  fromAppId: string | null;
  toAppId: string | null;
  direct: boolean;
  /** Timetable stop order (app ids) of the chosen direct template; empty without a direct train. */
  templateAppIds: string[];
  /** OSM station ids along the chosen direct template; empty without a direct train. */
  stopStationIds: string[];
  points: Record<MapDetailLevel, MapPoint[]>;
  bounds: MapBounds;
  lengthM: number;
};

const GRAPH = graphJson as unknown as RawGraph;
const SCHEDULE_STATION_TO_OSM = scheduleStationMapJson as Record<string, string>;
const APP_BY_OSM_STATION = new Map<string, string>(Object.entries(SCHEDULE_STATION_TO_OSM).map(([appId, osmId]) => [osmId, appId]));
export const MAP_DETAIL_LEVELS: readonly MapDetailLevel[] = ['overview', 'medium', 'detailed'];

const NODE_BY_ID = new Map<string, RawStationNode>(GRAPH.nodes.map((node) => [node.id, node]));
const STATION_NODE_ID = new Map<string, string>();
for (const node of GRAPH.nodes) {
  if (node.stationId) STATION_NODE_ID.set(node.stationId, node.id);
}

const ADJACENCY = new Map<string, AdjacencyEntry[]>();
for (const edge of GRAPH.edges) {
  const forwardList = ADJACENCY.get(edge.from) ?? [];
  forwardList.push({ to: edge.to, edge, forward: true });
  ADJACENCY.set(edge.from, forwardList);
  const backwardList = ADJACENCY.get(edge.to) ?? [];
  backwardList.push({ to: edge.from, edge, forward: false });
  ADJACENCY.set(edge.to, backwardList);
}

let cachedAudit: RailGraphAudit | null = null;

/** Connectivity audit of the rail graph used by the map (cached). */
export function getRailGraphAudit(): RailGraphAudit {
  if (cachedAudit) return cachedAudit;
  const seen = new Set<string>();
  let components = 0;
  for (const node of GRAPH.nodes) {
    if (seen.has(node.id)) continue;
    components += 1;
    const queue = [node.id];
    seen.add(node.id);
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) continue;
      for (const entry of ADJACENCY.get(current) ?? []) {
        if (seen.has(entry.to)) continue;
        seen.add(entry.to);
        queue.push(entry.to);
      }
    }
  }
  let stationNodes = 0;
  for (const stationId of STATION_NODE_ID.keys()) if (MAP_STATION_BY_ID.has(stationId)) stationNodes += 1;
  cachedAudit = { nodes: GRAPH.nodes.length, edges: GRAPH.edges.length, stationNodes, components, connected: components === 1 };
  return cachedAudit;
}

/** Dijkstra over the rail graph by real track length (metres). Returns null when unreachable. */
export function shortestRailSteps(startNodeId: string, goalNodeId: string): RailTraversalStep[] | null {
  if (!NODE_BY_ID.has(startNodeId) || !NODE_BY_ID.has(goalNodeId)) return null;
  if (startNodeId === goalNodeId) return [];
  const distances = new Map<string, number>([[startNodeId, 0]]);
  const previous = new Map<string, { node: string; step: RailTraversalStep }>();
  const visited = new Set<string>();
  for (;;) {
    let current: string | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const [node, distance] of distances) {
      if (visited.has(node) || distance >= best) continue;
      best = distance;
      current = node;
    }
    if (current === null) return null;
    if (current === goalNodeId) break;
    visited.add(current);
    for (const entry of ADJACENCY.get(current) ?? []) {
      if (visited.has(entry.to)) continue;
      const candidate = best + entry.edge.lengthM;
      const known = distances.get(entry.to);
      if (known !== undefined && candidate >= known) continue;
      distances.set(entry.to, candidate);
      previous.set(entry.to, {
        node: current,
        step: { fromNodeId: current, toNodeId: entry.to, edgeId: entry.edge.id, forward: entry.forward, lengthM: entry.edge.lengthM },
      });
    }
  }
  const steps: RailTraversalStep[] = [];
  let cursor = goalNodeId;
  while (cursor !== startNodeId) {
    const entry = previous.get(cursor);
    if (!entry) return null;
    steps.push(entry.step);
    cursor = entry.node;
  }
  steps.reverse();
  return steps;
}

/**
 * Most frequent stop template of direct runs between two timetable stations, sliced to [from, to].
 * Ties are broken deterministically by the joined stop key.
 */
export function mostFrequentDirectTemplate(fromAppId: string, toAppId: string, runs: typeof BG_VOZ_PUBLISHED_RUNS = BG_VOZ_PUBLISHED_RUNS): string[] | null {
  if (fromAppId === toAppId) return null;
  const counts = new Map<string, { stops: string[]; count: number }>();
  for (const run of runs) {
    const fromIndex = run.stops.findIndex((stop) => stop.stationId === fromAppId);
    if (fromIndex < 0) continue;
    const toIndex = run.stops.findIndex((stop, index) => index > fromIndex && stop.stationId === toAppId);
    if (toIndex < 0) continue;
    const stops = run.stops.slice(fromIndex, toIndex + 1).map((stop) => stop.stationId);
    const key = stops.join('>');
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { stops, count: 1 });
  }
  let bestKey: string | null = null;
  let best: { stops: string[]; count: number } | null = null;
  for (const [key, entry] of counts) {
    if (!best || entry.count > best.count || (entry.count === best.count && (bestKey === null || key < bestKey))) {
      best = entry;
      bestKey = key;
    }
  }
  return best ? [...best.stops] : null;
}

const EDGE_BY_ID = new Map<string, GraphEdge>(GRAPH.edges.map((edge) => [edge.id, edge]));

function geometryForSteps(steps: readonly RailTraversalStep[], level: MapDetailLevel): MapPoint[] {
  const points: MapPoint[] = [];
  for (const step of steps) {
    const edge = EDGE_BY_ID.get(step.edgeId);
    if (!edge) continue;
    const raw = edge.lod[level] ?? edge.lod.detailed ?? edge.lod.medium ?? edge.lod.overview ?? [];
    for (let index = 0; index < raw.length; index += 1) {
      const [lng, lat] = raw[step.forward ? index : raw.length - 1 - index] ?? [];
      if (lng === undefined || lat === undefined) continue;
      const point = projectLngLat(lng, lat);
      const last = points.at(-1);
      if (last && Math.hypot(point.x - last.x, point.y - last.y) <= 1e-9) continue;
      points.push(point);
    }
  }
  return points;
}

function boundsForPoints(points: readonly MapPoint[]): MapBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return { minX, minY, maxX, maxY };
}

function buildRoute(
  fromStationId: string,
  toStationId: string,
  steps: readonly RailTraversalStep[],
  direct: boolean,
  templateAppIds: readonly string[],
  fromAppId: string | null,
  toAppId: string | null,
): MapRoute | null {
  const points = {
    overview: geometryForSteps(steps, 'overview'),
    medium: geometryForSteps(steps, 'medium'),
    detailed: geometryForSteps(steps, 'detailed'),
  };
  if (points.detailed.length < 2) return null;
  const stopStationIds = templateAppIds.flatMap((appId) => {
    const osmId = SCHEDULE_STATION_TO_OSM[appId];
    return osmId ? [osmId] : [];
  });
  return {
    key: `${fromStationId}>${toStationId}:${direct ? 'direct' : 'shortest'}:${templateAppIds.join('>')}`,
    fromStationId,
    toStationId,
    fromAppId: direct ? fromAppId : null,
    toAppId: direct ? toAppId : null,
    direct,
    templateAppIds: [...templateAppIds],
    stopStationIds,
    points,
    bounds: boundsForPoints(points.detailed),
    lengthM: steps.reduce((total, step) => total + step.lengthM, 0),
  };
}

/**
 * Route between two map stations:
 * - a direct BG:VOZ stop template + Dijkstra for every adjacent stop pair when a direct train exists;
 * - otherwise the shortest rail path over the graph (rendered dashed and labelled «bez direktnog voza»).
 */
export function resolveMapRoute(fromStationId: string, toStationId: string): MapRoute | null {
  if (fromStationId === toStationId) return null;
  if (!MAP_STATION_BY_ID.has(fromStationId) || !MAP_STATION_BY_ID.has(toStationId)) return null;
  const startNodeId = STATION_NODE_ID.get(fromStationId);
  const goalNodeId = STATION_NODE_ID.get(toStationId);
  if (!startNodeId || !goalNodeId) return null;

  const fromAppId = APP_BY_OSM_STATION.get(fromStationId) ?? null;
  const toAppId = APP_BY_OSM_STATION.get(toStationId) ?? null;
  if (fromAppId && toAppId) {
    const template = mostFrequentDirectTemplate(fromAppId, toAppId);
    if (template) {
      const steps: RailTraversalStep[] = [];
      let connected = true;
      for (let index = 0; index < template.length - 1; index += 1) {
        const fromOsm = SCHEDULE_STATION_TO_OSM[template[index] ?? ''];
        const toOsm = SCHEDULE_STATION_TO_OSM[template[index + 1] ?? ''];
        const legStart = fromOsm ? STATION_NODE_ID.get(fromOsm) : undefined;
        const legEnd = toOsm ? STATION_NODE_ID.get(toOsm) : undefined;
        if (legStart && legEnd && legStart === legEnd) continue;
        const leg = legStart && legEnd ? shortestRailSteps(legStart, legEnd) : null;
        if (!leg || leg.length === 0) {
          connected = false;
          break;
        }
        steps.push(...leg);
      }
      if (connected && steps.length > 0) {
        const directRoute = buildRoute(fromStationId, toStationId, steps, true, template, fromAppId, toAppId);
        if (directRoute) return directRoute;
      }
    }
  }

  const shortest = shortestRailSteps(startNodeId, goalNodeId);
  if (!shortest || shortest.length === 0) return null;
  return buildRoute(fromStationId, toStationId, shortest, false, [], null, null);
}

/** Active timetable station id (e.g. «beograd») behind an OSM map station, or null for non-BG:VOZ stations. */
export function appStationIdForMapStation(stationId: string): string | null {
  return APP_BY_OSM_STATION.get(stationId) ?? null;
}

export type MapRouteDepartures = {
  /** 0 = today's remaining departures, 1 = first departures tomorrow when today is finished. */
  dayOffset: 0 | 1;
  trips: Trip[];
};

/**
 * Next scheduled departures for a direct map route, using the same published-timetable
 * generator as the rest of the app (closures, validity and service days included).
 */
export function nextMapRouteDepartures(fromAppId: string | null, toAppId: string | null, now: Date = new Date(), limit: number = 3): MapRouteDepartures | null {
  if (!fromAppId || !toAppId || fromAppId === toAppId || !(limit > 0) || Number.isNaN(now.getTime())) return null;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  for (const dayOffset of [0, 1] as const) {
    const trips = generate(fromAppId, toAppId, dayOffset, now).filter((trip) => dayOffset > 0 || trip.depart >= nowMin - 1);
    if (trips.length > 0) return { dayOffset, trips: trips.slice(0, Math.floor(limit)) };
  }
  return { dayOffset: 0, trips: [] };
}

export type MapRouteSavedDraft = {
  id: string;
  name: string;
  from: string;
  to: string;
  departureTime: string;
  warnMinutes: number;
  walkMinutes: number;
  enabled: boolean;
};

/**
 * Draft for «Moj put» from a direct map route and its next departure.
 * The id is stable per ordered station pair so repeated saves update one saved route.
 */
export function savedRouteDraftForMapRoute(route: MapRoute, departureMin: number, walkMinutes: number): MapRouteSavedDraft | null {
  if (!route.direct || !route.fromAppId || !route.toAppId) return null;
  if (!Number.isFinite(departureMin)) return null;
  const walk = Number.isFinite(walkMinutes) ? Math.max(0, Math.min(120, Math.round(walkMinutes))) : 5;
  return {
    id: `map-${route.fromAppId}-${route.toAppId}`,
    name: '',
    from: route.fromAppId,
    to: route.toAppId,
    departureTime: fmt(Math.round(departureMin)),
    warnMinutes: 10,
    walkMinutes: walk,
    enabled: true,
  };
}

export function polylineLength(points: readonly MapPoint[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    if (!a || !b) continue;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

/** SVG path data for a base-coordinate polyline. */
export function polylinePath(points: readonly MapPoint[]): string {
  if (points.length === 0) return '';
  let data = '';
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!point) continue;
    data += `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`;
  }
  return data;
}

/** First fraction of a polyline by length (0 returns empty, 1 returns a copy of all points). */
export function slicePolyline(points: readonly MapPoint[], progress: number): MapPoint[] {
  if (points.length === 0) return [];
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 1));
  if (clamped <= 0) return [];
  const first = points[0];
  if (!first) return [];
  if (clamped >= 1) return [...points];
  const total = polylineLength(points);
  if (total <= 0) return [first];
  const target = total * clamped;
  const result: MapPoint[] = [first];
  let accumulated = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (!previous || !current) continue;
    const segment = Math.hypot(current.x - previous.x, current.y - previous.y);
    if (accumulated + segment >= target) {
      const ratio = segment > 0 ? (target - accumulated) / segment : 0;
      result.push({ x: previous.x + (current.x - previous.x) * ratio, y: previous.y + (current.y - previous.y) * ratio });
      return result;
    }
    result.push(current);
    accumulated += segment;
  }
  return result;
}

/** Point at a fraction of the polyline length, used to anchor the «bez direktnog voza» label. */
export function polylinePointAt(points: readonly MapPoint[], fraction: number): MapPoint | null {
  const clamped = Math.max(0, Math.min(1, fraction));
  const sliced = slicePolyline(points, clamped);
  return sliced.at(-1) ?? null;
}
