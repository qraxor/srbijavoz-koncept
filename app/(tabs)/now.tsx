import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ScreenMotion } from '../../src/motion';
import { useColors, fontSize, r } from '../../src/theme';
import {
  TIMETABLE_VERSION,
  getCurrentPublishedTimetableInfo,
  getPublishedTimetableInfo,
  isBgVozStation,
  isPublishedBgStation,
  isPublishedBgTimetableValid,
  fmt,
  serviceDateKey,
  stationById,
  stationName,
  type Trip,
} from '../../src/data';
import { hasServer, trainApi } from '../../src/api';
import { applyLive, computeLeaveNow, countdownMin, type LiveUpdate } from '../../src/live';
import { InfoButton, InfoSheet, OfflineBanner, OfflineDataCard, StationPickerModal, StatusBadge, TripCard, type InfoRow } from '../../src/ui';
import { savedRouteLabel, upcomingRouteTrips } from '../../src/saved-routes';
import { locateNearestStation } from '../../src/station-location';
import { useTracked } from '../../src/store';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requestWidgetUpdate } from 'react-native-android-widget';
import { NextTrainWidget, type CountdownWidgetState } from '../../src/NextTrainWidget';
import { WIDGET_STORAGE_KEY } from '../../src/widget-task-handler';
import { ensureNotificationPermission, scheduleLeaveNow } from '../../src/notify';
import { useNow } from '../../src/useNow';

export default function NowDepartures() {
  const router = useRouter();
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const initialStation = useTracked((s) => s.recentStations[0] ?? 'beograd');
  const addRecentStation = useTracked((s) => s.addRecentStation);
  const settings = useTracked((s) => s.settings);
  const setSettings = useTracked((s) => s.setSettings);
  const savedRoutes = useTracked((s) => s.savedRoutes);
  const activeSavedRouteId = useTracked((s) => s.activeSavedRouteId);
  const setActiveSavedRoute = useTracked((s) => s.setActiveSavedRoute);
  const feed = useTracked((s) => s.feed);
  const updates = feed.updates;
  const [stationId, setStationId] = useState(initialStation);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const { clock, now, nowMin } = useNow();
  const [leaveNotification, setLeaveNotification] = useState<string | null>(null);
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const openTrip = useCallback((trip: Trip) => router.push(`/trip/${trip.id}`), [router]);
  const today = serviceDateKey(0, now);
  const currentTimetableInfo = getPublishedTimetableInfo(today) ?? getCurrentPublishedTimetableInfo();
  const { data = [], refetch } = useQuery({ queryKey: ['board', stationId, false, today, TIMETABLE_VERSION], queryFn: () => trainApi.departures(stationId, false), refetchInterval: 30_000 });
  const timetableValid = isPublishedBgStation(stationId) && isPublishedBgTimetableValid(0, now);
  const departures = useMemo(
    () => (timetableValid ? applyLive(data, updates).filter((trip) => trip.status !== 'cancelled' && trip.depart + (trip.delay ?? 0) >= nowMin - 1) : []),
    [data, updates, nowMin, timetableValid],
  );
  const nextTrips = departures.slice(0, 8);
  const activeRoute = useMemo(() => savedRoutes.find((route) => route.id === activeSavedRouteId) ?? savedRoutes[0], [savedRoutes, activeSavedRouteId]);
  const routeDepartures = useMemo(() => (activeRoute ? upcomingRouteTrips(activeRoute, updates, now) : []), [activeRoute, updates, now]);
  const heroTrip = activeRoute ? routeDepartures[0] : nextTrips[0];
  const heroLeave = heroTrip ? computeLeaveNow(heroTrip.depart, heroTrip.delay ?? 0, activeRoute?.walkMinutes ?? settings.walkMin, settings.bufferMin, nowMin) : null;
  const heroMins = heroTrip ? countdownMin(heroTrip.depart + (heroTrip.delay ?? 0), nowMin) : 0;
  const heroFrom = heroTrip ? stationName(heroTrip.from, i18n.language) : '';
  const heroTo = heroTrip ? stationName(heroTrip.to, i18n.language) : '';
  const heroTitle = activeRoute ? savedRouteLabel(activeRoute, i18n.language) : `${heroFrom} → ${heroTo}`;
  const heroSubtitle = activeRoute && heroTrip ? `${heroFrom} → ${heroTo}` : '';
  const timetableInfo = isPublishedBgStation(stationId)
    ? timetableValid
      ? t('timetableValidity', { version: currentTimetableInfo.version, from: currentTimetableInfo.validFrom, to: currentTimetableInfo.validTo })
      : t('publishedScheduleExpired', { from: currentTimetableInfo.validFrom, to: currentTimetableInfo.validTo })
    : isBgVozStation(stationId)
      ? t('bgBranchScheduleUnavailable')
      : t('scheduleNotLoaded');
  const liveStatusText = !hasServer() ? t('liveNeedsServer') : feed.available ? t('liveConfigured') : t('liveFeedUnavailable');
  const infoRows: InfoRow[] = [
    { text: timetableInfo, tone: isPublishedBgStation(stationId) && !timetableValid ? 'warning' : 'muted' },
    ...(isPublishedBgStation(stationId) && timetableValid ? [{ text: t(currentTimetableInfo.previous ? 'previousScheduleNote' : 'publishedScheduleNote'), tone: 'warning' as const }] : []),
    { text: liveStatusText, tone: hasServer() && feed.available ? ('success' as const) : ('warning' as const) },
  ];
  const liveRows = useMemo(() => {
    if (!feed.available) return [];
    const today = serviceDateKey(0);
    const rank = (update: LiveUpdate): number => (update.status === 'cancelled' ? 0 : update.status === 'delayed' ? 1 : 2);
    return updates
      .filter((update) => !update.serviceDate || update.serviceDate >= today)
      .sort((a, b) => rank(a) - rank(b) || a.trainNumber - b.trainNumber)
      .slice(0, 12);
  }, [feed.available, updates]);
  const noticeStatus = (update: LiveUpdate): { text: string; color: string } => {
    if (update.status === 'cancelled') return { text: t('cancelled'), color: colors.accent };
    if (update.status === 'delayed') return { text: t('delayed', { minutes: update.delayMin ?? 0 }), color: colors.warning };
    return { text: t('noticeInfo'), color: colors.muted };
  };

  const widgetMinute = Math.floor(clock / 60_000);
  const widgetTrip = heroTrip ?? (activeRoute ? nextTrips[0] : undefined);
  useEffect(() => {
    let widgetState: CountdownWidgetState | null = null;
    if (widgetTrip) {
      const departure = new Date();
      departure.setDate(departure.getDate() + widgetTrip.dayOffset);
      departure.setHours(0, widgetTrip.depart, 0, 0);
      widgetState = {
        trainNumber: widgetTrip.number,
        route: `${stationName(widgetTrip.from, i18n.language)} → ${stationName(widgetTrip.to, i18n.language)}`,
        departureAt: departure.getTime(),
        delayMin: widgetTrip.delay,
        ...(widgetTrip.platform ? { platform: widgetTrip.platform } : {}),
      };
    }
    const stateToSave = widgetState;
    void AsyncStorage.setItem(WIDGET_STORAGE_KEY, JSON.stringify(stateToSave));
    if (Platform.OS === 'android') {
      void requestWidgetUpdate({ widgetName: 'NextTrain', renderWidget: () => <NextTrainWidget state={stateToSave} /> }).catch(() => undefined);
    }
  }, [widgetTrip?.id, widgetTrip?.delay, widgetTrip?.platform, stationId, i18n.language, widgetMinute]);

  // If a feed delay changes while the user is waiting, replace the local leave-now alert.
  useEffect(() => {
    if (!selectedTripId || !settings.notifications) return;
    const trip = [...routeDepartures, ...nextTrips].find((item) => item.id === selectedTripId);
    if (!trip) return;
    const walkMin = activeRoute && routeDepartures.some((item) => item.id === selectedTripId) ? activeRoute.walkMinutes : settings.walkMin;
    let disposed = false;
    void (async () => {
      if (leaveNotification) await Notifications.cancelScheduledNotificationAsync(leaveNotification).catch(() => undefined);
      const id = await scheduleLeaveNow({ trip, nowMin, walkMin, bufferMin: settings.bufferMin, quiet: settings.quietHours });
      if (!disposed) setLeaveNotification(id);
    })();
    return () => {
      disposed = true;
    };
  }, [
    selectedTripId,
    nextTrips.map((trip) => `${trip.id}:${trip.delay}:${trip.platform}`).join('|'),
    routeDepartures.map((trip) => `${trip.id}:${trip.delay}:${trip.platform}`).join('|'),
    activeRoute?.id,
    activeRoute?.walkMinutes,
    settings.notifications,
    settings.walkMin,
    settings.bufferMin,
    settings.quietHours,
    nowMin,
  ]);

  const locate = async (): Promise<void> => {
    setLocating(true);
    try {
      const result = await locateNearestStation();
      if (result.status === 'denied') {
        Alert.alert(t('locationPermissionTitle'), t('locationPermissionBody'));
        return;
      }
      if (result.status === 'error') {
        Alert.alert(t('locationErrorTitle'), t('locationErrorBody'));
        return;
      }
      setStationId(result.station.id);
      addRecentStation(result.station.id);
      if (!result.precise) Alert.alert(t('locationApproximateTitle'), t('locationApproximateBody'));
    } finally {
      setLocating(false);
    }
  };

  const startLeaveReminder = async (tripId: string): Promise<void> => {
    const granted = await ensureNotificationPermission();
    if (!granted) return;
    if (leaveNotification) await Notifications.cancelScheduledNotificationAsync(leaveNotification).catch(() => undefined);
    setLeaveNotification(null);
    setSettings({ notifications: true });
    setSelectedTripId(tripId);
    Alert.alert(t('leaveNow'), t('countdownStarted'));
  };

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={s.container}>
          <View style={s.head}>
            <Text style={[s.h1, { color: colors.ink, fontSize: fontSize(32, settings.largeText) }]}>{t('sadaPolazim')}</Text>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <Text style={[s.intro, { color: colors.muted }]}>{t('nearestDepartures')}</Text>
          <View style={[s.hero, { backgroundColor: colors.ink }]}>
            <View style={s.heroHead}>
              <Text style={[s.heroKicker, { color: colors.bg }]}>{t('myTripTitle')}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('manageRoutes')} onPress={() => router.push('/(tabs)/settings')} style={[s.heroManage, { borderColor: colors.bg }]}>
                <Feather name="sliders" size={14} color={colors.bg} accessibilityHidden />
                <Text style={[s.heroManageT, { color: colors.bg }]}>{t('manageRoutes')}</Text>
              </Pressable>
            </View>
            {savedRoutes.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.routeChips}>
                {savedRoutes.map((route) => {
                  const selected = activeRoute?.id === route.id;
                  const label = savedRouteLabel(route, i18n.language);
                  return (
                    <Pressable
                      key={route.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`${t('activeRoute')}: ${label}`}
                      onPress={() => setActiveSavedRoute(route.id)}
                      style={[s.routeChip, { backgroundColor: selected ? colors.bg : 'transparent', borderColor: colors.bg }]}
                    >
                      <Text style={[s.routeChipT, { color: selected ? colors.ink : colors.bg }]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
            {heroTrip && heroLeave ? (
              <>
                <Text style={[s.heroRoute, { color: colors.bg, fontSize: fontSize(18, settings.largeText) }]}>{heroTitle}</Text>
                {heroSubtitle ? <Text style={[s.heroSub, { color: colors.bg }]}>{heroSubtitle}</Text> : null}
                <View style={s.heroBody}>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.heroLabel, { color: colors.bg }]}>{t('departuresIn')}</Text>
                    <View style={s.heroCountRow}>
                      <Text
                        accessibilityLabel={`${t('departuresIn')} ${heroMins} min`}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        style={[s.heroCount, { color: colors.bg, fontSize: fontSize(56, settings.largeText), lineHeight: fontSize(62, settings.largeText) }]}
                      >
                        {heroMins}
                      </Text>
                      <Text style={[s.heroUnit, { color: colors.bg }]}>min</Text>
                    </View>
                    <Text style={[s.heroLeave, { color: colors.bg, fontSize: fontSize(15, settings.largeText) }]}>
                      {heroLeave.leaveInMin <= 0 ? t('leaveNow') : t('leaveInMinutes', { minutes: heroLeave.leaveInMin })}
                    </Text>
                  </View>
                  <View style={s.heroSide}>
                    <View style={[s.heroBadge, { backgroundColor: colors.surface }]}>
                      <StatusBadge trip={heroTrip} />
                    </View>
                    <Text style={[s.heroMeta, { color: colors.bg }]}>{fmt(heroLeave.effectiveDepart)}</Text>
                    <Text style={[s.heroMeta, { color: colors.bg }]}>{heroTrip.platform ? t('platform', { number: heroTrip.platform }) : '—'}</Text>
                    <Text style={[s.heroMeta, { color: colors.bg }]}>
                      {heroTrip.type} {heroTrip.number}
                    </Text>
                  </View>
                </View>
                {heroTrip.live?.reason ? <Text style={[s.heroReason, { color: colors.bg }]}>{heroTrip.live.reason}</Text> : null}
                <View style={s.heroActions}>
                  <Pressable accessibilityRole="button" onPress={() => void startLeaveReminder(heroTrip.id)} style={[s.heroPrimary, { backgroundColor: colors.bg }]}>
                    <Feather name="bell" size={16} color={colors.ink} accessibilityHidden />
                    <Text style={[s.heroPrimaryT, { color: colors.ink }]}>{t('leaveNow')}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" onPress={() => openTrip(heroTrip)} style={[s.heroSecondary, { borderColor: colors.bg }]}>
                    <Text style={[s.heroSecondaryT, { color: colors.bg }]}>{t('tripDetails')}</Text>
                    <Feather name="chevron-right" size={16} color={colors.bg} accessibilityHidden />
                  </Pressable>
                </View>
              </>
            ) : (
              <Text style={[s.heroEmpty, { color: colors.bg }]}>{activeRoute ? `${savedRouteLabel(activeRoute, i18n.language)} · ${t('noUpcomingForRoute')}` : t('noDepartures')}</Text>
            )}
          </View>
          <OfflineDataCard />
          <View style={[s.station, { backgroundColor: colors.surface }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t('station')}: ${stationName(stationById(stationId), i18n.language)}`}
              onPress={() => setPickerOpen(true)}
              style={s.stationMain}
            >
              <View style={{ flex: 1 }}>
                <Text style={[s.label, { color: colors.muted }]}>{t('station')}</Text>
                <View style={s.stationRow}>
                  <Text style={[s.stationName, { color: colors.ink, fontSize: fontSize(20, settings.largeText) }]}>{stationName(stationById(stationId), i18n.language)}</Text>
                  <Feather name="chevron-down" size={18} color={colors.muted} />
                </View>
              </View>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={t('locateStation')} onPress={() => void locate()} disabled={locating} style={[s.locate, { backgroundColor: colors.soft }]}>
              <Feather name="crosshair" size={18} color={colors.ink} />
              <Text style={[s.locateText, { color: colors.ink }]}>{locating ? t('findingLocation') : t('locateStation')}</Text>
            </Pressable>
          </View>
          <StationPickerModal visible={pickerOpen} onClose={() => setPickerOpen(false)} onChange={setStationId} />
          <Pressable accessibilityRole="button" accessibilityLabel={t('networkMapOpen')} onPress={() => router.push('/network')} style={[s.mapButton, { backgroundColor: colors.surface }]}>
            <View style={[s.mapIcon, { backgroundColor: colors.soft }]}>
              <Feather name="map" size={18} color={colors.ink} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[s.mapTitle, { color: colors.ink, fontSize: fontSize(16, settings.largeText) }]}>{t('networkMapOpen')}</Text>
              <Text style={[s.mapSub, { color: colors.muted }]}>{t('networkMapHint')}</Text>
            </View>
            <Feather name="chevron-right" size={20} color={colors.muted} />
          </Pressable>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
          {liveRows.length > 0 && (
            <View style={[s.liveCard, { backgroundColor: colors.surface }]}>
              <Text style={[s.liveTitle, { color: colors.ink, fontSize: fontSize(16, settings.largeText) }]}>{t('allTrainsTitle')}</Text>
              {liveRows.map((update) => {
                const status = noticeStatus(update);
                return (
                  <View key={`${update.trainNumber}:${update.serviceDate ?? ''}:${update.publishedAt}`} style={[s.liveRow, { borderTopColor: colors.divider }]}>
                    <View style={s.liveRowHead}>
                      <Text style={[s.liveTrain, { color: colors.ink, fontSize: fontSize(15, settings.largeText) }]}>
                        {t('trainNumber')} {update.trainNumber}
                      </Text>
                      <Text style={[s.liveStatus, { color: status.color }]}>{status.text}</Text>
                    </View>
                    {update.reason ? (
                      <Text numberOfLines={2} style={[s.liveReason, { color: colors.muted }]}>
                        {update.reason}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
              {updates.length > liveRows.length && <Text style={[s.liveMore, { color: colors.muted }]}>{t('allTrainsMore', { count: updates.length - liveRows.length })}</Text>}
            </View>
          )}
          {nextTrips.length === 0 ? (
            timetableValid ? (
              <Text style={[s.empty, { color: colors.muted }]}>{t('noDepartures')}</Text>
            ) : null
          ) : (
            nextTrips.map((trip) => {
              const mins = countdownMin(trip.depart + trip.delay, nowMin);
              return (
                <View key={trip.id} style={s.tripWrap}>
                  <TripCard trip={trip} onPress={openTrip} />
                  <View style={[s.tripActionRow, { backgroundColor: colors.surface }]}>
                    <Text style={[s.countdown, { color: mins <= 5 ? colors.accent : colors.ink, fontSize: fontSize(17, settings.largeText) }]}>
                      {mins <= 0 ? t('onTime') : `${t('departuresIn')} ${mins} min`}
                    </Text>
                    <Pressable accessibilityRole="button" onPress={() => void startLeaveReminder(trip.id)} style={[s.remind, { backgroundColor: colors.ink }]}>
                      <Feather name="bell" size={16} color={colors.bg} />
                      <Text style={[s.remindText, { color: colors.bg }]}>{t('leaveNow')}</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })
          )}
          <Pressable accessibilityRole="button" onPress={() => void refetch()} style={[s.refresh, { backgroundColor: colors.soft }]}>
            <Feather name="refresh-cw" size={16} color={colors.ink} />
            <Text style={[s.refreshText, { color: colors.ink }]}>{t('retry')}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  container: { padding: 24, paddingBottom: 36, gap: 12 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  h1: { flex: 1, fontSize: 32, fontWeight: '700', fontFamily: 'SpaceGrotesk_700Bold' },
  intro: { fontSize: 14, marginTop: -8 },
  hero: { borderRadius: r.card, padding: 18, gap: 10 },
  heroHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  heroKicker: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, opacity: 0.85 },
  heroManage: { minHeight: 34, borderRadius: 12, borderWidth: 1, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  heroManageT: { fontSize: 12, fontWeight: '600' },
  routeChips: { gap: 8, paddingVertical: 2, paddingRight: 4 },
  routeChip: { minHeight: 34, borderRadius: 17, borderWidth: 1, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' },
  routeChipT: { fontSize: 13, fontWeight: '600' },
  heroRoute: { fontWeight: '700', fontFamily: 'SpaceGrotesk_700Bold' },
  heroSub: { fontSize: 12, opacity: 0.85, marginTop: -4 },
  heroBody: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  heroLabel: { fontSize: 13, opacity: 0.85 },
  heroCountRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  heroCount: { fontWeight: '700', fontFamily: 'SpaceGrotesk_700Bold' },
  heroUnit: { fontSize: 16, fontWeight: '600', paddingBottom: 10 },
  heroLeave: { fontWeight: '700', marginTop: -2 },
  heroSide: { alignItems: 'flex-end', gap: 4, paddingTop: 16 },
  heroBadge: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 2 },
  heroMeta: { fontSize: 13, fontWeight: '600' },
  heroReason: { fontSize: 12, lineHeight: 17, opacity: 0.9 },
  heroActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
  heroPrimary: { minHeight: 44, borderRadius: 13, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  heroPrimaryT: { fontSize: 14, fontWeight: '700' },
  heroSecondary: { minHeight: 44, borderRadius: 13, borderWidth: 1, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  heroSecondaryT: { fontSize: 14, fontWeight: '600' },
  heroEmpty: { fontSize: 15, fontWeight: '600', paddingVertical: 12 },
  station: { minHeight: 86, borderRadius: r.card, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  stationMain: { flex: 1, minHeight: 46, justifyContent: 'center' },
  mapButton: { minHeight: 64, borderRadius: r.card, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  mapIcon: { width: 40, height: 40, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  mapTitle: { fontWeight: '700' },
  mapSub: { fontSize: 12, marginTop: 2 },
  stationRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { fontSize: 12 },
  stationName: { fontSize: 20, fontWeight: '700', marginTop: 4 },
  locate: { minHeight: 46, maxWidth: 154, borderRadius: 14, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  locateText: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  empty: { textAlign: 'center', marginTop: 24 },
  tripWrap: { gap: 0 },
  tripActionRow: {
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    marginTop: -8,
    paddingTop: 12,
    paddingBottom: 12,
    paddingHorizontal: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  countdown: { fontWeight: '700' },
  remind: { minHeight: 42, borderRadius: 12, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 7 },
  remindText: { fontSize: 13, fontWeight: '700' },
  refresh: { minHeight: 44, borderRadius: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  refreshText: { fontWeight: '600' },
  liveCard: { borderRadius: r.card, paddingHorizontal: 14, paddingBottom: 6 },
  liveTitle: { fontWeight: '700', paddingTop: 12, paddingBottom: 4 },
  liveRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10, gap: 3 },
  liveRowHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  liveTrain: { fontWeight: '700' },
  liveStatus: { fontSize: 12, fontWeight: '700' },
  liveReason: { fontSize: 12, lineHeight: 16 },
  liveMore: { fontSize: 12, paddingVertical: 8 },
});
