import graphJson from '../data/graph.json';
import stationsJson from '../data/stations.json';
import scheduleStationMapJson from '../data/schedule-station-map.json';

export type MapDetailLevel = 'overview' | 'medium' | 'detailed';
export type MapPoint = { x: number; y: number };
export type MapViewport = { width: number; height: number };
export type MapCamera = { scale: number; centerX: number; centerY: number };
export type MapSelection = { fromId: string | null; toId: string | null };
export type StationScreenPoint = { station: MapStation; x: number; y: number };

export type MapStation = {
  id: string;
  /** Serbian Latin name (also used for English and Russian). */
  name: string;
  /** Serbian Cyrillic name when OpenStreetMap provides one. */
  nameCyrillic: string;
  lat: number;
  lng: number;
  /** Web Mercator map coordinates in a [0..MAP_BASE_WIDTH] × [0..MAP_BASE_HEIGHT] space. */
  x: number;
  y: number;
  rank: number;
  tier: number;
  isSchedule: boolean;
  search: string;
};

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

type RawStation = {
  id: string;
  osmId: number;
  name: string;
  nameSr?: string;
  nameSrLatn?: string;
  lat: number;
  lng: number;
  rank: number;
  snapDistanceM?: number;
};

type RawStationFile = { stations: RawStation[] };

const GRAPH = graphJson as unknown as RawGraph;
const RAW_STATIONS = (stationsJson as unknown as RawStationFile).stations;
const SCHEDULE_IDS = new Set(Object.values(scheduleStationMapJson as Record<string, string>));

export const MAP_BASE_HEIGHT = 1000;
export const MAP_MIN_SCALE = 0.8;
export const MAP_MAX_SCALE = 8;
/** Whole-network view leaves a small breathing margin around the graph. */
export const MAP_FIT_RATIO = 0.94;
export const DETAIL_OVERVIEW_MAX_SCALE = 1.6;
export const DETAIL_MEDIUM_MAX_SCALE = 3.2;
/** Touch targets are circles with a 32 pt diameter (the requirement is at least 24 pt). */
export const STATION_HIT_RADIUS_PT = 16;
export const TAP_SLOP_PT = 4;
export const DOUBLE_TAP_MS = 280;
export const DOUBLE_TAP_DISTANCE_PT = 28;

export const LABEL_POSITIONS = ['right', 'top-right', 'top', 'bottom-right', 'bottom', 'left', 'top-left', 'bottom-left'] as const;
export type LabelPosition = (typeof LABEL_POSITIONS)[number];

const LETTER_EQUIVALENTS: Record<string, string> = {
  đ: 'dj',
  ђ: 'dj',
  љ: 'lj',
  њ: 'nj',
  џ: 'dz',
  ј: 'j',
  ћ: 'c',
  ч: 'c',
  ш: 's',
  ж: 'z',
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  з: 'z',
  и: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'c',
};

/** Diacritic-, case- and script-insensitive search key shared by Latin and Cyrillic names. */
export function normalizeSearchText(value: string): string {
  let mapped = '';
  for (const character of value.toLowerCase()) {
    mapped += LETTER_EQUIVALENTS[character] ?? character;
  }
  return mapped
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const MAJOR_HUB_NAMES = new Set(
  [
    'Beograd centar',
    'Novi Sad',
    'Subotica',
    'Niš',
    'Kraljevo',
    'Kruševac',
    'Valjevo',
    'Šid',
    'Požega',
    'Užice',
    'Bar',
    'Vranje',
    'Leskovac',
    'Lapovo',
    'Stara Pazova',
    'Inđija',
    'Ruma',
    'Zrenjanin',
    'Sombor',
    'Pančevo glavna',
    'Kragujevac',
    'Jagodina',
    'Požarevac',
    'Smederevo',
    'Zaječar',
    'Pirot',
    'Dimitrovgrad',
    'Kikinda',
    'Vršac',
    'Šabac',
    'Sremska Mitrovica',
    'Loznica',
    'Zvornik',
    'Čačak',
    'Zlatibor',
    'Priboj',
    'Prijepolje',
    'Raška',
    'Trstenik',
    'Vrnjačka Banja',
    'Ćuprija',
    'Paraćin',
    'Aleksinac',
    'Knjaževac',
    'Negotin',
    'Majdanpek',
    'Senta',
    'Bačka Topola',
  ].map(normalizeSearchText),
);

/** Standard spherical Web Mercator (EPSG:3857) in unit coordinates. */
export function mercatorProject(lng: number, lat: number): MapPoint {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const sin = Math.sin((clampedLat * Math.PI) / 180);
  return {
    x: (lng + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  };
}

const graphStationNodeIds = new Set(GRAPH.nodes.flatMap((node) => (node.stationId ? [node.stationId] : [])));
const attachedRawStations = RAW_STATIONS.filter((station) => graphStationNodeIds.has(station.id));

const mercatorBounds = (() => {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const include = (lng: number, lat: number): void => {
    const point = mercatorProject(lng, lat);
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  };
  for (const edge of GRAPH.edges) {
    const points = edge.lod.detailed ?? edge.lod.medium ?? edge.lod.overview ?? [];
    for (const [lng, lat] of points) include(lng, lat);
  }
  for (const station of attachedRawStations) include(station.lng, station.lat);
  return { minX, maxX, minY, maxY };
})();

const mercatorSpanY = Math.max(1e-12, mercatorBounds.maxY - mercatorBounds.minY);
export const MAP_BASE_WIDTH = ((mercatorBounds.maxX - mercatorBounds.minX) / mercatorSpanY) * MAP_BASE_HEIGHT;

/** Project [lng, lat] into the aspect-correct base map coordinate space. */
export function projectLngLat(lng: number, lat: number): MapPoint {
  const point = mercatorProject(lng, lat);
  return {
    x: ((point.x - mercatorBounds.minX) / mercatorSpanY) * MAP_BASE_HEIGHT,
    y: ((mercatorBounds.maxY - point.y) / mercatorSpanY) * MAP_BASE_HEIGHT,
  };
}

function stationTier(station: RawStation, isSchedule: boolean): number {
  if (MAJOR_HUB_NAMES.has(normalizeSearchText(station.name))) return 0;
  if (isSchedule) return 1;
  if (station.rank === 1) return 2;
  return 3;
}

const mapStations: MapStation[] = attachedRawStations
  .map((station) => {
    const point = projectLngLat(station.lng, station.lat);
    const name = station.nameSrLatn ?? station.name;
    const nameCyrillic = station.nameSr ?? station.name;
    const isSchedule = SCHEDULE_IDS.has(station.id);
    return {
      id: station.id,
      name,
      nameCyrillic,
      lat: station.lat,
      lng: station.lng,
      x: point.x,
      y: point.y,
      rank: station.rank,
      tier: stationTier(station, isSchedule),
      isSchedule,
      search: [name, nameCyrillic, station.name].map(normalizeSearchText).join(' '),
    };
  })
  .sort((a, b) => {
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

export const MAP_STATIONS: readonly MapStation[] = mapStations;
export const MAP_STATION_BY_ID: ReadonlyMap<string, MapStation> = new Map(mapStations.map((station) => [station.id, station]));
export const MAP_STATION_IDS: ReadonlySet<string> = new Set(MAP_STATION_BY_ID.keys());

export function stationDisplayName(station: MapStation, language: string): string {
  return language.startsWith('sr-Cyrl') ? station.nameCyrillic : station.name;
}

/** Search both scripts; a blank query returns every station sorted by the visible name. */
export function searchMapStations(query: string, language: string): MapStation[] {
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean);
  const matches = tokens.length === 0 ? mapStations : mapStations.filter((station) => tokens.every((token) => station.search.includes(token)));
  return [...matches].sort((a, b) => {
    const left = normalizeSearchText(stationDisplayName(a, language));
    const right = normalizeSearchText(stationDisplayName(b, language));
    if (left !== right) return left < right ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function detailLevelForScale(scale: number): MapDetailLevel {
  if (scale < DETAIL_OVERVIEW_MAX_SCALE) return 'overview';
  if (scale < DETAIL_MEDIUM_MAX_SCALE) return 'medium';
  return 'detailed';
}

export type RailPaths = { major: string; minor: string };
const railPathCache = new Map<MapDetailLevel, RailPaths>();

/** Real rail geometry from graph.json, grouped into two path strings per detail level. */
export function getRailPaths(level: MapDetailLevel): RailPaths {
  const cached = railPathCache.get(level);
  if (cached) return cached;
  const major: string[] = [];
  const minor: string[] = [];
  for (const edge of GRAPH.edges) {
    const points = edge.lod[level] ?? edge.lod.detailed ?? edge.lod.medium ?? edge.lod.overview ?? [];
    if (points.length === 0) continue;
    let part = '';
    for (let index = 0; index < points.length; index += 1) {
      const [lng, lat] = points[index];
      const point = projectLngLat(lng, lat);
      part += `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)},${point.y.toFixed(2)}`;
    }
    (edge.major ? major : minor).push(part);
  }
  const result = { major: major.join(' '), minor: minor.join(' ') };
  railPathCache.set(level, result);
  return result;
}

export const DEFAULT_MAP_CAMERA: MapCamera = { scale: 1, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sameCamera(a: MapCamera, b: MapCamera): boolean {
  return Math.abs(a.scale - b.scale) < 1e-6 && Math.abs(a.centerX - b.centerX) < 1e-6 && Math.abs(a.centerY - b.centerY) < 1e-6;
}

/** Pixels per base map unit at scale 1 for this viewport. */
export function fitPixelsPerBase(viewport: MapViewport): number {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return 0;
  return Math.min(viewport.width / MAP_BASE_WIDTH, viewport.height / MAP_BASE_HEIGHT) * MAP_FIT_RATIO;
}

export function pixelsPerBase(camera: MapCamera, viewport: MapViewport): number {
  return fitPixelsPerBase(viewport) * camera.scale;
}

export function clampCamera(camera: MapCamera, viewport: MapViewport): MapCamera {
  const scale = Number.isFinite(camera.scale) ? clamp(camera.scale, MAP_MIN_SCALE, MAP_MAX_SCALE) : 1;
  const fit = fitPixelsPerBase(viewport);
  let centerX = Number.isFinite(camera.centerX) ? camera.centerX : MAP_BASE_WIDTH / 2;
  let centerY = Number.isFinite(camera.centerY) ? camera.centerY : MAP_BASE_HEIGHT / 2;
  if (fit > 0) {
    const ppb = fit * scale;
    const halfWidth = viewport.width / (2 * ppb);
    const halfHeight = viewport.height / (2 * ppb);
    centerX = halfWidth * 2 >= MAP_BASE_WIDTH ? MAP_BASE_WIDTH / 2 : clamp(centerX, halfWidth, MAP_BASE_WIDTH - halfWidth);
    centerY = halfHeight * 2 >= MAP_BASE_HEIGHT ? MAP_BASE_HEIGHT / 2 : clamp(centerY, halfHeight, MAP_BASE_HEIGHT - halfHeight);
  } else {
    centerX = MAP_BASE_WIDTH / 2;
    centerY = MAP_BASE_HEIGHT / 2;
  }
  return { scale, centerX, centerY };
}

export function baseToScreen(point: MapPoint, camera: MapCamera, viewport: MapViewport): MapPoint {
  const ppb = pixelsPerBase(camera, viewport);
  return {
    x: (point.x - camera.centerX) * ppb + viewport.width / 2,
    y: (point.y - camera.centerY) * ppb + viewport.height / 2,
  };
}

export function screenToBase(point: MapPoint, camera: MapCamera, viewport: MapViewport): MapPoint {
  const ppb = pixelsPerBase(camera, viewport);
  if (ppb <= 0) return { x: camera.centerX, y: camera.centerY };
  return {
    x: camera.centerX + (point.x - viewport.width / 2) / ppb,
    y: camera.centerY + (point.y - viewport.height / 2) / ppb,
  };
}

/** Move the camera with a screen-pixel drag delta (positive dx drags the map right). */
export function panCamera(camera: MapCamera, dx: number, dy: number, viewport: MapViewport): MapCamera {
  const ppb = pixelsPerBase(camera, viewport);
  if (ppb <= 0) return camera;
  return clampCamera({ ...camera, centerX: camera.centerX - dx / ppb, centerY: camera.centerY - dy / ppb }, viewport);
}

/** Zoom around a screen point while keeping the base coordinate under that point fixed. */
export function zoomCameraAt(camera: MapCamera, factor: number, focal: MapPoint, viewport: MapViewport): MapCamera {
  const baseCamera = clampCamera(camera, viewport);
  if (!Number.isFinite(factor) || factor <= 0) return baseCamera;
  const anchor = screenToBase(focal, baseCamera, viewport);
  const scale = clamp(baseCamera.scale * factor, MAP_MIN_SCALE, MAP_MAX_SCALE);
  const ppb = fitPixelsPerBase(viewport) * scale;
  if (ppb <= 0) return clampCamera({ ...baseCamera, scale }, viewport);
  const centerX = anchor.x - (focal.x - viewport.width / 2) / ppb;
  const centerY = anchor.y - (focal.y - viewport.height / 2) / ppb;
  return clampCamera({ scale, centerX, centerY }, viewport);
}

export function centerCameraOnStation(camera: MapCamera, station: MapStation, viewport: MapViewport): MapCamera {
  return clampCamera({ ...camera, centerX: station.x, centerY: station.y }, viewport);
}

export type MapBounds = { minX: number; minY: number; maxX: number; maxY: number };

/** Frame a base-coordinate bounding box inside the viewport, optionally reserving space at the bottom (e.g. for an overlay card). */
export function fitCameraToBounds(bounds: MapBounds, viewport: MapViewport, padding: number = 36, bottomPadding: number = 0): MapCamera {
  const fit = fitPixelsPerBase(viewport);
  if (!(fit > 0)) return clampCamera({ ...DEFAULT_MAP_CAMERA }, viewport);
  const safePadding = Math.max(0, Math.min(padding, Math.min(viewport.width, viewport.height) / 2 - 1));
  const bottom = Math.max(safePadding, Math.min(padding + Math.max(0, bottomPadding), viewport.height - 1));
  const availableWidth = Math.max(1, viewport.width - safePadding * 2);
  const availableHeight = Math.max(1, viewport.height - safePadding - bottom);
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
  const scale = clamp(Math.min(availableWidth / spanX, availableHeight / spanY) / fit, MAP_MIN_SCALE, MAP_MAX_SCALE);
  const ppb = fit * scale;
  const centerY = (bounds.minY + bounds.maxY) / 2 + (bottom - safePadding) / (2 * ppb);
  return clampCamera({ scale, centerX: (bounds.minX + bounds.maxX) / 2, centerY }, viewport);
}

/** Smoothly interpolate camera position and zoom (geometric in scale) for a route-fit transition. */
export function interpolateCamera(from: MapCamera, to: MapCamera, t: number, viewport: MapViewport): MapCamera {
  const progress = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  const start = clampCamera(from, viewport);
  const end = clampCamera(to, viewport);
  const scale = start.scale > 0 && end.scale > 0 ? start.scale * Math.pow(end.scale / start.scale, progress) : end.scale;
  return clampCamera(
    {
      scale,
      centerX: start.centerX + (end.centerX - start.centerX) * progress,
      centerY: start.centerY + (end.centerY - start.centerY) * progress,
    },
    viewport,
  );
}

/** Normalize persisted map state and migrate the old 0/0 default centre to the real map centre. */
export function sanitizeMapState(raw: unknown): MapSelection & MapCamera {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const fromId = typeof input.fromId === 'string' && MAP_STATION_IDS.has(input.fromId) ? input.fromId : null;
  const toId = fromId !== null && typeof input.toId === 'string' && input.toId !== fromId && MAP_STATION_IDS.has(input.toId) ? input.toId : null;
  const scale = typeof input.scale === 'number' && Number.isFinite(input.scale) ? clamp(input.scale, MAP_MIN_SCALE, MAP_MAX_SCALE) : DEFAULT_MAP_CAMERA.scale;
  const rawCenterX = input.centerX;
  const rawCenterY = input.centerY;
  const validCentre =
    typeof rawCenterX === 'number' &&
    Number.isFinite(rawCenterX) &&
    rawCenterX > 0 &&
    rawCenterX < MAP_BASE_WIDTH &&
    typeof rawCenterY === 'number' &&
    Number.isFinite(rawCenterY) &&
    rawCenterY > 0 &&
    rawCenterY < MAP_BASE_HEIGHT;
  return {
    fromId,
    toId,
    scale,
    centerX: validCentre ? (rawCenterX as number) : DEFAULT_MAP_CAMERA.centerX,
    centerY: validCentre ? (rawCenterY as number) : DEFAULT_MAP_CAMERA.centerY,
  };
}

/** First tap chooses «Od», second «Do», third restarts; tapping an already selected station clears the pair. */
export function nextStationSelection(selection: MapSelection, stationId: string): MapSelection {
  if (selection.fromId === stationId || selection.toId === stationId) return { fromId: null, toId: null };
  if (!selection.fromId) return { fromId: stationId, toId: null };
  if (!selection.toId) return { fromId: selection.fromId, toId: stationId };
  return { fromId: stationId, toId: null };
}

export function stationScreenPoints(camera: MapCamera, viewport: MapViewport, stations: readonly MapStation[] = MAP_STATIONS): StationScreenPoint[] {
  return stations.map((station) => {
    const point = baseToScreen(station, camera, viewport);
    return { station, x: point.x, y: point.y };
  });
}

/** Pick the nearest station whose circular touch target contains the point, or null outside all targets. */
export function pickStationAtPoint(point: MapPoint, points: readonly StationScreenPoint[], radius: number = STATION_HIT_RADIUS_PT): MapStation | null {
  if (!(radius > 0)) return null;
  const maxDistanceSq = radius * radius;
  let best: StationScreenPoint | null = null;
  let bestDistanceSq = Number.POSITIVE_INFINITY;
  for (const candidate of points) {
    const dx = candidate.x - point.x;
    const dy = candidate.y - point.y;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq > maxDistanceSq) continue;
    const closer = distanceSq < bestDistanceSq - 1e-9;
    const tiedButFirstById = Math.abs(distanceSq - bestDistanceSq) <= 1e-9 && best !== null && candidate.station.id < best.station.id;
    if (closer || tiedButFirstById) {
      best = candidate;
      bestDistanceSq = distanceSq;
    }
  }
  return best?.station ?? null;
}

export type LabelRect = { x: number; y: number; w: number; h: number };
export type LabelCandidate = {
  id: string;
  text: string;
  x: number;
  y: number;
  /** Lower numbers are placed first. */
  priority: number;
  /** False keeps the station as a marker obstacle but does not place its label at this zoom level. */
  label: boolean;
};
export type MapLabelLayout = {
  id: string;
  text: string;
  /** Text anchor point in viewport pixels. */
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  rect: LabelRect;
  position: LabelPosition;
};

export const MAP_LABEL_FONT_SIZE = 11.5;
const LABEL_GAP_PT = 8;
const LABEL_DIAGONAL_FACTOR = 0.9;
const LABEL_COLLISION_PAD_PT = 2;
const LABEL_VIEWPORT_INSET_PT = 2;
const LABEL_MARKER_OBSTACLE_RADIUS_PT = 5;

export function estimateLabelWidth(text: string, fontSize: number = MAP_LABEL_FONT_SIZE): number {
  return Math.max(fontSize, text.length * fontSize * 0.57);
}

function overlaps(a: LabelRect, b: LabelRect, pad: number): boolean {
  return a.x - pad < b.x + b.w && a.x + a.w + pad > b.x && a.y - pad < b.y + b.h && a.y + a.h + pad > b.y;
}

/**
 * Greedy label placement in eight positions around each station. Every station is an
 * obstacle, candidates are ranked by priority, and placed labels never overlap.
 */
export function layoutStationLabels(candidates: readonly LabelCandidate[], viewport: MapViewport, fontSize: number = MAP_LABEL_FONT_SIZE): MapLabelLayout[] {
  if (!(viewport.width > 0) || !(viewport.height > 0)) return [];
  const lineHeight = fontSize * 1.1;
  const obstacles: LabelRect[] = [];
  for (const candidate of candidates) {
    if (
      candidate.x < -LABEL_MARKER_OBSTACLE_RADIUS_PT ||
      candidate.y < -LABEL_MARKER_OBSTACLE_RADIUS_PT ||
      candidate.x > viewport.width + LABEL_MARKER_OBSTACLE_RADIUS_PT ||
      candidate.y > viewport.height + LABEL_MARKER_OBSTACLE_RADIUS_PT
    )
      continue;
    obstacles.push({
      x: candidate.x - LABEL_MARKER_OBSTACLE_RADIUS_PT,
      y: candidate.y - LABEL_MARKER_OBSTACLE_RADIUS_PT,
      w: LABEL_MARKER_OBSTACLE_RADIUS_PT * 2,
      h: LABEL_MARKER_OBSTACLE_RADIUS_PT * 2,
    });
  }
  const ranked = candidates.filter((candidate) => candidate.label).sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: MapLabelLayout[] = [];
  for (const candidate of ranked) {
    const width = estimateLabelWidth(candidate.text, fontSize);
    const diagonalGap = LABEL_GAP_PT * LABEL_DIAGONAL_FACTOR;
    for (const position of LABEL_POSITIONS) {
      let rect: LabelRect;
      let anchor: MapLabelLayout['anchor'];
      let textX: number;
      switch (position) {
        case 'right':
          rect = { x: candidate.x + LABEL_GAP_PT, y: candidate.y - lineHeight / 2, w: width, h: lineHeight };
          anchor = 'start';
          textX = rect.x;
          break;
        case 'left':
          rect = { x: candidate.x - LABEL_GAP_PT - width, y: candidate.y - lineHeight / 2, w: width, h: lineHeight };
          anchor = 'end';
          textX = rect.x + width;
          break;
        case 'top':
          rect = { x: candidate.x - width / 2, y: candidate.y - LABEL_GAP_PT - lineHeight, w: width, h: lineHeight };
          anchor = 'middle';
          textX = candidate.x;
          break;
        case 'bottom':
          rect = { x: candidate.x - width / 2, y: candidate.y + LABEL_GAP_PT, w: width, h: lineHeight };
          anchor = 'middle';
          textX = candidate.x;
          break;
        case 'top-right':
          rect = { x: candidate.x + diagonalGap, y: candidate.y - diagonalGap - lineHeight, w: width, h: lineHeight };
          anchor = 'start';
          textX = rect.x;
          break;
        case 'top-left':
          rect = { x: candidate.x - diagonalGap - width, y: candidate.y - diagonalGap - lineHeight, w: width, h: lineHeight };
          anchor = 'end';
          textX = rect.x + width;
          break;
        case 'bottom-right':
          rect = { x: candidate.x + diagonalGap, y: candidate.y + diagonalGap, w: width, h: lineHeight };
          anchor = 'start';
          textX = rect.x;
          break;
        case 'bottom-left':
          rect = { x: candidate.x - diagonalGap - width, y: candidate.y + diagonalGap, w: width, h: lineHeight };
          anchor = 'end';
          textX = rect.x + width;
          break;
      }
      if (
        rect.x < LABEL_VIEWPORT_INSET_PT ||
        rect.y < LABEL_VIEWPORT_INSET_PT ||
        rect.x + rect.w > viewport.width - LABEL_VIEWPORT_INSET_PT ||
        rect.y + rect.h > viewport.height - LABEL_VIEWPORT_INSET_PT
      )
        continue;
      if (obstacles.some((obstacle) => overlaps(rect, obstacle, LABEL_COLLISION_PAD_PT))) continue;
      obstacles.push(rect);
      placed.push({ id: candidate.id, text: candidate.text, x: textX, y: rect.y + lineHeight * 0.82, anchor, rect, position });
      break;
    }
  }
  return placed;
}
