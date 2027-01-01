import legacyTimetable from './bgvoz-2025-2026-timetable.json';
import publishedTimetable from './bgvoz-2026-2027-timetable.json';

export type Station = { id: string; name: string; lat: number; lng: number; closedUntil?: string };
export type TrainType = 'Soko' | 'Regio' | 'InterCity' | 'BG:VOZ';
export type Status = 'scheduled' | 'onTime' | 'delayed' | 'cancelled';
export type Stop = { station: Station; time: number; departureTime?: number };
export type PublishedStop = { stationId: string; time: number; departureTime?: number };
export type PublishedRun = {
  number: number;
  officialTrainId?: string;
  group: string;
  stops: PublishedStop[];
  /** JavaScript weekday indexes: Sunday 0 through Saturday 6. */
  weekdays?: number[];
  /** Date-specific non-operation exceptions for this train only. */
  noServiceDates?: string[];
  /** Specifically observed service dates that supplement the general weekday pattern. */
  additionalServiceDates?: string[];
  officialNote?: string;
};
export type PublishedTimetable = { version?: string; validFrom: string; validTo: string; updatedAt?: string; sourceUrl?: string; noServiceDates: string[]; runs: PublishedRun[] };
export type OfficialTripRef = {
  trainId: number;
  fromStationCode: number;
  toStationCode: number;
  serviceDate: string;
};
export type Trip = {
  id: string;
  number: number;
  type: TrainType;
  from: Station;
  to: Station;
  depart: number;
  arrive: number;
  duration: number;
  /** Official bundle group, e.g. "batajnica-ovca" or "ovca-resnik". */
  group?: string;
  status: Status;
  delay: number;
  platform?: number;
  dayOffset: number;
  stops: Stop[];
  publishedSchedule?: boolean;
  /** False for station-board rows where only the selected-station time is published. */
  arrivalKnown?: boolean;
  officialNote?: string;
  officialRef?: OfficialTripRef;
};

/** Train types backed by the active published timetable bundle. */
export const ACTIVE_BUNDLE_TRAIN_TYPES: readonly TrainType[] = ['BG:VOZ'];

export type TripFilters = { types: TrainType[]; statuses: Status[]; sort: 'time' | 'duration' };
export function filterTrips(trips: Trip[], filters: TripFilters): Trip[] {
  return trips
    .filter((trip) => (!filters.types.length || filters.types.includes(trip.type)) && (!filters.statuses.length || filters.statuses.includes(trip.status)))
    .sort((a, b) => (filters.sort === 'duration' ? a.duration - b.duration : a.depart - b.depart));
}

export const STATIONS: Station[] = [
  { id: 'beograd', name: 'Beograd Centar', lat: 44.8044, lng: 20.4527 },
  { id: 'novisad', name: 'Novi Sad', lat: 45.2646, lng: 19.8346 },
  { id: 'subotica', name: 'Subotica', lat: 46.099, lng: 19.6686 },
  { id: 'nis', name: 'Niš', lat: 43.3263, lng: 21.906 },
  { id: 'kraljevo', name: 'Kraljevo', lat: 43.725, lng: 20.689 },
  { id: 'krusevac', name: 'Kruševac', lat: 43.581, lng: 21.334 },
  { id: 'valjevo', name: 'Valjevo', lat: 44.274, lng: 19.886 },
  { id: 'sid', name: 'Šid', lat: 45.127, lng: 19.226 },
  { id: 'pozega', name: 'Požega', lat: 43.847, lng: 20.038 },
  { id: 'uzice', name: 'Užice', lat: 43.857, lng: 19.845 },
  { id: 'bar', name: 'Bar', lat: 42.093, lng: 19.1 },
  { id: 'vranje', name: 'Vranje', lat: 42.551, lng: 21.9 },
  { id: 'leskovac', name: 'Leskovac', lat: 42.998, lng: 21.946 },
  { id: 'lapovo', name: 'Lapovo', lat: 44.186, lng: 21.09 },
  { id: 'starapazova', name: 'Stara Pazova', lat: 44.985, lng: 20.159 },
  { id: 'indjija', name: 'Inđija', lat: 45.048, lng: 20.083 },
  { id: 'ruma', name: 'Ruma', lat: 45.008, lng: 19.822 },
  { id: 'zrenjanin', name: 'Zrenjanin', lat: 45.383, lng: 20.381 },
  { id: 'sombor', name: 'Sombor', lat: 45.774, lng: 19.115 },
  { id: 'pancevo', name: 'Pančevo', lat: 44.873, lng: 20.65 },
  { id: 'kragujevac', name: 'Kragujevac', lat: 44.012, lng: 20.911 },
  { id: 'jagodina', name: 'Jagodina', lat: 43.978, lng: 21.258 },
  { id: 'pozarevac', name: 'Požarevac', lat: 44.622, lng: 21.187 },
  { id: 'smederevo', name: 'Smederevo', lat: 44.664, lng: 20.928 },
  { id: 'zajecar', name: 'Zaječar', lat: 43.903, lng: 22.285 },
  { id: 'pirot', name: 'Pirot', lat: 43.155, lng: 22.586 },
  { id: 'batajnica', name: 'Batajnica', lat: 44.9047, lng: 20.2796 },
  { id: 'kamendin', name: 'Kamendin', lat: 44.86722, lng: 20.32056 },
  { id: 'zemunpolje', name: 'Zemunsko polje', lat: 44.8628, lng: 20.3342 },
  { id: 'altina', name: 'Altina', lat: 44.8502, lng: 20.34555 },
  { id: 'zemun', name: 'Zemun', lat: 44.8511, lng: 20.4092 },
  { id: 'tosinbunar', name: 'Tošin bunar', lat: 44.8178, lng: 20.3984 },
  { id: 'novibeograd', name: 'Novi Beograd', lat: 44.8081, lng: 20.4229, closedUntil: '2026-12-31' },
  { id: 'karadjordjevpark', name: 'Karađorđev park', lat: 44.7954, lng: 20.4661 },
  { id: 'vukovspomenik', name: 'Vukov spomenik', lat: 44.8022, lng: 20.4774 },
  { id: 'pancevackimost', name: 'Pančevački most', lat: 44.8184, lng: 20.4896 },
  { id: 'krnjacamost', name: 'Krnjača most', lat: 44.8351, lng: 20.5164 },
  { id: 'krnjaca', name: 'Krnjača', lat: 44.8511, lng: 20.5262 },
  { id: 'sebes', name: 'Sebeš', lat: 44.8751, lng: 20.5418 },
  { id: 'ovca', name: 'Ovča', lat: 44.9019, lng: 20.5541 },
  { id: 'rakovica', name: 'Rakovica', lat: 44.7473, lng: 20.4439 },
  { id: 'knezevac', name: 'Kneževac', lat: 44.7312, lng: 20.4315 },
  { id: 'kijevo', name: 'Kijevo', lat: 44.7232, lng: 20.437 },
  { id: 'resnik', name: 'Resnik', lat: 44.7044, lng: 20.4484 },
  { id: 'rzanje', name: 'Ržanje', lat: 44.6918, lng: 20.4614 },
  { id: 'ripanjkolonija', name: 'Ripanj kolonija', lat: 44.6598, lng: 20.5184 },
  { id: 'ripanj', name: 'Ripanj', lat: 44.6334, lng: 20.5312 },
  { id: 'klenje', name: 'Klenje', lat: 44.6156, lng: 20.5481 },
  { id: 'ripanjtunel', name: 'Ripanj tunel', lat: 44.6002, lng: 20.5621 },
  { id: 'remuna', name: 'Remuna', lat: 44.5864, lng: 20.5731 },
  { id: 'ralja', name: 'Ralja', lat: 44.5737, lng: 20.5948 },
  { id: 'sopotkosmajski', name: 'Sopot Kosmajski', lat: 44.5194, lng: 20.5785 },
  { id: 'vlaskopolje', name: 'Vlaško Polje', lat: 44.4682, lng: 20.6506 },
  { id: 'mladenovac', name: 'Mladenovac', lat: 44.4386, lng: 20.6952 },
  { id: 'belareka', name: 'Bela Reka', lat: 44.6722, lng: 20.491 },
  { id: 'pinosava', name: 'Pinosava', lat: 44.6712, lng: 20.4117 },
  { id: 'nenadovac', name: 'Nenadovac', lat: 44.6438, lng: 20.3484 },
  { id: 'barajevo', name: 'Barajevo', lat: 44.6324, lng: 20.3421 },
  { id: 'barajevocentar', name: 'Barajevo Centar', lat: 44.5761, lng: 20.4125 },
  { id: 'velikiborak', name: 'Veliki Borak', lat: 44.5181, lng: 20.3745 },
  { id: 'leskovackolubarski', name: 'Leskovac Kolubarski', lat: 44.4854, lng: 20.2924 },
  { id: 'stepojevac', name: 'Stepojevac', lat: 44.4767, lng: 20.2521 },
  { id: 'vreoci', name: 'Vreoci', lat: 44.4476, lng: 20.2634 },
  { id: 'lazarevac', name: 'Lazarevac', lat: 44.3838, lng: 20.2542 },
];

// The official 2026/2027 notice confirms these corridors, not every intermediate stop.
// Intermediate map vertices are legacy network context only; they are not a verified new stop sequence.
export const BG_VOZ_ROUTES: string[][] = [
  ['batajnica', 'kamendin', 'zemunpolje', 'altina', 'zemun', 'tosinbunar', 'beograd', 'karadjordjevpark', 'vukovspomenik', 'pancevackimost', 'krnjacamost', 'krnjaca', 'sebes', 'ovca'],
  ['ovca', 'sebes', 'krnjaca', 'krnjacamost', 'pancevackimost', 'vukovspomenik', 'karadjordjevpark', 'beograd', 'rakovica', 'knezevac', 'kijevo', 'resnik'],
  [
    'lazarevac',
    'vreoci',
    'stepojevac',
    'leskovackolubarski',
    'velikiborak',
    'barajevocentar',
    'barajevo',
    'belareka',
    'resnik',
    'kijevo',
    'knezevac',
    'rakovica',
    'beograd',
    'karadjordjevpark',
    'vukovspomenik',
    'pancevackimost',
    'krnjacamost',
    'krnjaca',
    'sebes',
    'ovca',
  ],
  ['lazarevac', 'vreoci', 'stepojevac', 'leskovackolubarski', 'velikiborak', 'barajevocentar', 'barajevo', 'belareka', 'resnik', 'kijevo', 'knezevac', 'rakovica', 'beograd', 'tosinbunar', 'zemun'],
];

export const bgVozPathBetween = (fromId: string, toId: string): string[] | undefined => {
  for (const route of BG_VOZ_ROUTES) {
    const fromIndex = route.indexOf(fromId);
    const toIndex = route.indexOf(toId);
    if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
      const segment = route.slice(Math.min(fromIndex, toIndex), Math.max(fromIndex, toIndex) + 1);
      return fromIndex < toIndex ? segment : segment.reverse();
    }
  }
  return undefined;
};

export const bgVozNetworkPath = (fromId: string, toId: string): string[] | undefined => {
  if (fromId === toId) return [fromId];
  const visited = new Set([fromId]);
  const queue: string[][] = [[fromId]];
  while (queue.length > 0) {
    const path = queue.shift();
    const current = path?.at(-1);
    if (!path || !current) continue;
    const neighbors = BG_VOZ_ROUTES.flatMap((route) => {
      const index = route.indexOf(current);
      return index < 0 ? [] : [route[index - 1], route[index + 1]].filter((id): id is string => Boolean(id));
    });
    for (const next of neighbors) {
      if (visited.has(next)) continue;
      const nextPath = [...path, next];
      if (next === toId) return nextPath;
      visited.add(next);
      queue.push(nextPath);
    }
  }
  return undefined;
};

const BUNDLED_TIMETABLE = publishedTimetable as PublishedTimetable;
const LEGACY_TIMETABLE = legacyTimetable as PublishedTimetable;
const BUNDLED_TIMETABLE_VERSION = BUNDLED_TIMETABLE.version ?? '2026/2027 BG:VOZ · official PDF timetable';
const LEGACY_TIMETABLE_VERSION = '2025/2026 BG:VOZ · previous official timetable';
const OFFICIAL_TIMETABLE_HOSTS = new Set(['srbijavoz.rs', 'www.srbijavoz.rs', 'srbvoz.rs', 'www.srbvoz.rs', 'w3.srbvoz.rs']);

export type PublishedTimetableInfo = {
  version: string;
  validFrom: string;
  validTo: string;
  /** Source document update date (YYYY-MM-DD), when the bundle records it. */
  updatedAt: string | null;
  provisional: boolean;
  /** True only for the archived 2025/2026 bundle valid through 12.12.2026. */
  previous: boolean;
};

export function isTrustedOfficialTimetableSource(sourceUrl: string | undefined): boolean {
  if (!sourceUrl) return false;
  try {
    const parsed = new URL(sourceUrl);
    return parsed.protocol === 'https:' && OFFICIAL_TIMETABLE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function matchesBundledTimetable(next: PublishedTimetable): boolean {
  return (
    next.validFrom === BUNDLED_TIMETABLE.validFrom &&
    next.validTo === BUNDLED_TIMETABLE.validTo &&
    JSON.stringify(next.noServiceDates) === JSON.stringify(BUNDLED_TIMETABLE.noServiceDates) &&
    JSON.stringify(next.runs) === JSON.stringify(BUNDLED_TIMETABLE.runs)
  );
}

let activePublishedTimetable: PublishedTimetable = BUNDLED_TIMETABLE;
export let BG_VOZ_TIMETABLE_VALID_TO = activePublishedTimetable.validTo;
export let BG_VOZ_TIMETABLE_VALID_FROM = activePublishedTimetable.validFrom;
export let BG_VOZ_PUBLISHED_RUNS: PublishedRun[] = activePublishedTimetable.runs;
/** Version of the active 2026/2027 bundle or an accepted official update. */
export let TIMETABLE_VERSION = BUNDLED_TIMETABLE_VERSION;
let PUBLISHED_STATION_IDS = new Set(BG_VOZ_PUBLISHED_RUNS.flatMap((run) => run.stops.map((stop) => stop.stationId)));
const LEGACY_PUBLISHED_STATION_IDS = new Set(LEGACY_TIMETABLE.runs.flatMap((run) => run.stops.map((stop) => stop.stationId)));

function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Offline storage holds one replacement for the active bundle, not a collection of
 * timetable eras. Require the same start and a non-shortening end so loading an update
 * cannot erase supported dates or shadow the separately bundled 2025/2026 archive.
 */
export function isCompatiblePublishedTimetableReplacement(validFrom: string, validTo: string): boolean {
  return isDateKey(validFrom) && isDateKey(validTo) && validFrom === activePublishedTimetable.validFrom && validTo >= activePublishedTimetable.validTo;
}

function timetableForDate(serviceDate: string): PublishedTimetable | undefined {
  if (!isDateKey(serviceDate)) return undefined;
  if (serviceDate >= activePublishedTimetable.validFrom && serviceDate <= activePublishedTimetable.validTo) return activePublishedTimetable;
  if (serviceDate >= LEGACY_TIMETABLE.validFrom && serviceDate <= LEGACY_TIMETABLE.validTo) return LEGACY_TIMETABLE;
  return undefined;
}

function timetableInfo(timetable: PublishedTimetable): PublishedTimetableInfo {
  const legacy = timetable === LEGACY_TIMETABLE;
  const version = legacy ? LEGACY_TIMETABLE_VERSION : (timetable.version ?? TIMETABLE_VERSION);
  return {
    version,
    validFrom: timetable.validFrom,
    validTo: timetable.validTo,
    updatedAt: !legacy && typeof timetable.updatedAt === 'string' && isDateKey(timetable.updatedAt) ? timetable.updatedAt : null,
    provisional: !legacy && /provisional/i.test(version),
    previous: legacy,
  };
}

/** Resolve the official bundle whose validity covers one local service date. */
export function getPublishedTimetableInfo(serviceDate: string): PublishedTimetableInfo | null {
  const timetable = timetableForDate(serviceDate);
  return timetable ? timetableInfo(timetable) : null;
}

/** Latest bundled/downloaded schedule metadata, used to explain expired dates. */
export function getCurrentPublishedTimetableInfo(): PublishedTimetableInfo {
  return timetableInfo(activePublishedTimetable);
}

/** Runs from the exact schedule version covering a service date. */
export function getPublishedBgRuns(serviceDate = serviceDateKey(0)): PublishedRun[] {
  return timetableForDate(serviceDate)?.runs ?? [];
}

/** Validate and apply a schedule downloaded from the timetable server. */
export function setPublishedTimetable(next: PublishedTimetable): boolean {
  if (!isDateKey(next.validFrom) || !isDateKey(next.validTo) || next.validFrom > next.validTo || !Array.isArray(next.runs) || !Array.isArray(next.noServiceDates)) return false;
  if (next.updatedAt !== undefined && (typeof next.updatedAt !== 'string' || !isDateKey(next.updatedAt))) return false;
  if (next.noServiceDates.some((date) => !isDateKey(date) || date < next.validFrom || date > next.validTo)) return false;
  const isBundledSchedule = matchesBundledTimetable(next);
  const hasVersionedOfficialSource = typeof next.version === 'string' && next.version.trim().length > 0 && isTrustedOfficialTimetableSource(next.sourceUrl);
  if (!isBundledSchedule && !hasVersionedOfficialSource) return false;
  for (const run of next.runs) {
    if (!Number.isInteger(run.number) || run.number <= 0 || typeof run.group !== 'string' || !Array.isArray(run.stops) || run.stops.length < 2) return false;
    if (run.officialTrainId !== undefined && (typeof run.officialTrainId !== 'string' || !run.officialTrainId.trim())) return false;
    if (run.officialNote !== undefined && typeof run.officialNote !== 'string') return false;
    if (run.weekdays !== undefined && (!Array.isArray(run.weekdays) || run.weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6) || new Set(run.weekdays).size !== run.weekdays.length))
      return false;
    if (run.noServiceDates !== undefined && (!Array.isArray(run.noServiceDates) || run.noServiceDates.some((date) => !isDateKey(date) || date < next.validFrom || date > next.validTo))) return false;
    if (
      run.additionalServiceDates !== undefined &&
      (!Array.isArray(run.additionalServiceDates) || run.additionalServiceDates.some((date) => !isDateKey(date) || date < next.validFrom || date > next.validTo))
    )
      return false;
    let previousTime = -1;
    for (let index = 0; index < run.stops.length; index += 1) {
      const stop = run.stops[index];
      const nextStop = run.stops[index + 1];
      if (!stop || !STATIONS.some((station) => station.id === stop.stationId) || !Number.isFinite(stop.time) || stop.time < 0 || stop.time > 2880 || stop.time < previousTime) return false;
      if (stop.departureTime !== undefined && (!Number.isFinite(stop.departureTime) || stop.departureTime < stop.time || stop.departureTime > 2880 || (nextStop && stop.departureTime > nextStop.time)))
        return false;
      previousTime = stop.time;
    }
  }
  activePublishedTimetable = next;
  BG_VOZ_TIMETABLE_VALID_FROM = next.validFrom;
  BG_VOZ_TIMETABLE_VALID_TO = next.validTo;
  BG_VOZ_PUBLISHED_RUNS = next.runs;
  PUBLISHED_STATION_IDS = new Set(next.runs.flatMap((run) => run.stops.map((stop) => stop.stationId)));
  TIMETABLE_VERSION = isBundledSchedule ? BUNDLED_TIMETABLE_VERSION : next.version!;
  return true;
}
export function isPublishedBgPath(fromId: string, toId: string): boolean {
  if (fromId === toId) return false;
  return [activePublishedTimetable, LEGACY_TIMETABLE].some((timetable) =>
    timetable.runs.some((run) => {
      const fromIndex = run.stops.findIndex((stop) => stop.stationId === fromId);
      return fromIndex >= 0 && run.stops.slice(fromIndex + 1).some((stop) => stop.stationId === toId);
    }),
  );
}
export function isPublishedBgStation(stationId: string): boolean {
  return PUBLISHED_STATION_IDS.has(stationId) || LEGACY_PUBLISHED_STATION_IDS.has(stationId);
}
/** True when a station is part of the bundle that currently covers today's service date. */
export function isCurrentTimetableStation(stationId: string): boolean {
  return PUBLISHED_STATION_IDS.has(stationId);
}

/** Scheduled departure-hour buckets for one published run/date (one per hour, not per feed update). */
export function scheduledServiceHours(trainNumber: number, serviceDate?: string): number[] {
  const timetable = serviceDate ? timetableForDate(serviceDate) : activePublishedTimetable;
  const run = timetable?.runs.find((item) => item.number === trainNumber);
  if (!run || !timetable) return [];
  if (serviceDate) {
    if (timetable.noServiceDates.includes(serviceDate) || !isPublishedBgServiceDateValid(serviceDate)) return [];
    const date = new Date(`${serviceDate}T12:00:00Z`);
    if (Number.isNaN(date.getTime()) || !isPublishedBgRunDay(run, date)) return [];
  }
  return [
    ...new Set(
      run.stops
        .map((stop) => {
          const departure = stop.departureTime ?? stop.time;
          return Number.isFinite(departure) ? Math.floor(departure / 60) : undefined;
        })
        .filter((hour): hour is number => hour !== undefined),
    ),
  ].sort((a, b) => a - b);
}

export function isBgVozStation(stationId: string): boolean {
  return BG_VOZ_ROUTES.some((route) => route.includes(stationId));
}
/** Local YYYY-MM-DD service date for a user-selected day offset. */
export function serviceDateKey(dayOffset: number, now = new Date()): string {
  if (!Number.isInteger(dayOffset) || Number.isNaN(now.getTime())) return '';
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Check one local service date against either bundled schedule's inclusive validity range. */
export function isPublishedBgServiceDateValid(serviceDate: string): boolean {
  return timetableForDate(serviceDate) !== undefined;
}

/** The timetable's final day remains valid through the entire local calendar day. */
export function isPublishedBgTimetableValid(dayOffset: number, now = new Date()): boolean {
  return isPublishedBgServiceDateValid(serviceDateKey(dayOffset, now));
}

/** Suppress stale persisted query results once their selected service date is expired. */
export function filterExpiredTimetableTrips<T>(trips: T[], dayOffset: number, now = new Date()): T[] {
  return isPublishedBgTimetableValid(dayOffset, now) ? trips : [];
}

export const stationById = (id: string): Station => STATIONS.find((s) => s.id === id) ?? STATIONS[0];
export const stationClosedNow = (station: Station, date = new Date()): boolean => Boolean(station.closedUntil && date <= new Date(`${station.closedUntil}T23:59:59`));
export function stationName(station: Station, locale: string): string {
  if (!locale.startsWith('sr-Cyrl')) return station.name;
  return station.name
    .replace(/Dž/g, 'Џ')
    .replace(/dž/g, 'џ')
    .replace(/Lj/g, 'Љ')
    .replace(/lj/g, 'љ')
    .replace(/Nj/g, 'Њ')
    .replace(/nj/g, 'њ')
    .replace(
      /[A-Za-zŠšČčĆćŽžĐđ]/g,
      (letter) =>
        ({
          A: 'А',
          a: 'а',
          B: 'Б',
          b: 'б',
          C: 'Ц',
          c: 'ц',
          Č: 'Ч',
          č: 'ч',
          Ć: 'Ћ',
          ć: 'ћ',
          D: 'Д',
          d: 'д',
          Đ: 'Ђ',
          đ: 'ђ',
          E: 'Е',
          e: 'е',
          F: 'Ф',
          f: 'ф',
          G: 'Г',
          g: 'г',
          H: 'Х',
          h: 'х',
          I: 'И',
          i: 'и',
          J: 'Ј',
          j: 'ј',
          K: 'К',
          k: 'к',
          L: 'Л',
          l: 'л',
          M: 'М',
          m: 'м',
          N: 'Н',
          n: 'н',
          O: 'О',
          o: 'о',
          P: 'П',
          p: 'п',
          R: 'Р',
          r: 'р',
          S: 'С',
          s: 'с',
          Š: 'Ш',
          š: 'ш',
          T: 'Т',
          t: 'т',
          U: 'У',
          u: 'у',
          V: 'В',
          v: 'в',
          Z: 'З',
          z: 'з',
          Ž: 'Ж',
          ž: 'ж',
        })[letter] ?? letter,
    );
}
export function nearestStation(latitude: number, longitude: number): Station {
  const distance = (station: Station) => {
    const radians = (degrees: number) => (degrees * Math.PI) / 180;
    const dLat = radians(station.lat - latitude);
    const dLng = radians(station.lng - longitude);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(latitude)) * Math.cos(radians(station.lat)) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  };
  return STATIONS.reduce((closest, station) => (distance(station) < distance(closest) ? station : closest), STATIONS[0]);
}
export const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'dj')
    .toLowerCase();
export const fmt = (m: number) => {
  const x = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};
export const dur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

export function dayInfo(offset: number, locale = 'sr-Latn') {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const dayWords: Record<string, [string, string]> = { 'sr-Latn': ['Danas', 'Sutra'], 'sr-Cyrl': ['Данас', 'Сутра'], en: ['Today', 'Tomorrow'], ru: ['Сегодня', 'Завтра'] };
  const normalizedLocale = locale.startsWith('sr-Cyrl') ? 'sr-Cyrl' : locale.startsWith('en') ? 'en' : locale.startsWith('ru') ? 'ru' : 'sr-Latn';
  const [today, tomorrow] = dayWords[normalizedLocale];
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(d);
  const month = new Intl.DateTimeFormat(locale, { month: 'short' }).format(d);
  const label = offset === 0 ? today : offset === 1 ? tomorrow : weekday;
  return { dow: weekday, dom: d.getDate(), label: `${label}, ${d.getDate()} ${month}` };
}

const km = (a: Station, b: Station) => {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat),
    dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};

/** Return only journeys backed by the bundled published timetable; unknown routes stay empty. */
export function generate(fromId: string, toId: string, dayOffset: number, now = new Date()): Trip[] {
  if (!isPublishedBgPath(fromId, toId)) return [];
  return generatePublishedBgVoz(stationById(fromId), stationById(toId), dayOffset, now);
}

function isPublishedBgDateAllowed(timetable: PublishedTimetable, date: Date): boolean {
  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return !timetable.noServiceDates.includes(key);
}

export function isPublishedBgRunDay(run: PublishedRun, date: Date): boolean {
  if (Number.isNaN(date.getTime())) return false;
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  if (run.noServiceDates?.includes(dateKey)) return false;
  if (run.additionalServiceDates?.includes(dateKey)) return true;
  // Explicit per-run weekdays take precedence, including Sunday service. Legacy rows without
  // day metadata inherit the old timetable's weekday-only rule; new bundles must be explicit.
  if (run.weekdays) return run.weekdays.includes(date.getDay());
  return date.getDay() !== 0 && date.getDay() !== 6;
}

function generatePublishedBgVoz(from: Station, to: Station, dayOffset: number, now: Date): Trip[] {
  const serviceDate = serviceDateKey(dayOffset, now);
  const timetable = timetableForDate(serviceDate);
  if (!timetable || !isPublishedBgDateAllowed(timetable, new Date(`${serviceDate}T12:00:00`))) return [];
  const travelDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
  if (stationClosedNow(from, travelDate) || stationClosedNow(to, travelDate)) return [];
  return timetable.runs
    .flatMap((run) => {
      if (!isPublishedBgRunDay(run, travelDate)) return [];
      const fromIndex = run.stops.findIndex((stop) => stop.stationId === from.id);
      if (fromIndex < 0) return [];
      const toIndex = run.stops.findIndex((stop, index) => index > fromIndex && stop.stationId === to.id);
      if (toIndex < 0) return [];
      const selectedStops = run.stops.slice(fromIndex, toIndex + 1);
      if (selectedStops.some((stop) => stationClosedNow(stationById(stop.stationId), travelDate))) return [];
      const departure = selectedStops[0]?.departureTime ?? selectedStops[0]?.time;
      const arrival = selectedStops.at(-1)?.time;
      if (departure === undefined || arrival === undefined || arrival <= departure) return [];
      const stops = selectedStops.map((stop) => ({ station: stationById(stop.stationId), time: stop.time, ...(stop.departureTime !== undefined ? { departureTime: stop.departureTime } : {}) }));
      return [
        {
          id: `${from.id}~${to.id}~${dayOffset}~bg${run.number}`,
          number: run.number,
          type: 'BG:VOZ' as const,
          from,
          to,
          depart: departure,
          arrive: arrival,
          duration: arrival - departure,
          group: run.group,
          status: 'scheduled' as const,
          delay: 0,
          dayOffset,
          stops,
          publishedSchedule: true,
          ...(run.officialNote ? { officialNote: run.officialNote } : {}),
        },
      ];
    })
    .sort((a, b) => a.depart - b.depart || a.number - b.number);
}

export function tripFromId(id: string, now = new Date()): Trip | undefined {
  const [f, t, d, i] = id.split('~');
  if (!f || !t || !d || !i) return undefined;
  const indexMatch = /^(?:bg)?(\d+)$/.exec(i);
  if (!indexMatch?.[1]) return undefined;
  const trips = generate(f, t, Number(d), now);
  return i.startsWith('bg') ? trips.find((trip) => trip.number === Number(indexMatch[1])) : trips[Number(indexMatch[1])];
}

export function departuresFrom(stationId: string, nowMin: number): Trip[] {
  if (isBgVozStation(stationId)) {
    if (!isPublishedBgStation(stationId)) return [];
    const runs = getPublishedBgRuns().flatMap((run) => {
      const index = run.stops.findIndex((stop) => stop.stationId === stationId);
      const terminal = run.stops.at(-1);
      if (index < 0 || index >= run.stops.length - 1 || !terminal) return [];
      return generate(stationId, terminal.stationId, 0).filter((trip) => trip.number === run.number && trip.depart >= nowMin - 5);
    });
    const unique = new Map<string, Trip>();
    for (const trip of runs) unique.set(`${trip.number}:${trip.depart}`, trip);
    return [...unique.values()].sort((a, b) => a.depart - b.depart).slice(0, 15);
  }
  return [];
}

// ---------------------------------------------------------------------------
// Timetable version / offline validity (offline schedule, point 4)
// ---------------------------------------------------------------------------

/** Human-readable summary for the active schedule; date-specific views use getPublishedTimetableInfo. */
export const timetableValidityLabel = (): string => `${TIMETABLE_VERSION} · važi ${BG_VOZ_TIMETABLE_VALID_FROM} – ${BG_VOZ_TIMETABLE_VALID_TO}`;

/** Straight-line distance in km (exported for ground-alternative estimates). */
export function distanceKm(fromId: string, toId: string): number {
  return km(stationById(fromId), stationById(toId));
}

/**
 * Rough ground (bus) travel time between two stations.
 * Road factor 1.25, average bus speed 35 km/h, +8 min overhead, min 15 min.
 * This is an estimate for the "alternative transport" card, not a real
 * transit routing — the UI labels it as such.
 */
export function groundMinutesBetween(fromId: string, toId: string): number {
  const roadKm = distanceKm(fromId, toId) * 1.25;
  return Math.max(15, Math.round((roadKm / 35) * 60) + 8);
}

/** "za 12 min" / "polazi sada" / "prošao" countdown text. */
export function countdownText(departMin: number, nowMin: number): string {
  const diff = departMin - nowMin;
  if (diff <= 0) return 'prošao';
  if (diff <= 1) return 'polazi sada';
  return `za ${diff} min`;
}
