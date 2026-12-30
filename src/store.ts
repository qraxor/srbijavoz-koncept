import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { ThemeName } from './theme';
import type { LiveUpdate, Observation, QuietHours } from './live';
import { isCurrentTimetableStation } from './data';
import { DEFAULT_MAP_CAMERA, sanitizeMapState } from './rail-map';
import { sanitizeSavedRoute, type SavedRoute } from './saved-routes';

export type { SavedRoute } from './saved-routes';

export type Language = 'sr-Latn' | 'sr-Cyrl' | 'en' | 'ru';
type Settings = {
  language: Language;
  theme: ThemeName;
  largeText: boolean;
  notifications: boolean;
  quietHours: QuietHours;
  /** minutes to reach the platform */
  walkMin: number;
  /** safety buffer before departure for leave-now */
  bufferMin: number;
  /** minimum safe transfer time */
  minTransferMin: number;
};

export type SearchState = { from: string; to: string; day: number };
export type ScheduleState = { stationId: string; arrivals: boolean };
export const DEFAULT_SCHEDULE_STATION = 'beograd';
/** Legacy single-route shape kept for migrating older installs. */
export type MyRoute = { from: string; to: string; departureTime: string; warnMinutes: number; walkMinutes: number; enabled: boolean };
export type QuickRoute = { from: string; to: string };
export type MapState = { fromId: string | null; toId: string | null; scale: number; centerX: number; centerY: number };

type State = {
  tracked: string[];
  recent: Array<{ from: string; to: string; day: number }>;
  recentStations: string[];
  settings: Settings;
  search: SearchState;
  /** Last station and direction chosen on the timetable tab. */
  schedule: ScheduleState;
  /** Named routes with optional push notifications, newest last. */
  savedRoutes: SavedRoute[];
  activeSavedRouteId: string | null;
  quick: { home: QuickRoute | null; work: QuickRoute | null };
  /** trains the user meets ("Vrijedam voz") — trip ids */
  watched: string[];
  map: MapState;
  /** reliability history per train number (local observations) */
  reliability: Record<string, Observation[]>;
  /** last feed snapshot + when it was fetched */
  feed: { updates: LiveUpdate[]; fetchedAt: number | null; available: boolean };
  /** timetable cache info (offline schedule) */
  timetable: { version: string; validFrom: string; validTo: string; updatedAt: number | null; source: 'bundled' | 'server' };
  /** last notified signature per trip id (push anti-spam) */
  lastNotified: Record<string, string>;
  /** When online data (timetable or live feed) was last refreshed successfully. */
  lastSyncedAt: number | null;
  /** True after the user asked to refresh offline data on the next connection. */
  offlineRefreshPending: boolean;
  toggle: (id: string) => void;
  addRecent: (from: string, to: string, day: number) => void;
  addRecentStation: (id: string) => void;
  setSettings: (settings: Partial<Settings>) => void;
  setSearch: (search: Partial<SearchState>) => void;
  setSchedule: (schedule: Partial<ScheduleState>) => void;
  addSavedRoute: (route: Omit<SavedRoute, 'id'> & { id?: string }) => string;
  updateSavedRoute: (id: string, patch: Partial<Omit<SavedRoute, 'id'>>) => void;
  removeSavedRoute: (id: string) => void;
  setActiveSavedRoute: (id: string | null) => void;
  setQuick: (kind: 'home' | 'work', route: QuickRoute | null) => void;
  toggleWatched: (id: string) => void;
  setMap: (map: Partial<MapState>) => void;
  setReliability: (reliability: Record<string, Observation[]>) => void;
  setFeed: (feed: { updates: LiveUpdate[]; fetchedAt: number; available: boolean }) => void;
  setTimetable: (timetable: Partial<State['timetable']>) => void;
  setLastNotified: (tripId: string, key: string) => void;
  setLastSyncedAt: (at: number | null) => void;
  requestOfflineRefresh: () => void;
  clearOfflineRefresh: () => void;
  clearRecent: () => void;
  clearData: () => void;
};

const defaultSettings: Settings = {
  language: 'sr-Latn',
  theme: 'system',
  largeText: false,
  notifications: false,
  quietHours: { enabled: false, startHour: 22, endHour: 7 },
  walkMin: 5,
  bufferMin: 5,
  minTransferMin: 5,
};

/**
 * Merge persisted state over the current defaults so newly added fields survive
 * upgrades and invalid/expired persisted values (e.g. a station removed from the
 * active timetable bundle) fall back to safe defaults. Exported for tests.
 */
export function mergePersistedState(persisted: unknown, current: State): State {
  const p = (persisted ?? {}) as Partial<State> & { myRoute?: MyRoute | null };
  const persistedSchedule = p.schedule;
  const persistedRoutes = Array.isArray(p.savedRoutes)
    ? p.savedRoutes.flatMap((route, index) => {
        const sanitized = sanitizeSavedRoute(route, `route-${index}`);
        return sanitized ? [sanitized] : [];
      })
    : [];
  // Migrate the old single "My route" record into the first named route.
  const legacyRoute = persistedRoutes.length === 0 && p.myRoute ? sanitizeSavedRoute({ ...p.myRoute, id: 'legacy-route', name: '' }, 'legacy-route') : null;
  const savedRoutes = persistedRoutes.length > 0 ? persistedRoutes : legacyRoute ? [legacyRoute] : [];
  const activeSavedRouteId =
    typeof p.activeSavedRouteId === 'string' && savedRoutes.some((route) => route.id === p.activeSavedRouteId) ? p.activeSavedRouteId : legacyRoute ? legacyRoute.id : (savedRoutes[0]?.id ?? null);
  return {
    ...current,
    ...p,
    settings: { ...defaultSettings, ...(p.settings ?? {}), quietHours: { ...defaultSettings.quietHours, ...(p.settings?.quietHours ?? {}) } },
    search: { ...current.search, ...(p.search ?? {}) },
    schedule: {
      stationId: persistedSchedule?.stationId && isCurrentTimetableStation(persistedSchedule.stationId) ? persistedSchedule.stationId : current.schedule.stationId,
      arrivals: typeof persistedSchedule?.arrivals === 'boolean' ? persistedSchedule.arrivals : current.schedule.arrivals,
    },
    savedRoutes,
    activeSavedRouteId,
    quick: { home: p.quick?.home ?? null, work: p.quick?.work ?? null },
    map: sanitizeMapState(p.map),
    // Live feed snapshots are intentionally not persisted across app launches.
    feed: current.feed,
    timetable: { ...current.timetable, ...(p.timetable ?? {}) },
    lastSyncedAt: typeof p.lastSyncedAt === 'number' && Number.isFinite(p.lastSyncedAt) && p.lastSyncedAt > 0 ? p.lastSyncedAt : null,
    offlineRefreshPending: false,
  };
}

export const useTracked = create<State>()(
  persist(
    (set) => ({
      tracked: [],
      recent: [],
      recentStations: [],
      settings: defaultSettings,
      search: { from: 'beograd', to: 'batajnica', day: 0 },
      schedule: { stationId: DEFAULT_SCHEDULE_STATION, arrivals: false },
      savedRoutes: [],
      activeSavedRouteId: null,
      quick: { home: null, work: null },
      watched: [],
      map: { fromId: null, toId: null, scale: DEFAULT_MAP_CAMERA.scale, centerX: DEFAULT_MAP_CAMERA.centerX, centerY: DEFAULT_MAP_CAMERA.centerY },
      reliability: {},
      feed: { updates: [], fetchedAt: null, available: false },
      timetable: { version: '2026/2027 BG:VOZ · official PDF timetable', validFrom: '2026-12-13', validTo: '2027-12-11', updatedAt: null, source: 'bundled' as const },
      lastNotified: {},
      lastSyncedAt: null,
      offlineRefreshPending: false,
      toggle: (id) => set((s) => ({ tracked: s.tracked.includes(id) ? s.tracked.filter((x) => x !== id) : [...s.tracked, id] })),
      addRecent: (from, to, day) => set((s) => ({ recent: [{ from, to, day }, ...s.recent.filter((x) => x.from !== from || x.to !== to)].slice(0, 10) })),
      addRecentStation: (id) => set((s) => ({ recentStations: [id, ...s.recentStations.filter((stationId) => stationId !== id)].slice(0, 5) })),
      setSettings: (settings) => set((s) => ({ settings: { ...s.settings, ...settings } })),
      setSearch: (search) => set((s) => ({ search: { ...s.search, ...search } })),
      setSchedule: (schedule) => set((s) => ({ schedule: { ...s.schedule, ...schedule } })),
      addSavedRoute: (route) => {
        const id = route.id ?? `route-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const sanitized = sanitizeSavedRoute({ ...route, id }, id);
        if (!sanitized) return '';
        set((s) => ({
          savedRoutes: [...s.savedRoutes.filter((existing) => existing.id !== sanitized.id), sanitized],
          activeSavedRouteId: s.activeSavedRouteId ?? sanitized.id,
        }));
        return sanitized.id;
      },
      updateSavedRoute: (id, patch) =>
        set((s) => ({
          savedRoutes: s.savedRoutes.map((route) => {
            if (route.id !== id) return route;
            return sanitizeSavedRoute({ ...route, ...patch, id: route.id }, route.id) ?? route;
          }),
        })),
      removeSavedRoute: (id) =>
        set((s) => {
          const savedRoutes = s.savedRoutes.filter((route) => route.id !== id);
          return {
            savedRoutes,
            activeSavedRouteId: s.activeSavedRouteId === id ? (savedRoutes[0]?.id ?? null) : s.activeSavedRouteId,
          };
        }),
      setActiveSavedRoute: (id) => set((s) => ({ activeSavedRouteId: id && s.savedRoutes.some((route) => route.id === id) ? id : (s.savedRoutes[0]?.id ?? null) })),
      setQuick: (kind, route) => set((s) => ({ quick: { ...s.quick, [kind]: route } })),
      toggleWatched: (id) => set((s) => ({ watched: s.watched.includes(id) ? s.watched.filter((x) => x !== id) : [...s.watched, id] })),
      setMap: (map) => set((s) => ({ map: { ...s.map, ...map } })),
      setReliability: (reliability) => set({ reliability }),
      setFeed: (feed) => set({ feed }),
      setTimetable: (timetable) => set((s) => ({ timetable: { ...s.timetable, ...timetable } })),
      setLastNotified: (tripId, key) => set((s) => ({ lastNotified: { ...s.lastNotified, [tripId]: key } })),
      setLastSyncedAt: (at) => set((s) => ({ lastSyncedAt: at === null ? null : Math.max(at, s.lastSyncedAt ?? 0) })),
      requestOfflineRefresh: () => set({ offlineRefreshPending: true }),
      clearOfflineRefresh: () => set({ offlineRefreshPending: false }),
      clearRecent: () => set({ recent: [], recentStations: [] }),
      clearData: () => set({ tracked: [], recent: [], recentStations: [], watched: [], lastNotified: {}, reliability: {}, savedRoutes: [], activeSavedRouteId: null, lastSyncedAt: null }),
    }),
    {
      name: 'srbijavoz-storage',
      version: 2,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({
        tracked: s.tracked,
        recent: s.recent,
        recentStations: s.recentStations,
        settings: s.settings,
        search: s.search,
        schedule: s.schedule,
        savedRoutes: s.savedRoutes,
        activeSavedRouteId: s.activeSavedRouteId,
        quick: s.quick,
        watched: s.watched,
        map: s.map,
        reliability: s.reliability,
        timetable: s.timetable,
        lastNotified: s.lastNotified,
        lastSyncedAt: s.lastSyncedAt,
      }),
      // Merge persisted state over defaults so new fields survive old installs.
      merge: (persisted, current) => mergePersistedState(persisted, current),
    },
  ),
);
