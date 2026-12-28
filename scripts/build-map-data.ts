import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

type Tags = Record<string, string>;
type OsmNode = { type: 'node'; id: number; lat: number; lon: number; tags?: Tags };
type OsmWay = { type: 'way'; id: number; nodes: number[]; tags: Tags };
type OsmElement = OsmNode | OsmWay | { type: string; id: number; tags?: Tags };
type OsmResponse = { elements: OsmElement[]; osm3s?: { timestamp_osm_base?: string } };
type Point = { id: string; lat: number; lon: number };
type RawEdge = { a: Point; b: Point; wayIds: number[]; tags: Tags };
type StationOut = { id: string; osmId: number; name: string; nameSr?: string; nameSrLatn?: string; uicRef?: string; lat: number; lng: number; rank: number; snapDistanceM?: number };
type GraphNode = { id: string; lat: number; lng: number; stationId?: string };
type GraphEdge = {
  id: string;
  from: string;
  to: string;
  lengthM: number;
  wayIds: number[];
  major: boolean;
  lod: { overview: [number, number][]; medium: [number, number][]; detailed: [number, number][] };
};

const root = resolve(import.meta.dirname, '..');
const rawDir = resolve(root, 'data/raw');
const endpoints = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const refresh = process.argv.includes('--refresh');
const wait = (ms: number) => new Promise<void>((resolveWait) => setTimeout(resolveWait, ms));

const routeQuery = `[out:json][timeout:180];\narea["ISO3166-1"="RS"][admin_level=2]->.rs;\nrelation["route"="train"](area.rs);\nway(r);\nout body;\n>;\nout skel qt;`;
const stationQuery = `[out:json][timeout:180];\narea["ISO3166-1"="RS"][admin_level=2]->.rs;\nnode["railway"~"^(station|halt)$"](area.rs);\nout body;`;
const fallbackQuery = `[out:json][timeout:180];\narea["ISO3166-1"="RS"][admin_level=2]->.rs;\nway["railway"="rail"](area.rs)[!"service"];\nout body;\n>;\nout skel qt;`;
const MAX_SEGMENT_M = 50_000; // OSM encodes long rail tunnels (e.g. Zlatibor, 6.2 km) as one segment.
const STITCH_RADIUS_M = 20;
const STITCH_CELL_DEG = 0.0006;
const TINY_DEAD_END_M = 100;
const CORRIDOR_PROBE_MAX_M = 3_000;
const PASSENGER_CORRIDOR_PROBES = [
  {
    id: 'beograd-bar',
    route: 'Beograd–Bar (Serbian section)',
    probes: [
      { name: 'Užice', lat: 43.857, lng: 19.845 },
      { name: 'Priboj', lat: 43.579, lng: 19.529 },
      { name: 'Prijepolje', lat: 43.39, lng: 19.64 },
      { name: 'Brodarevo', lat: 43.24, lng: 19.72 },
    ],
  },
  {
    id: 'beograd-nis',
    route: 'Beograd–Niš',
    probes: [
      { name: 'Beograd Centar', lat: 44.8044, lng: 20.4527 },
      { name: 'Lapovo', lat: 44.186, lng: 21.09 },
      { name: 'Niš', lat: 43.3263, lng: 21.906 },
    ],
  },
  {
    id: 'nis-presevo',
    route: 'Niš–Preševo (south of Niš)',
    probes: [
      { name: 'Vranje', lat: 42.551, lng: 21.9 },
      { name: 'Bujanovac', lat: 42.46, lng: 21.77 },
      { name: 'Preševo', lat: 42.31, lng: 21.65 },
    ],
  },
  {
    id: 'nis-dimitrovgrad',
    route: 'Niš–Dimitrovgrad',
    probes: [
      { name: 'Pirot', lat: 43.155, lng: 22.586 },
      { name: 'Dimitrovgrad', lat: 43.015, lng: 22.777 },
    ],
  },
  {
    id: 'pancevo-zrenjanin-kikinda',
    route: 'Pančevo–Zrenjanin–Kikinda',
    probes: [
      { name: 'Pančevo', lat: 44.873, lng: 20.65 },
      { name: 'Zrenjanin', lat: 45.383, lng: 20.381 },
      { name: 'Kikinda', lat: 45.83, lng: 20.46 },
    ],
  },
  {
    id: 'subotica-horgos',
    route: 'Subotica–Horgoš',
    probes: [
      { name: 'Subotica', lat: 46.099, lng: 19.6686 },
      { name: 'Horgoš', lat: 46.15, lng: 19.96 },
    ],
  },
] as const;

async function loadQuery(file: string, query: string): Promise<OsmResponse> {
  const target = resolve(rawDir, file);
  if (!refresh) {
    try {
      const cached = JSON.parse(await readFile(target, 'utf8')) as OsmResponse;
      if (cached.elements.length > 0) return cached;
    } catch {
      /* fetch the missing snapshot */
    }
  }
  let lastError: unknown;
  for (const [attempt, apiEndpoint] of endpoints.entries()) {
    try {
      const response = await fetch(apiEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'SrbijaVoz-koncept-map-builder/0.1 (offline repository data)' },
        body: new URLSearchParams({ data: query }),
        signal: AbortSignal.timeout(240_000),
      });
      if (!response.ok) throw new Error(`Overpass returned HTTP ${response.status} from ${apiEndpoint}`);
      const content = await response.text();
      const result = JSON.parse(content) as OsmResponse;
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(result)}\n`, 'utf8');
      return result;
    } catch (error) {
      lastError = error;
      if (attempt < endpoints.length - 1) await wait((attempt + 1) * 4_000);
    }
  }
  throw new Error(`Unable to fetch ${file}: ${String(lastError)}`);
}

const radians = (value: number) => (value * Math.PI) / 180;
function distanceM(a: Point, b: Point): number {
  const lat = radians((a.lat + b.lat) / 2);
  const x = radians(b.lon - a.lon) * Math.cos(lat);
  const y = radians(b.lat - a.lat);
  return Math.hypot(x, y) * 6_371_000;
}
function interpolate(a: Point, b: Point, t: number, id: string): Point {
  return { id, lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
}
function project(point: Point, a: Point, b: Point): { t: number; point: Point; distance: number } {
  const cosLat = Math.cos(radians(point.lat));
  const vx = radians(b.lon - a.lon) * cosLat;
  const vy = radians(b.lat - a.lat);
  const wx = radians(point.lon - a.lon) * cosLat;
  const wy = radians(point.lat - a.lat);
  const vv = vx * vx + vy * vy;
  const t = vv === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / vv));
  const projected = interpolate(a, b, t, `snap:${a.id}:${b.id}`);
  return { t, point: projected, distance: distanceM(point, projected) };
}
function pointLineDistance(p: Point, a: Point, b: Point): number {
  return project(p, a, b).distance;
}
function simplify(points: Point[], toleranceM: number): Point[] {
  if (points.length <= 2) return points;
  let maxDistance = 0;
  let maxIndex = 0;
  const start = points[0];
  const end = points[points.length - 1];
  if (!start || !end) return points;
  for (let i = 1; i < points.length - 1; i += 1) {
    const point = points[i];
    if (!point) continue;
    const d = pointLineDistance(point, start, end);
    if (d > maxDistance) {
      maxDistance = d;
      maxIndex = i;
    }
  }
  if (maxDistance <= toleranceM) return [start, end];
  const left = simplify(points.slice(0, maxIndex + 1), toleranceM);
  const right = simplify(points.slice(maxIndex), toleranceM);
  return [...left.slice(0, -1), ...right];
}
function rounded(point: Point): [number, number] {
  return [Number(point.lon.toFixed(5)), Number(point.lat.toFixed(5))];
}
function nameOf(tags: Tags): string | undefined {
  return tags['name:sr-Latn'] ?? tags['name'] ?? tags['name:sr'] ?? tags['name:en'];
}
function transliterate(value: string): string {
  return value
    .replace(/Љ/g, 'Lj')
    .replace(/љ/g, 'lj')
    .replace(/Њ/g, 'Nj')
    .replace(/њ/g, 'nj')
    .replace(/Џ/g, 'Dž')
    .replace(/џ/g, 'dž')
    .replace(
      /[А-Яа-яЂђЈјЋћЏџЉљЊњ]/g,
      (letter) =>
        ({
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
          М: 'M',
          м: 'm',
          Н: 'N',
          н: 'n',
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
          Ш: 'Š',
          ш: 'š',
        })[letter] ?? letter,
    );
}
function stationRank(tags: Tags): number {
  if (tags.uic_ref || tags.railway === 'station') return tags.public_transport === 'station' ? 1 : 2;
  return tags.railway === 'halt' ? 3 : 4;
}
function hasPassengerRailTags(way: OsmWay): boolean {
  const tags = way.tags;
  if (tags.railway !== 'rail' || tags.service || ['industrial', 'military', 'crossover'].includes(tags.usage ?? '')) return false;
  return !['abandoned', 'disused', 'construction', 'razed', 'proposed'].some((key) => {
    const value = tags[key];
    return value !== undefined && value !== 'no';
  });
}
function allowedWay(way: OsmWay, relationWayIds: Set<number>, exclusions: Set<number>, manualIncludes: Set<number>): boolean {
  if (exclusions.has(way.id) || !hasPassengerRailTags(way)) return false;
  if (relationWayIds.has(way.id) || manualIncludes.has(way.id) || way.tags.passenger === 'yes') return true;
  // The fallback query supplies main/branch passenger lines that are missing from OSM train-route relations.
  return way.tags.usage === 'main' || way.tags.usage === 'branch';
}

type EdgeLink = { edge: RawEdge; next: Point };
type Adjacency = Map<string, EdgeLink[]>;

function buildAdjacency(edges: RawEdge[]): Adjacency {
  const adjacency: Adjacency = new Map();
  const add = (edge: RawEdge, from: Point, to: Point) => {
    const links = adjacency.get(from.id);
    if (links) links.push({ edge, next: to });
    else adjacency.set(from.id, [{ edge, next: to }]);
  };
  for (const edge of edges) {
    add(edge, edge.a, edge.b);
    add(edge, edge.b, edge.a);
  }
  return adjacency;
}

function stitchRawSegments(rawSegments: Map<string, RawEdge>): { segments: RawEdge[]; stitchedPairs: number; maxStitchDistanceM: number; duplicateSegmentsCollapsed: number } {
  const rawAdjacency = new Map<string, Set<string>>();
  const pointByRawId = new Map<string, Point>();
  for (const segment of rawSegments.values()) {
    pointByRawId.set(segment.a.id, segment.a);
    pointByRawId.set(segment.b.id, segment.b);
    for (const [from, to] of [
      [segment.a.id, segment.b.id],
      [segment.b.id, segment.a.id],
    ] as const) {
      const neighbours = rawAdjacency.get(from);
      if (neighbours) neighbours.add(to);
      else rawAdjacency.set(from, new Set([to]));
    }
  }
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = parent.get(id) ?? id;
    parent.set(id, root);
    while (root !== (parent.get(root) ?? root)) root = parent.get(root) ?? root;
    let current = id;
    while (current !== root) {
      const next = parent.get(current) ?? root;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const union = (a: string, b: string): boolean => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) return false;
    parent.set(rootB, rootA);
    return true;
  };
  const grid = new Map<string, string[]>();
  for (const [id, point] of pointByRawId) {
    const key = `${Math.floor(point.lat / STITCH_CELL_DEG)}:${Math.floor(point.lon / STITCH_CELL_DEG)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(id);
    else grid.set(key, [id]);
  }
  let stitchedPairs = 0;
  let maxStitchDistanceM = 0;
  for (const [id, neighbours] of rawAdjacency) {
    if (neighbours.size !== 1) continue;
    const point = pointByRawId.get(id);
    if (!point) continue;
    const cellLat = Math.floor(point.lat / STITCH_CELL_DEG);
    const cellLng = Math.floor(point.lon / STITCH_CELL_DEG);
    let closest: { id: string; distanceM: number } | undefined;
    for (let dLat = -1; dLat <= 1; dLat += 1) {
      for (let dLng = -1; dLng <= 1; dLng += 1) {
        for (const otherId of grid.get(`${cellLat + dLat}:${cellLng + dLng}`) ?? []) {
          if (otherId === id) continue;
          const other = pointByRawId.get(otherId);
          if (!other) continue;
          const candidate = distanceM(point, other);
          if (candidate < STITCH_RADIUS_M && (!closest || candidate < closest.distanceM)) closest = { id: otherId, distanceM: candidate };
        }
      }
    }
    if (closest && union(closest.id, id)) {
      stitchedPairs += 1;
      maxStitchDistanceM = Math.max(maxStitchDistanceM, closest.distanceM);
    }
  }
  const membersByRoot = new Map<string, string[]>();
  for (const id of pointByRawId.keys()) {
    const root = find(id);
    const members = membersByRoot.get(root);
    if (members) members.push(id);
    else membersByRoot.set(root, [id]);
  }
  const canonicalPoints = new Map<string, Point>();
  for (const [root, members] of membersByRoot) {
    const representative = [...members].sort((a, b) => (rawAdjacency.get(b)?.size ?? 0) - (rawAdjacency.get(a)?.size ?? 0))[0];
    const point = representative ? pointByRawId.get(representative) : undefined;
    if (point) canonicalPoints.set(root, { ...point, id: root });
  }
  const merged = new Map<string, RawEdge>();
  let duplicateSegmentsCollapsed = 0;
  for (const segment of rawSegments.values()) {
    const rootA = find(segment.a.id);
    const rootB = find(segment.b.id);
    if (rootA === rootB) {
      duplicateSegmentsCollapsed += 1;
      continue;
    }
    const a = canonicalPoints.get(rootA);
    const b = canonicalPoints.get(rootB);
    if (!a || !b) continue;
    const key = rootA < rootB ? `${rootA}:${rootB}` : `${rootB}:${rootA}`;
    const previous = merged.get(key);
    if (previous) {
      for (const wayId of segment.wayIds) if (!previous.wayIds.includes(wayId)) previous.wayIds.push(wayId);
      duplicateSegmentsCollapsed += 1;
    } else {
      merged.set(key, { ...segment, a, b, wayIds: [...segment.wayIds] });
    }
  }
  return { segments: [...merged.values()], stitchedPairs, maxStitchDistanceM, duplicateSegmentsCollapsed };
}

function edgeKey(a: Point, b: Point): string {
  return a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
}

const routes = await loadQuery('train-routes.json', routeQuery);
await wait(5_000);
const stationsResponse = await loadQuery('stations.json', stationQuery);
await wait(5_000);
let fallback: OsmResponse = { elements: [] };
let fallbackQueryError: string | null = null;
if (process.argv.includes('--fetch-fallback')) {
  try {
    fallback = await loadQuery('rail-fallback.json', fallbackQuery);
  } catch (error) {
    fallbackQueryError = String(error);
  }
} else {
  try {
    fallback = JSON.parse(await readFile(resolve(rawDir, 'rail-fallback.json'), 'utf8')) as OsmResponse;
  } catch {
    fallbackQueryError = 'Not fetched yet. Run npm run build:map-data -- --fetch-fallback to compare unclassified railways.';
  }
}
const routeWays = routes.elements.filter((item): item is OsmWay => item.type === 'way');
const fallbackWays = fallback.elements.filter((item): item is OsmWay => item.type === 'way');
const relationWayIds = new Set(routeWays.map((way) => way.id));
const exclusionsData = JSON.parse(await readFile(resolve(root, 'data/map-exclusions.json'), 'utf8')) as { excludeWayIds: number[]; includeWayIds: number[] };
const exclusions = new Set(exclusionsData.excludeWayIds);
const manualIncludes = new Set(exclusionsData.includeWayIds);
const nodes = new Map<number, Point>();
for (const element of [...routes.elements, ...fallback.elements]) {
  if (element.type === 'node' && 'lat' in element && 'lon' in element) nodes.set(element.id, { id: String(element.id), lat: element.lat, lon: element.lon });
}
const uniqueWays = new Map<number, OsmWay>();
for (const way of [...routeWays, ...fallbackWays]) uniqueWays.set(way.id, way);
const includedWays = [...uniqueWays.values()].filter((way) => allowedWay(way, relationWayIds, exclusions, manualIncludes));
const includedWayIds = new Set(includedWays.map((way) => way.id));
const selectedFallbackWays = fallbackWays.filter((way) => includedWayIds.has(way.id) && !relationWayIds.has(way.id));
const rawSegments = new Map<string, RawEdge>();
let skippedLongSegments = 0;
for (const way of includedWays) {
  for (let i = 0; i < way.nodes.length - 1; i += 1) {
    const aid = way.nodes[i];
    const bid = way.nodes[i + 1];
    if (aid === undefined || bid === undefined || aid === bid) continue;
    const a = nodes.get(aid);
    const b = nodes.get(bid);
    if (!a || !b) continue;
    if (distanceM(a, b) > MAX_SEGMENT_M) {
      skippedLongSegments += 1;
      continue;
    }
    const key = aid < bid ? `${aid}:${bid}` : `${bid}:${aid}`;
    const prior = rawSegments.get(key);
    if (prior) {
      if (!prior.wayIds.includes(way.id)) prior.wayIds.push(way.id);
    } else rawSegments.set(key, { a, b, wayIds: [way.id], tags: way.tags });
  }
}
const stitched = stitchRawSegments(rawSegments);
const segments = stitched.segments;

const stationElements = stationsResponse.elements.filter((item): item is OsmNode => item.type === 'node' && 'lat' in item && 'lon' in item && item.tags !== undefined);
const stationOut: StationOut[] = [];
const unmatched: Array<{ osmId: number; name: string; distanceM: number }> = [];
const duplicateStationsSkipped: Array<{ name: string; osmId: number; keptOsmId: number }> = [];
const edgeCuts = new Map<string, Array<{ t: number; point: Point; stationId: string }>>();
for (const item of stationElements) {
  const tags = item.tags ?? {};
  const sourceName = nameOf(tags);
  if (!sourceName) continue;
  const name = transliterate(sourceName);
  const sourcePoint: Point = { id: String(item.id), lat: item.lat, lon: item.lon };
  const existingDuplicate = stationOut.find(
    (station) => station.name.toLocaleLowerCase('sr-Latn') === name.toLocaleLowerCase('sr-Latn') && distanceM({ id: 'candidate', lat: station.lat, lon: station.lng }, sourcePoint) < STITCH_RADIUS_M,
  );
  if (existingDuplicate) {
    duplicateStationsSkipped.push({ name, osmId: item.id, keptOsmId: existingDuplicate.osmId });
    continue;
  }
  let closest: { key: string; t: number; point: Point; distance: number } | undefined;
  for (const edge of segments) {
    const candidate = project(sourcePoint, edge.a, edge.b);
    const key = edgeKey(edge.a, edge.b);
    if (!closest || candidate.distance < closest.distance) closest = { key, ...candidate };
  }
  const stationId = `osm-${item.id}`;
  const rank = stationRank(tags);
  const station: StationOut = {
    id: stationId,
    osmId: item.id,
    name,
    ...((tags['name:sr'] ?? (/[А-Яа-яЂђЈјЋћЏџЉљЊњ]/.test(sourceName) ? sourceName : undefined)) ? { nameSr: tags['name:sr'] ?? sourceName } : {}),
    nameSrLatn: tags['name:sr-Latn'] ?? name,
    ...(tags.uic_ref ? { uicRef: tags.uic_ref } : {}),
    lat: Number(item.lat.toFixed(5)),
    lng: Number(item.lon.toFixed(5)),
    rank,
  };
  if (!closest || closest.distance > 150) {
    unmatched.push({ osmId: item.id, name, distanceM: closest ? Math.round(closest.distance) : -1 });
    stationOut.push(station);
    continue;
  }
  station.snapDistanceM = Math.round(closest.distance);
  const cuts = edgeCuts.get(closest.key) ?? [];
  cuts.push({ t: closest.t, point: { ...closest.point, id: stationId }, stationId });
  edgeCuts.set(closest.key, cuts);
  station.lat = Number(closest.point.lat.toFixed(5));
  station.lng = Number(closest.point.lon.toFixed(5));
  stationOut.push(station);
}

const graphSegments: RawEdge[] = [];
for (const edge of segments) {
  const cuts = (edgeCuts.get(edgeKey(edge.a, edge.b)) ?? []).sort((x, y) => x.t - y.t);
  const points = [edge.a, ...cuts.filter((cut) => cut.t >= 0 && cut.t <= 1).map((cut) => cut.point), edge.b];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b && a.id !== b.id) graphSegments.push({ ...edge, a, b });
  }
}

const stationNodeIds = new Set(stationOut.filter((station) => station.snapDistanceM !== undefined).map((station) => station.id));
let activeSegments = graphSegments;
let tinyDeadEndsPruned = 0;
while (true) {
  const adjacency = buildAdjacency(activeSegments);
  let pathToRemove: RawEdge[] | undefined;
  for (const [start, links] of adjacency) {
    if (links.length !== 1 || stationNodeIds.has(start)) continue;
    const path: RawEdge[] = [];
    let totalLengthM = 0;
    let endsAtLeafStation = false;
    let previous: string | undefined;
    let current = start;
    while (true) {
      const nextLink = (adjacency.get(current) ?? []).find((link) => link.next.id !== previous);
      if (!nextLink) break;
      path.push(nextLink.edge);
      totalLengthM += distanceM(nextLink.edge.a, nextLink.edge.b);
      const nextId = nextLink.next.id;
      const nextDegree = adjacency.get(nextId)?.length ?? 0;
      if (stationNodeIds.has(nextId)) {
        endsAtLeafStation = nextDegree === 1;
        break;
      }
      if (nextDegree !== 2) break;
      previous = current;
      current = nextId;
    }
    if (!endsAtLeafStation && path.length > 0 && totalLengthM < TINY_DEAD_END_M) {
      pathToRemove = path;
      break;
    }
  }
  if (!pathToRemove) break;
  const removeSet = new Set(pathToRemove);
  activeSegments = activeSegments.filter((edge) => !removeSet.has(edge));
  tinyDeadEndsPruned += pathToRemove.length;
}

const prunedExtraComponents: Array<{ nodes: number; edges: number; lengthM: number; center: { lat: number; lng: number }; reason: string }> = [];
{
  const adjacency = buildAdjacency(activeSegments);
  const pointByNodeId = new Map<string, Point>();
  for (const edge of activeSegments) {
    pointByNodeId.set(edge.a.id, edge.a);
    pointByNodeId.set(edge.b.id, edge.b);
  }
  const seen = new Set<string>();
  const keptNodes = new Set<string>();
  for (const start of adjacency.keys()) {
    if (seen.has(start)) continue;
    const queue = [start];
    const componentNodes: string[] = [];
    const componentEdges = new Set<RawEdge>();
    seen.add(start);
    while (queue.length) {
      const current = queue.pop();
      if (!current) continue;
      componentNodes.push(current);
      for (const link of adjacency.get(current) ?? []) {
        componentEdges.add(link.edge);
        if (!seen.has(link.next.id)) {
          seen.add(link.next.id);
          queue.push(link.next.id);
        }
      }
    }
    if (componentNodes.some((id) => stationNodeIds.has(id))) {
      for (const id of componentNodes) keptNodes.add(id);
      continue;
    }
    const points = componentNodes.map((id) => pointByNodeId.get(id)).filter((point): point is Point => point !== undefined);
    const lengthM = [...componentEdges].reduce((sum, edge) => sum + distanceM(edge.a, edge.b), 0);
    prunedExtraComponents.push({
      nodes: componentNodes.length,
      edges: componentEdges.size,
      lengthM: Math.round(lengthM),
      center: {
        lat: Number((points.reduce((sum, point) => sum + point.lat, 0) / points.length).toFixed(4)),
        lng: Number((points.reduce((sum, point) => sum + point.lon, 0) / points.length).toFixed(4)),
      },
      reason: 'No passenger station; removed service, foreign or orphan track fragment',
    });
  }
  activeSegments = activeSegments.filter((edge) => keptNodes.has(edge.a.id) && keptNodes.has(edge.b.id));
}

const adjacency = buildAdjacency(activeSegments);
const stationIds = new Map(stationOut.map((station) => [station.id, station.id]));
const critical = new Set([...adjacency].filter(([id, links]) => links.length !== 2 || stationIds.has(id)).map(([id]) => id));
const finalPoints = new Map<string, Point>();
for (const edge of activeSegments) {
  finalPoints.set(edge.a.id, edge.a);
  finalPoints.set(edge.b.id, edge.b);
}
const nodesOut = new Map<string, GraphNode>();
for (const id of critical) {
  const point = finalPoints.get(id);
  if (point) nodesOut.set(id, { id, lat: Number(point.lat.toFixed(5)), lng: Number(point.lon.toFixed(5)), ...(stationIds.has(id) ? { stationId: id } : {}) });
}
const visited = new Set<RawEdge>();
const graphEdges: GraphEdge[] = [];
for (const start of critical) {
  for (const link of adjacency.get(start) ?? []) {
    if (visited.has(link.edge)) continue;
    const path: Point[] = [link.edge.a.id === start ? link.edge.a : link.edge.b];
    let previous: string | undefined;
    let current = start;
    let edge = link.edge;
    let wayIds = new Set<number>();
    let major = false;
    while (!visited.has(edge)) {
      visited.add(edge);
      wayIds = new Set([...wayIds, ...edge.wayIds]);
      major ||= edge.tags.usage === 'main' || Number(edge.tags.tracks ?? '1') >= 2;
      const next = edge.a.id === current ? edge.b : edge.a;
      path.push(next);
      if (critical.has(next.id)) {
        const from = start;
        const to = next.id;
        const lengthM = path.slice(1).reduce((sum, point, index) => sum + distanceM(path[index]!, point), 0);
        const id = `${from}>${to}:${graphEdges.length}`;
        graphEdges.push({
          id,
          from,
          to,
          lengthM: Math.round(lengthM),
          wayIds: [...wayIds],
          major,
          lod: {
            overview: simplify(path, 100).map(rounded),
            medium: simplify(path, 30).map(rounded),
            detailed: simplify(path, 5).map(rounded),
          },
        });
        break;
      }
      const nextLink = (adjacency.get(next.id) ?? []).find((candidate) => candidate.next.id !== current && candidate.edge !== edge);
      if (!nextLink) break;
      previous = current;
      current = next.id;
      edge = nextLink.edge;
      if (previous === current) break;
    }
  }
}
const graph = { source: 'OpenStreetMap', generatedAt: new Date().toISOString(), osmTimestamp: routes.osm3s?.timestamp_osm_base ?? null, nodes: [...nodesOut.values()], edges: graphEdges };
const stationFile = { source: 'OpenStreetMap', generatedAt: new Date().toISOString(), stations: stationOut };
const timetable = JSON.parse(await readFile(resolve(root, 'src/bgvoz-2026-2027-timetable.json'), 'utf8')) as { runs: Array<{ stops: Array<{ stationId: string }> }> };
const appData = await readFile(resolve(root, 'src/data.ts'), 'utf8');
const appStations = [...appData.matchAll(/\{ id: '([^']+)', name: '([^']+)', lat: ([0-9.]+), lng: ([0-9.]+)/g)].map((match) => ({
  id: match[1] ?? '',
  name: match[2] ?? '',
  lat: Number(match[3]),
  lng: Number(match[4]),
}));
const normalizeName = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'dj')
    .toLocaleLowerCase('sr-Latn');
const stationOverrides = JSON.parse(await readFile(resolve(root, 'data/station-overrides.json'), 'utf8')) as Record<string, number>;
const stationsByOsmId = new Map(stationOut.map((station) => [station.osmId, station]));
const stationByNormalizedName = new Map<string, StationOut>();
for (const station of stationOut) {
  for (const candidate of [station.name, station.nameSr, station.nameSrLatn].filter((value): value is string => Boolean(value))) {
    stationByNormalizedName.set(normalizeName(candidate), station);
  }
}
const cityRouteMatch = /export const BG_VOZ_ROUTES: string\[\]\[\] = \[([\s\S]*?)\];/.exec(appData);
const allServiceStations = cityRouteMatch?.[1]?.match(/'([^']+)'/g)?.map((value) => value.slice(1, -1)) ?? [];
const scheduleStationIds = [...new Set(timetable.runs.flatMap((run) => run.stops.map((stop) => stop.stationId)))];
const userRouteStationIds = [...new Set(allServiceStations)];
const scheduleMapping = Object.fromEntries(
  scheduleStationIds.flatMap((id) => {
    const appStation = appStations.find((station) => station.id === id);
    if (!appStation) return [];
    const override = stationOverrides[id] ? stationsByOsmId.get(stationOverrides[id]) : undefined;
    const match = override ?? stationByNormalizedName.get(normalizeName(appStation.name));
    return match ? [[id, match.id]] : [];
  }),
);
const unmatchedScheduleStations = scheduleStationIds.filter((id) => !(id in scheduleMapping));
const unmatchedUserRouteStations = userRouteStationIds.filter(
  (id) => !(id in scheduleMapping) && !stationByNormalizedName.has(normalizeName(appStations.find((station) => station.id === id)?.name ?? '')),
);
const unmatchedStationDetails = unmatchedScheduleStations.map((id) => {
  const appStation = appStations.find((station) => station.id === id);
  if (!appStation) return { id, name: 'No existing station record' };
  const nearest = stationOut
    .map((station) => ({ station, distance: distanceM({ id, lat: appStation.lat, lon: appStation.lng }, { id: station.id, lat: station.lat, lon: station.lng }) }))
    .sort((a, b) => a.distance - b.distance)[0];
  return { id, name: appStation.name, nearestCandidate: nearest?.station.name ?? null, nearestOsmId: nearest?.station.osmId ?? null, distanceM: nearest ? Math.round(nearest.distance) : null };
});
const geojson = {
  type: 'FeatureCollection',
  features: [
    ...graphEdges.map((edge) => ({ type: 'Feature', properties: { id: edge.id, wayIds: edge.wayIds.join(','), major: edge.major }, geometry: { type: 'LineString', coordinates: edge.lod.medium } })),
    ...stationOut.map((station) => ({ type: 'Feature', properties: { id: station.id, name: station.name, rank: station.rank }, geometry: { type: 'Point', coordinates: [station.lng, station.lat] } })),
  ],
};
const graphAdjacency = new Map<string, string[]>();
for (const edge of graphEdges) {
  graphAdjacency.set(edge.from, [...(graphAdjacency.get(edge.from) ?? []), edge.to]);
  graphAdjacency.set(edge.to, [...(graphAdjacency.get(edge.to) ?? []), edge.from]);
}
const components: string[][] = [];
const connected = new Set<string>();
for (const node of graph.nodes) {
  if (connected.has(node.id)) continue;
  const component: string[] = [];
  const queue = [node.id];
  connected.add(node.id);
  while (queue.length) {
    const current = queue.pop();
    if (!current) continue;
    component.push(current);
    for (const next of graphAdjacency.get(current) ?? []) {
      if (!connected.has(next)) {
        connected.add(next);
        queue.push(next);
      }
    }
  }
  components.push(component);
}
components.sort((a, b) => b.length - a.length);
const mainComponent = new Set(components[0] ?? []);
const stationById = new Map(stationOut.map((station) => [station.id, station]));
const disconnectedScheduleStations = scheduleStationIds.flatMap((id) => {
  const mapped = scheduleMapping[id];
  if (!mapped || mainComponent.has(mapped)) return [];
  const appStation = appStations.find((station) => station.id === id);
  return [{ id, name: appStation?.name ?? id, osmId: mapped, reason: 'not in the largest connected graph component' }];
});
function isConnected(start: string, target: string): boolean {
  const queue = [start];
  const visited = new Set(queue);
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    if (current === target) return true;
    for (const next of graphAdjacency.get(current) ?? [])
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
  }
  return false;
}
const failedScheduleLegs = [
  ...new Set(
    timetable.runs.flatMap((run) =>
      run.stops.slice(1).flatMap((stop, index) => {
        const previousStop = run.stops[index];
        const from = previousStop ? scheduleMapping[previousStop.stationId] : undefined;
        const to = scheduleMapping[stop.stationId];
        return from && to && !isConnected(from, to) ? [`${previousStop?.stationId}>${stop.stationId}`] : [];
      }),
    ),
  ),
];
const componentStations = components.map((component) => ({
  size: component.length,
  stations: component.flatMap((id) => {
    const station = stationById.get(id);
    return station ? [station.name] : [];
  }),
}));
const prunedStationlessNodes = prunedExtraComponents.reduce((sum, component) => sum + component.nodes, 0);
const trackPoints = graphEdges.flatMap((edge) => edge.lod.detailed);
function nearestTrackDistanceM(lat: number, lng: number): number {
  const target: Point = { id: 'probe', lat, lon: lng };
  let nearest = Infinity;
  for (const [lon, pointLat] of trackPoints) {
    nearest = Math.min(nearest, distanceM(target, { id: 'track', lat: pointLat, lon }));
  }
  return nearest;
}
const passengerCorridors = PASSENGER_CORRIDOR_PROBES.map((corridor) => {
  const probes = corridor.probes.map((probe) => ({ name: probe.name, nearestTrackM: Math.round(nearestTrackDistanceM(probe.lat, probe.lng)) }));
  return { id: corridor.id, route: corridor.route, loaded: probes.every((probe) => probe.nearestTrackM <= CORRIDOR_PROBE_MAX_M), probes };
});
const report = {
  generatedAt: new Date().toISOString(),
  osmTimestamp: routes.osm3s?.timestamp_osm_base ?? null,
  stationOsmTimestamp: stationsResponse.osm3s?.timestamp_osm_base ?? null,
  routeRelationWays: routeWays.length,
  fallbackWays: fallbackWays.length,
  fallbackQueryError,
  selectedFallbackWays: selectedFallbackWays.length,
  includedWays: includedWays.length,
  skippedLongSegments,
  stitchedEndpointPairs: stitched.stitchedPairs,
  maxStitchDistanceM: Number(stitched.maxStitchDistanceM.toFixed(1)),
  duplicateSegmentsCollapsed: stitched.duplicateSegmentsCollapsed,
  tinyDeadEndsPruned,
  tinyDeadEndMaxM: TINY_DEAD_END_M,
  stitchRadiusM: STITCH_RADIUS_M,
  prunedStationlessComponents: [...prunedExtraComponents].sort((a, b) => b.nodes - a.nodes),
  prunedStationlessNodes,
  graphNodes: graph.nodes.length,
  graphEdges: graph.edges.length,
  connectedComponents: components.length,
  componentSizes: components.map((component) => component.length),
  componentStations,
  passengerCorridorsLoaded: passengerCorridors.filter((corridor) => corridor.loaded).length,
  passengerCorridors,
  stations: stationOut.length,
  duplicateStationsSkipped,
  unattachedStations: unmatched,
  scheduleStations: scheduleStationIds.length,
  scheduleStationsConnected: scheduleStationIds.filter((id) => {
    const mapped = scheduleMapping[id];
    return Boolean(mapped && mainComponent.has(mapped));
  }).length,
  unmatchedScheduleStations,
  unmatchedStationDetails,
  disconnectedScheduleStations,
  scheduleStationMapping: scheduleMapping,
  userRouteStations: userRouteStationIds.length,
  unmatchedUserRouteStations,
  failedScheduleLegs,
  graphBytes: Buffer.byteLength(JSON.stringify(graph)),
  geojsonBytes: Buffer.byteLength(JSON.stringify(geojson)),
};
if (process.argv.includes('--strict-schedule-map') && (unmatchedScheduleStations.length > 0 || disconnectedScheduleStations.length > 0)) {
  throw new Error(`Schedule stations are not connected: ${[...unmatchedScheduleStations, ...disconnectedScheduleStations.map((station) => station.id)].join(', ')}`);
}
await mkdir(resolve(root, 'data'), { recursive: true });
await writeFile(resolve(root, 'data/graph.json'), `${JSON.stringify(graph)}\n`);
await writeFile(resolve(root, 'data/stations.json'), `${JSON.stringify(stationFile)}\n`);
await writeFile(resolve(root, 'data/railways.geojson'), `${JSON.stringify(geojson)}\n`);
await writeFile(resolve(root, 'data/schedule-station-map.json'), `${JSON.stringify(scheduleMapping, null, 2)}\n`);
await writeFile(resolve(root, 'data/map-report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(
  JSON.stringify(
    {
      generatedAt: report.generatedAt,
      osmTimestamp: report.osmTimestamp,
      routeWays: report.routeRelationWays,
      fallbackWays: report.fallbackWays,
      selectedFallbackWays: report.selectedFallbackWays,
      includedWays: report.includedWays,
      skippedLongSegments: report.skippedLongSegments,
      graphNodes: report.graphNodes,
      graphEdges: report.graphEdges,
      connectedComponents: report.connectedComponents,
      componentSizes: report.componentSizes,
      stitchedEndpointPairs: report.stitchedEndpointPairs,
      maxStitchDistanceM: report.maxStitchDistanceM,
      duplicateSegmentsCollapsed: report.duplicateSegmentsCollapsed,
      tinyDeadEndsPruned: report.tinyDeadEndsPruned,
      prunedStationlessNodes: report.prunedStationlessNodes,
      passengerCorridorsLoaded: report.passengerCorridorsLoaded,
      passengerCorridors: report.passengerCorridors.map((corridor) => `${corridor.id}:${corridor.loaded ? 'ok' : 'missing'}`),
      stationCount: report.stations,
      scheduleStations: report.scheduleStations,
      scheduleStationsConnected: report.scheduleStationsConnected,
      unmatchedScheduleStations: report.unmatchedScheduleStations,
      disconnectedScheduleStations: report.disconnectedScheduleStations,
      unmatchedUserRouteStations: report.unmatchedUserRouteStations,
      failedScheduleLegs: report.failedScheduleLegs,
      unattachedStationCount: report.unattachedStations.length,
      dataBytes: report.graphBytes + Buffer.byteLength(JSON.stringify(stationFile)),
    },
    null,
    2,
  ),
);
