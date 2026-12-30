import {
  DETAIL_MEDIUM_MAX_SCALE,
  DETAIL_OVERVIEW_MAX_SCALE,
  LABEL_POSITIONS,
  MAP_BASE_HEIGHT,
  MAP_BASE_WIDTH,
  MAP_MAX_SCALE,
  MAP_MIN_SCALE,
  MAP_STATIONS,
  STATION_HIT_RADIUS_PT,
  baseToScreen,
  centerCameraOnStation,
  clampCamera,
  detailLevelForScale,
  fitCameraToBounds,
  getRailPaths,
  interpolateCamera,
  layoutStationLabels,
  mercatorProject,
  nextStationSelection,
  normalizeSearchText,
  panCamera,
  pickStationAtPoint,
  pixelsPerBase,
  projectLngLat,
  sanitizeMapState,
  screenToBase,
  searchMapStations,
  stationDisplayName,
  stationScreenPoints,
  zoomCameraAt,
  type LabelCandidate,
  type MapViewport,
  type StationScreenPoint,
} from './rail-map';

const viewport: MapViewport = { width: 360, height: 520 };
const stationByName = (name: string) => {
  const station = MAP_STATIONS.find((candidate) => candidate.name === name);
  if (!station) throw new Error(`Missing test station: ${name}`);
  return station;
};

describe('rail map projection and data', () => {
  it('uses standard Web Mercator coordinates', () => {
    expect(mercatorProject(0, 0).x).toBeCloseTo(0.5, 10);
    expect(mercatorProject(0, 0).y).toBeCloseTo(0.5, 10);
    expect(mercatorProject(180, 0).x).toBeCloseTo(1, 10);
    expect(mercatorProject(0, 45).y).toBeCloseTo(0.359725, 5);
    expect(mercatorProject(0, 45).y + mercatorProject(0, -45).y).toBeCloseTo(1, 10);
    expect(mercatorProject(10, 50).y).toBeLessThan(mercatorProject(10, 40).y);
  });

  it('builds an aspect-correct base map from the real graph bounds', () => {
    expect(MAP_BASE_HEIGHT).toBe(1000);
    expect(MAP_BASE_WIDTH).toBeGreaterThan(500);
    expect(MAP_BASE_WIDTH).toBeLessThan(1000);
    expect(MAP_STATIONS).toHaveLength(367);
    for (const station of MAP_STATIONS) {
      expect(station.x).toBeGreaterThanOrEqual(0);
      expect(station.x).toBeLessThanOrEqual(MAP_BASE_WIDTH);
      expect(station.y).toBeGreaterThanOrEqual(0);
      expect(station.y).toBeLessThanOrEqual(MAP_BASE_HEIGHT);
      const projected = projectLngLat(station.lng, station.lat);
      expect(station.x).toBeCloseTo(projected.x, 8);
      expect(station.y).toBeCloseTo(projected.y, 8);
    }
  });

  it('serves real multi-point rails at three zoom detail levels', () => {
    const overview = getRailPaths('overview');
    const medium = getRailPaths('medium');
    const detailed = getRailPaths('detailed');
    for (const paths of [overview, medium, detailed]) {
      expect(paths.major.startsWith('M')).toBe(true);
      expect(paths.minor.startsWith('M')).toBe(true);
      expect(paths.major).toContain('L');
      expect(paths.minor).toContain('L');
    }
    expect(detailed.major.length).toBeGreaterThan(overview.major.length);
    expect(detailed.minor.length).toBeGreaterThan(overview.minor.length);
    expect(getRailPaths('detailed')).toBe(detailed);
    expect(detailLevelForScale(MAP_MIN_SCALE)).toBe('overview');
    expect(detailLevelForScale(DETAIL_OVERVIEW_MAX_SCALE - 0.01)).toBe('overview');
    expect(detailLevelForScale(DETAIL_OVERVIEW_MAX_SCALE)).toBe('medium');
    expect(detailLevelForScale(DETAIL_MEDIUM_MAX_SCALE - 0.01)).toBe('medium');
    expect(detailLevelForScale(DETAIL_MEDIUM_MAX_SCALE)).toBe('detailed');
    expect(detailLevelForScale(MAP_MAX_SCALE)).toBe('detailed');
  });

  it('names stations in Serbian Latin, Serbian Cyrillic and Latin for other languages', () => {
    const beograd = stationByName('Beograd centar');
    expect(stationDisplayName(beograd, 'sr-Latn')).toBe('Beograd centar');
    expect(stationDisplayName(beograd, 'sr-Cyrl')).toBe('Београд центар');
    expect(stationDisplayName(beograd, 'en')).toBe('Beograd centar');
    expect(stationDisplayName(beograd, 'ru')).toBe('Beograd centar');
  });
});

describe('rail map camera', () => {
  it('clamps zoom and keeps the whole map centred at the overview scale', () => {
    expect(clampCamera({ scale: 0.1, centerX: 10, centerY: 10 }, viewport)).toEqual({ scale: MAP_MIN_SCALE, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 });
    expect(clampCamera({ scale: 99, centerX: 10, centerY: 10 }, viewport).scale).toBe(MAP_MAX_SCALE);
    const overview = clampCamera({ scale: 1, centerX: 50, centerY: 50 }, viewport);
    expect(overview.centerX).toBeCloseTo(MAP_BASE_WIDTH / 2, 6);
    expect(overview.centerY).toBeCloseTo(MAP_BASE_HEIGHT / 2, 6);
    expect(panCamera(overview, 120, 80, viewport)).toEqual(overview);
  });

  it('pans and clamps the camera inside the map bounds when zoomed in', () => {
    const start = clampCamera({ scale: 4, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 }, viewport);
    const moved = panCamera(start, 100, 0, viewport);
    expect(moved.centerX).toBeLessThan(start.centerX);
    expect(moved.centerY).toBeCloseTo(start.centerY, 6);
    const clamped = panCamera(start, 1_000_000, 1_000_000, viewport);
    const halfWidth = viewport.width / (2 * pixelsPerBase(start, viewport));
    expect(clamped.centerX).toBeGreaterThan(0);
    expect(clamped.centerX).toBeLessThan(MAP_BASE_WIDTH / 2);
    expect(clamped.centerX).toBeCloseTo(halfWidth, 4);
    expect(panCamera(start, -100, 0, viewport).centerX).toBeGreaterThan(start.centerX);
  });

  it('keeps the focal point fixed while zooming and clamps at the limits', () => {
    const camera = clampCamera({ scale: 2, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 }, viewport);
    const focal = { x: 280, y: 120 };
    const before = screenToBase(focal, camera, viewport);
    const zoomed = zoomCameraAt(camera, 2, focal, viewport);
    expect(zoomed.scale).toBe(4);
    const after = screenToBase(focal, zoomed, viewport);
    expect(after.x).toBeCloseTo(before.x, 5);
    expect(after.y).toBeCloseTo(before.y, 5);
    expect(zoomCameraAt(zoomed, 100, focal, viewport).scale).toBe(MAP_MAX_SCALE);
    expect(zoomCameraAt(clampCamera({ ...camera, scale: MAP_MIN_SCALE }, viewport), 0.5, focal, viewport).scale).toBe(MAP_MIN_SCALE);
    expect(zoomCameraAt(camera, 0, focal, viewport).scale).toBe(camera.scale);
  });

  it('fits a route bounding box inside the viewport with padding and stays within zoom limits', () => {
    const bounds = { minX: 250, minY: 400, maxX: 350, maxY: 460 };
    const camera = fitCameraToBounds(bounds, viewport, 36);
    expect(camera.centerX).toBeCloseTo(300, 6);
    expect(camera.centerY).toBeCloseTo(430, 6);
    expect(camera.scale).toBeLessThanOrEqual(MAP_MAX_SCALE);
    expect(camera.scale).toBeGreaterThanOrEqual(MAP_MIN_SCALE);
    const topLeft = baseToScreen({ x: bounds.minX, y: bounds.minY }, camera, viewport);
    const bottomRight = baseToScreen({ x: bounds.maxX, y: bounds.maxY }, camera, viewport);
    expect(topLeft.x).toBeGreaterThanOrEqual(36 - 1e-6);
    expect(topLeft.y).toBeGreaterThanOrEqual(36 - 1e-6);
    expect(bottomRight.x).toBeLessThanOrEqual(viewport.width - 36 + 1e-6);
    expect(bottomRight.y).toBeLessThanOrEqual(viewport.height - 36 + 1e-6);

    const tiny = fitCameraToBounds({ minX: 300, minY: 500, maxX: 301, maxY: 501 }, viewport, 36);
    expect(tiny.scale).toBe(MAP_MAX_SCALE);
    const wholeNetwork = fitCameraToBounds({ minX: 0, minY: 0, maxX: MAP_BASE_WIDTH, maxY: MAP_BASE_HEIGHT }, viewport, 36);
    expect(wholeNetwork.scale).toBeLessThan(1);
    expect(wholeNetwork.scale).toBeGreaterThanOrEqual(MAP_MIN_SCALE);
    expect(wholeNetwork.centerX).toBeCloseTo(MAP_BASE_WIDTH / 2, 6);
    expect(fitCameraToBounds(bounds, { width: 0, height: 0 }, 36).scale).toBe(1);
    expect(fitCameraToBounds(bounds, viewport, 10_000).scale).toBeGreaterThanOrEqual(MAP_MIN_SCALE);

    const wide = { width: 900, height: 700 };
    const cardBounds = { minX: 250, minY: 400, maxX: 350, maxY: 460 };
    const withCard = fitCameraToBounds(cardBounds, wide, 24, 160);
    const cardTopLeft = baseToScreen({ x: cardBounds.minX, y: cardBounds.minY }, withCard, wide);
    const cardBottomRight = baseToScreen({ x: cardBounds.maxX, y: cardBounds.maxY }, withCard, wide);
    expect(cardTopLeft.y).toBeGreaterThanOrEqual(24 - 1e-6);
    expect(cardBottomRight.y).toBeLessThanOrEqual(wide.height - 24 - 160 + 1e-6);
    expect(cardTopLeft.x).toBeGreaterThanOrEqual(24 - 1e-6);
    expect(cardBottomRight.x).toBeLessThanOrEqual(wide.width - 24 + 1e-6);
    expect(withCard.centerY).toBeGreaterThan((cardBounds.minY + cardBounds.maxY) / 2);
  });

  it('interpolates camera centre linearly and zoom geometrically while respecting limits', () => {
    const from = clampCamera({ scale: 1, centerX: 300, centerY: 500 }, viewport);
    const to = { scale: 4, centerX: 400, centerY: 600 };
    expect(interpolateCamera(from, to, 0, viewport)).toEqual(from);
    expect(interpolateCamera(from, to, 1, viewport)).toEqual(clampCamera(to, viewport));
    const middle = interpolateCamera(from, to, 0.5, viewport);
    expect(middle.scale).toBeCloseTo(2, 6);
    expect(middle.centerX).toBeCloseTo((from.centerX + to.centerX) / 2, 6);
    expect(middle.centerY).toBeCloseTo((from.centerY + to.centerY) / 2, 6);
    expect(interpolateCamera(from, to, -1, viewport)).toEqual(from);
    expect(interpolateCamera(from, to, 2, viewport)).toEqual(clampCamera(to, viewport));
    expect(interpolateCamera(from, to, Number.NaN, viewport)).toEqual(clampCamera(to, viewport));
    const quarter = interpolateCamera(from, to, 0.25, viewport);
    expect(quarter.scale).toBeCloseTo(2 ** 0.5, 6);
    expect(quarter.scale).toBeGreaterThan(from.scale);
    expect(quarter.scale).toBeLessThan(to.scale);
  });

  it('round-trips base and screen coordinates and can centre on a station', () => {
    const camera = clampCamera({ scale: 4, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 }, viewport);
    const screen = baseToScreen({ x: 300, y: 420 }, camera, viewport);
    const base = screenToBase(screen, camera, viewport);
    expect(base.x).toBeCloseTo(300, 6);
    expect(base.y).toBeCloseTo(420, 6);

    const centre = { x: MAP_BASE_WIDTH / 2, y: MAP_BASE_HEIGHT / 2 };
    const central = [...MAP_STATIONS].sort((a, b) => Math.hypot(a.x - centre.x, a.y - centre.y) - Math.hypot(b.x - centre.x, b.y - centre.y))[0];
    const focused = centerCameraOnStation(camera, central, viewport);
    const point = baseToScreen(central, focused, viewport);
    expect(point.x).toBeCloseTo(viewport.width / 2, 4);
    expect(point.y).toBeCloseTo(viewport.height / 2, 4);
  });
});

describe('rail map station selection', () => {
  it('cycles through Od, Do, restart and clears a selected station', () => {
    const a = stationByName('Beograd centar').id;
    const b = stationByName('Novi Beograd').id;
    const c = stationByName('Zemun').id;
    let state = { fromId: null as string | null, toId: null as string | null };
    state = nextStationSelection(state, a);
    expect(state).toEqual({ fromId: a, toId: null });
    state = nextStationSelection(state, b);
    expect(state).toEqual({ fromId: a, toId: b });
    state = nextStationSelection(state, c);
    expect(state).toEqual({ fromId: c, toId: null });
    state = nextStationSelection(state, c);
    expect(state).toEqual({ fromId: null, toId: null });

    const complete = { fromId: a, toId: b };
    expect(nextStationSelection(complete, a)).toEqual({ fromId: null, toId: null });
    expect(nextStationSelection(complete, b)).toEqual({ fromId: null, toId: null });
    expect(nextStationSelection({ fromId: null, toId: null }, b)).toEqual({ fromId: b, toId: null });
  });

  it('selects the nearest station inside a touch target of at least 24 pt', () => {
    expect(STATION_HIT_RADIUS_PT).toBeGreaterThanOrEqual(12);
    const a = stationByName('Beograd centar');
    const b = stationByName('Novi Beograd');
    const points: StationScreenPoint[] = [
      { station: a, x: 100, y: 100 },
      { station: b, x: 108, y: 100 },
    ];
    expect(pickStationAtPoint({ x: 106, y: 100 }, points)?.id).toBe(b.id);
    expect(pickStationAtPoint({ x: 100, y: 115.5 }, points)?.id).toBe(a.id);
    expect(pickStationAtPoint({ x: 100, y: 100 + STATION_HIT_RADIUS_PT + 0.5 }, points)).toBeNull();
    expect(pickStationAtPoint({ x: 100, y: 100 }, points, 0)).toBeNull();
    expect(pickStationAtPoint({ x: 100, y: 100 }, points, 3)?.id).toBe(a.id);
  });

  it('hits the station drawn under a tap after projection and zooming', () => {
    const camera = clampCamera({ scale: 3.5, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 }, viewport);
    const points = stationScreenPoints(camera, viewport);
    expect(points).toHaveLength(MAP_STATIONS.length);
    for (const station of [stationByName('Beograd centar'), stationByName('Niš'), stationByName('Subotica')]) {
      const point = points.find((candidate) => candidate.station.id === station.id);
      if (!point) throw new Error('Station is missing from screen points');
      expect(pickStationAtPoint({ x: point.x, y: point.y }, points)?.id).toBe(station.id);
    }
  });

  it('sanitizes persisted camera and selection state', () => {
    const defaults = { fromId: null, toId: null, scale: 1, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 };
    expect(sanitizeMapState(undefined)).toEqual(defaults);
    expect(sanitizeMapState({ fromId: null, toId: null, scale: 1, centerX: 0, centerY: 0 })).toEqual(defaults);
    const a = MAP_STATIONS[0].id;
    const b = MAP_STATIONS[1].id;
    expect(sanitizeMapState({ fromId: a, toId: b, scale: 20, centerX: 100, centerY: 900 })).toEqual({ fromId: a, toId: b, scale: MAP_MAX_SCALE, centerX: 100, centerY: 900 });
    expect(sanitizeMapState({ fromId: a, toId: a, scale: 'bad', centerX: -5, centerY: 200 })).toEqual({ fromId: a, toId: null, scale: 1, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 });
    expect(sanitizeMapState({ fromId: null, toId: b, scale: 2 })).toEqual({ fromId: null, toId: null, scale: 2, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 });
    expect(sanitizeMapState({ fromId: 'osm-missing', toId: b })).toEqual(defaults);
  });
});

describe('rail map labels', () => {
  it('defines exactly eight placement positions around a station', () => {
    expect(LABEL_POSITIONS).toEqual(['right', 'top-right', 'top', 'bottom-right', 'bottom', 'left', 'top-left', 'bottom-left']);
    expect(new Set(LABEL_POSITIONS).size).toBe(8);
  });

  it('places the highest-priority labels in free positions and skips labels that cannot fit', () => {
    const candidates: LabelCandidate[] = [
      { id: 'first', text: 'Beograd centar', x: 180, y: 260, priority: 1, label: true },
      { id: 'second', text: 'Novi Beograd', x: 180, y: 260, priority: 2, label: true },
      { id: 'third', text: 'Zemun', x: 180, y: 260, priority: 3, label: true },
      { id: 'fourth', text: 'Šabac', x: 180, y: 260, priority: 4, label: true },
      { id: 'fifth', text: 'Ruma', x: 180, y: 260, priority: 5, label: true },
    ];
    const placed = layoutStationLabels(candidates, viewport);
    expect(placed.length).toBeGreaterThanOrEqual(2);
    expect(placed.length).toBeLessThan(candidates.length);
    expect(placed[0]?.id).toBe('first');
    expect(placed[0]?.position).toBe('right');
    expect(placed[0]?.rect.x).toBeGreaterThan(180);
    expect(placed[0]?.anchor).toBe('start');
    expect(placed[1]?.id).toBe('second');
    expect(placed.every((label, index) => index === 0 || label.position !== placed[0]?.position)).toBe(true);
  });

  it('keeps labels inside the viewport, away from station markers and clear of each other', () => {
    const candidates: LabelCandidate[] = [
      { id: 'a', text: 'Beograd centar', x: 100, y: 120, priority: 1, label: true },
      { id: 'b', text: 'Novi Beograd', x: 190, y: 140, priority: 2, label: true },
      { id: 'c', text: 'Zemun', x: 260, y: 210, priority: 3, label: true },
      { id: 'd', text: 'Šabac', x: 40, y: 300, priority: 4, label: true },
      { id: 'hidden', text: 'Hidden', x: 150, y: 350, priority: 0, label: false },
    ];
    const placed = layoutStationLabels(candidates, viewport);
    expect(placed.length).toBeGreaterThanOrEqual(3);
    for (const label of placed) {
      expect(label.rect.x).toBeGreaterThanOrEqual(2);
      expect(label.rect.y).toBeGreaterThanOrEqual(2);
      expect(label.rect.x + label.rect.w).toBeLessThanOrEqual(viewport.width - 2);
      expect(label.rect.y + label.rect.h).toBeLessThanOrEqual(viewport.height - 2);
      expect(label.id).not.toBe('hidden');
      const station = candidates.find((candidate) => candidate.id === label.id);
      if (!station) throw new Error('Placed label has no candidate');
      const coversStation = station.x > label.rect.x && station.x < label.rect.x + label.rect.w && station.y > label.rect.y && station.y < label.rect.y + label.rect.h;
      expect(coversStation).toBe(false);
    }
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i]?.rect;
        const b = placed[j]?.rect;
        if (!a || !b) continue;
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap).toBe(false);
      }
    }
  });

  it('recalculates side placement when a gesture moves a station to the edge', () => {
    const before = layoutStationLabels([{ id: 'hub', text: 'Novi Beograd centar', x: 100, y: 260, priority: 1, label: true }], viewport);
    const after = layoutStationLabels([{ id: 'hub', text: 'Novi Beograd centar', x: 330, y: 260, priority: 1, label: true }], viewport);
    expect(before[0]?.position).toBe('right');
    expect(after[0]?.position).toBe('left');
    expect(after[0]?.rect.x).toBeGreaterThanOrEqual(2);
    expect((after[0]?.rect.x ?? 0) + (after[0]?.rect.w ?? 0)).toBeLessThanOrEqual(viewport.width - 2);
    expect(layoutStationLabels([{ id: 'x', text: 'X', x: 100, y: 100, priority: 1, label: true }], { width: 0, height: 0 })).toEqual([]);
  });
});

describe('rail map search', () => {
  it('normalizes diacritics and Serbian Cyrillic to the same search key', () => {
    expect(normalizeSearchText('Šabac')).toBe('sabac');
    expect(normalizeSearchText('Шабац')).toBe('sabac');
    expect(normalizeSearchText('Užice')).toBe('uzice');
    expect(normalizeSearchText('Ужице')).toBe('uzice');
    expect(normalizeSearchText('  Novi   Sad ')).toBe('novi sad');
    expect(normalizeSearchText('Đunis')).toBe('djunis');
  });

  it('searches both scripts and returns every station for a blank query', () => {
    const all = searchMapStations('', 'sr-Latn');
    expect(all).toHaveLength(MAP_STATIONS.length);
    const latin = searchMapStations('beograd', 'sr-Latn').map((station) => station.name);
    const cyrillic = searchMapStations('београд', 'sr-Latn').map((station) => station.name);
    expect(latin).toContain('Beograd centar');
    expect(latin).toContain('Novi Beograd');
    expect(cyrillic).toEqual(latin);
    expect(searchMapStations('ужице', 'sr-Cyrl').some((station) => station.name === 'Užice')).toBe(true);
    expect(searchMapStations('zemunsko', 'sr-Latn').some((station) => station.name === 'Zemunsko polje')).toBe(true);
    expect(searchMapStations('nepostoji', 'sr-Latn')).toEqual([]);
  });

  it('sorts the visible station list by the selected language', () => {
    const latin = searchMapStations('', 'sr-Latn').map((station) => stationDisplayName(station, 'sr-Latn'));
    const cyrillic = searchMapStations('', 'sr-Cyrl').map((station) => stationDisplayName(station, 'sr-Cyrl'));
    expect(latin).toHaveLength(MAP_STATIONS.length);
    expect(cyrillic).toHaveLength(MAP_STATIONS.length);
    expect(latin).not.toEqual(cyrillic);
  });
});
