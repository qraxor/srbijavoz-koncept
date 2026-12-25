import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { QueryClient } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AccessibilityInfo, AppState, useColorScheme } from 'react-native';
import { useEffect, useState } from 'react';
import { useNetworkState } from 'expo-network';
import { useTracked } from '../src/store';
import { useLiveSync } from '../src/useLiveSync';
import { hasServer } from '../src/api';
import { loadCachedTimetable, refreshTimetableOnReconnect, refreshTimetableOnWifi, registerTimetableBackgroundRefresh } from '../src/offline';
import { tripFromId } from '../src/data';
import { routePreferredTrip } from '../src/saved-routes';
import { registerPushDevice, type PushRouteSubscription } from '../src/push-registration';
import { setNotificationHandler } from '../src/notify';
import '../src/i18n';
import { useFonts } from 'expo-font';
import { Onest_400Regular } from '@expo-google-fonts/onest/400Regular';
import { Onest_500Medium } from '@expo-google-fonts/onest/500Medium';
import { Onest_600SemiBold } from '@expo-google-fonts/onest/600SemiBold';
import { Onest_700Bold } from '@expo-google-fonts/onest/700Bold';
import { Unbounded_700Bold } from '@expo-google-fonts/unbounded/700Bold';
import { ColorsProvider, darkColors, lightColors } from '../src/theme';
import { ErrorBoundary } from '../src/ErrorBoundary';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000), staleTime: 30_000 } } });
const persister = createAsyncStoragePersister({ storage: AsyncStorage });

export default function Root() {
  const settings = useTracked((s) => s.settings);
  const trackedIds = useTracked((s) => s.tracked);
  const watchedIds = useTracked((s) => s.watched);
  const savedRoutes = useTracked((s) => s.savedRoutes);
  const offlineRefreshPending = useTracked((s) => s.offlineRefreshPending);
  const clearOfflineRefresh = useTracked((s) => s.clearOfflineRefresh);
  const quietHours = settings.quietHours;
  const scheme = useColorScheme();
  const networkState = useNetworkState();
  const offline = networkState.isConnected === false || networkState.isInternetReachable === false;
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && scheme === 'dark');
  const [fontsLoaded] = useFonts({ Onest_400Regular, Onest_500Medium, Onest_600SemiBold, Onest_700Bold, Unbounded_700Bold });
  useLiveSync();
  useEffect(() => {
    void setNotificationHandler();
  }, []);
  useEffect(() => {
    const languages = { 'sr-Latn': 'sr-Latn', 'sr-Cyrl': 'sr-Cyrl', en: 'en', ru: 'ru' } as const;
    void import('../src/i18n').then(({ default: i18n }) => i18n.changeLanguage(languages[settings.language]));
  }, [settings.language]);
  useEffect(() => {
    let active = true;
    const initialise = async () => {
      const restored = await loadCachedTimetable();
      await registerTimetableBackgroundRefresh();
      if (restored) {
        await queryClient.invalidateQueries({ queryKey: ['search'] });
        await queryClient.invalidateQueries({ queryKey: ['board'] });
      }
      if (active && hasServer()) {
        const updated = await refreshTimetableOnWifi();
        if (updated) {
          await queryClient.invalidateQueries({ queryKey: ['search'] });
          await queryClient.invalidateQueries({ queryKey: ['board'] });
        }
      }
    };
    void initialise();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !hasServer()) return;
      void refreshTimetableOnWifi().then((updated) => {
        if (updated) {
          void queryClient.invalidateQueries({ queryKey: ['search'] });
          void queryClient.invalidateQueries({ queryKey: ['board'] });
        }
      });
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  useEffect(() => {
    if (!hasServer()) return;
    const trackedNumbers = [...new Set([...trackedIds, ...watchedIds].map((id) => tripFromId(id)?.number).filter((n): n is number => n !== undefined))];
    const watchedTrips = watchedIds.flatMap((id) => {
      const trip = tripFromId(id);
      const terminal = trip?.stops.at(-1);
      return trip && terminal ? [{ number: trip.number, arriveMin: terminal.time, stationName: terminal.station.name }] : [];
    });
    const watchedNumbers = [...new Set(watchedTrips.map((trip) => trip.number))];
    const enabledRoutes = savedRoutes.filter((route) => route.enabled);
    const pushRoutes: PushRouteSubscription[] = enabledRoutes.map((route) => {
      const trip = routePreferredTrip(route);
      return { ...route, numbers: trip ? [trip.number] : [] };
    });
    const myRouteNumbers = [...new Set(pushRoutes.flatMap((route) => route.numbers))].slice(0, 100);
    const myRoute = enabledRoutes[0] ?? null;
    void registerPushDevice(
      { myRoute, routes: pushRoutes, trackedNumbers: [...new Set([...trackedNumbers, ...myRouteNumbers])], watchedNumbers, watchedTrips, myRouteNumbers, quietHours },
      settings.notifications,
    );
  }, [settings.notifications, trackedIds.join(','), watchedIds.join(','), savedRoutes, quietHours.enabled, quietHours.startHour, quietHours.endHour]);
  useEffect(() => {
    if (offline || !offlineRefreshPending) return;
    clearOfflineRefresh();
    void (async () => {
      const updated = await refreshTimetableOnReconnect();
      if (updated) {
        await queryClient.invalidateQueries({ queryKey: ['search'] });
        await queryClient.invalidateQueries({ queryKey: ['board'] });
      }
      await queryClient.invalidateQueries();
      if (hasServer()) useTracked.getState().setLastSyncedAt(Date.now());
    })();
  }, [offline, offlineRefreshPending, clearOfflineRefresh]);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return fontsLoaded ? (
    <PersistQueryClientProvider client={queryClient} persistOptions={{ persister, maxAge: 24 * 60 * 60 * 1000 }}>
      <ColorsProvider value={dark ? darkColors : lightColors}>
        <StatusBar style={dark ? 'light' : 'dark'} />
        <ErrorBoundary>
          <Stack screenOptions={{ headerShown: false, animation: reduceMotion === false ? 'fade_from_bottom' : 'none', animationDuration: 220 }} />
        </ErrorBoundary>
      </ColorsProvider>
    </PersistQueryClientProvider>
  ) : null;
}
