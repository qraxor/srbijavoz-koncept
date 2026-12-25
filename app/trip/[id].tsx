import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Text } from '../../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { c, fontSize, r, useColors } from '../../src/theme';
import {
  TIMETABLE_VERSION,
  dayInfo,
  dur,
  fmt,
  getCurrentPublishedTimetableInfo,
  getPublishedTimetableInfo,
  isPublishedBgStation,
  isPublishedBgTimetableValid,
  serviceDateKey,
  stationClosedNow,
  stationName,
  tripFromId,
} from '../../src/data';
import { InfoButton, InfoSheet, OfflineBanner, StatusBadge, type InfoRow } from '../../src/ui';
import { useNow } from '../../src/useNow';
import { useTracked } from '../../src/store';
import { fetchServerReliability, hasServer, trainApi } from '../../src/api';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import * as Calendar from 'expo-calendar';
import * as CalendarLegacy from 'expo-calendar/legacy';
import { ScreenMotion } from '../../src/motion';
import { applyLive, checkTransfer, computeReliability, countdownMin, feedDate, sourceMark, type EnrichedTrip } from '../../src/live';
import { dismissOngoingCountdown, ensureNotificationPermission, notifyChange, scheduleLeaveNow, showOngoingCountdown } from '../../src/notify';

export default function TripDetail() {
  const router = useRouter();
  const { id, connection } = useLocalSearchParams<{ id: string; connection?: string }>();
  const baseTrip = tripFromId(id);
  const [tripFromIdPart, tripToIdPart, tripDayPart] = id.split('~');
  const tripDayOffset = Number(tripDayPart);
  const selectedTimetableInfo = getPublishedTimetableInfo(serviceDateKey(tripDayOffset)) ?? getCurrentPublishedTimetableInfo();
  const expiredScheduleTrip = Boolean(
    tripFromIdPart && tripToIdPart && isPublishedBgStation(tripFromIdPart) && isPublishedBgStation(tripToIdPart) && /^-?\d+$/.test(tripDayPart ?? '') && !isPublishedBgTimetableValid(tripDayOffset),
  );
  const secondBaseTrip = connection ? tripFromId(connection) : undefined;
  const { t, i18n } = useTranslation();
  const colors = useColors();
  const settings = useTracked((st) => st.settings);
  const feed = useTracked((st) => st.feed);
  const reliabilityHistory = useTracked((st) => st.reliability);
  const watched = useTracked((st) => st.watched.includes(id));
  const toggleWatched = useTracked((st) => st.toggleWatched);
  const tracked = useTracked((st) => st.tracked.includes(id));
  const toggle = useTracked((st) => st.toggle);
  const setSettings = useTracked((st) => st.setSettings);
  const { data: fetched } = useQuery({
    queryKey: ['trip', id, TIMETABLE_VERSION],
    queryFn: async () => (await trainApi.trip(id)) ?? null,
    enabled: id.length > 0,
  });
  const scheduledTrip = fetched && isPublishedBgTimetableValid(fetched.dayOffset) ? fetched : baseTrip;
  const currentTrip = useMemo(() => (scheduledTrip ? applyLive([scheduledTrip], feed.updates)[0] : undefined), [scheduledTrip, feed.updates]) as EnrichedTrip | undefined;
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [leaveActive, setLeaveActive] = useState(false);
  const leaveId = useRef<string | null>(null);
  const [ongoingActive, setOngoingActive] = useState(false);
  const ongoingId = useRef<string | null>(null);
  const { nowMin } = useNow();
  const largeText = settings.largeText;

  const hourBucket = currentTrip ? Math.floor(currentTrip.depart / 60) : undefined;
  const { data: serverReliability } = useQuery({
    queryKey: ['reliability', currentTrip?.number, hourBucket],
    queryFn: () => (currentTrip && hourBucket !== undefined ? fetchServerReliability(currentTrip.number, hourBucket) : Promise.resolve(null)),
    enabled: Boolean(currentTrip && hourBucket !== undefined && hasServer()),
    staleTime: 60_000,
  });
  const localReliability = currentTrip && hourBucket !== undefined ? computeReliability(reliabilityHistory, currentTrip.number, hourBucket) : null;
  const reliability = serverReliability ?? localReliability;

  const secondTrip = useMemo(() => (secondBaseTrip ? applyLive([secondBaseTrip], feed.updates)[0] : undefined), [secondBaseTrip, feed.updates]);
  const transferCheck = currentTrip && secondTrip ? checkTransfer(currentTrip.arrive, currentTrip.delay, secondTrip.depart + secondTrip.delay, settings.minTransferMin) : null;

  useEffect(() => {
    if (!transferCheck?.atRisk || !currentTrip || !secondTrip || !settings.notifications) return;
    const key = `transfer:${feedDate(new Date().toISOString())}:${currentTrip.id}:${secondTrip.id}`;
    const signature = `risk:${Math.round(transferCheck.slackMin / 5)}`;
    const previous = useTracked.getState().lastNotified[key];
    if (previous === signature) return;
    void notifyChange({
      title: t('transferAtRisk'),
      body: `${currentTrip.number} · ${t('delayed', { minutes: currentTrip.delay })} · ${t('transferNext')}: ${transferCheck.slackMin} min`,
      quiet: settings.quietHours,
      isCancellation: false,
      isMyRoute: false,
      departsWithinHour: true,
    });
    useTracked.getState().setLastNotified(key, signature);
  }, [transferCheck?.atRisk, transferCheck?.slackMin, currentTrip?.id, currentTrip?.delay, secondTrip?.id, settings.notifications, settings.quietHours, t]);

  useEffect(() => {
    if (!leaveActive || !currentTrip || !settings.notifications) return;
    if (currentTrip.status === 'cancelled' || currentTrip.depart + currentTrip.delay <= nowMin) {
      setLeaveActive(false);
      if (leaveId.current) void import('expo-notifications').then((Notifications) => Notifications.cancelScheduledNotificationAsync(leaveId.current as string).catch(() => undefined));
      return;
    }
    let disposed = false;
    void (async () => {
      if (leaveId.current) await import('expo-notifications').then((Notifications) => Notifications.cancelScheduledNotificationAsync(leaveId.current as string).catch(() => undefined));
      const notificationId = await scheduleLeaveNow({
        trip: currentTrip,
        nowMin,
        walkMin: settings.walkMin,
        bufferMin: settings.bufferMin,
        quiet: settings.quietHours,
      });
      if (!disposed) leaveId.current = notificationId;
    })();
    return () => {
      disposed = true;
    };
  }, [leaveActive, currentTrip?.delay, currentTrip?.status, currentTrip?.platform, currentTrip?.depart, nowMin, settings.notifications, settings.walkMin, settings.bufferMin, settings.quietHours]);

  useEffect(() => {
    if (!ongoingActive || !currentTrip) return;
    const remaining = countdownMin(currentTrip.depart + currentTrip.delay, nowMin);
    if (currentTrip.status === 'cancelled' || remaining <= 0) {
      void dismissOngoingCountdown(ongoingId.current);
      ongoingId.current = null;
      setOngoingActive(false);
      return;
    }
    let disposed = false;
    void (async () => {
      await dismissOngoingCountdown(ongoingId.current);
      const text = `${t('trainNumber')} ${currentTrip.number} · ${t('departuresIn')} ${remaining} min${currentTrip.platform ? ` · ${t('platform', { number: currentTrip.platform })}` : ''}`;
      const notificationId = await showOngoingCountdown(text);
      if (!disposed) ongoingId.current = notificationId;
    })();
    return () => {
      disposed = true;
    };
  }, [ongoingActive, currentTrip?.number, currentTrip?.depart, currentTrip?.delay, currentTrip?.status, currentTrip?.platform, nowMin, t]);

  if (!currentTrip)
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <OfflineBanner />
        <Text style={{ padding: 24, color: expiredScheduleTrip ? colors.warning : colors.ink }}>
          {expiredScheduleTrip ? t('publishedScheduleExpired', { from: selectedTimetableInfo.validFrom, to: selectedTimetableInfo.validTo }) : t('noTrainFound')}
        </Text>
      </SafeAreaView>
    );

  const addToCalendar = async (): Promise<void> => {
    setCalendarBusy(true);
    try {
      const startDate = new Date();
      startDate.setDate(startDate.getDate() + currentTrip.dayOffset);
      startDate.setHours(Math.floor(currentTrip.depart / 60), currentTrip.depart % 60, 0, 0);
      const endDate = new Date(startDate.getTime() + currentTrip.duration * 60_000);
      const event = {
        title: `${currentTrip.from.name} – ${currentTrip.to.name} · ${currentTrip.type} ${currentTrip.number}`,
        startDate,
        endDate,
        location: `${currentTrip.from.name} → ${currentTrip.to.name}`,
        notes: t('illustrative'),
        alarms: [{ relativeOffset: -10 }],
      };

      if (Platform.OS === 'android') {
        // Android's system insert form writes the event without reading device calendars.
        // The OS does not report reliably whether the user saved or cancelled the form.
        await CalendarLegacy.createEventInCalendarAsync(event);
        return;
      }
      if (Platform.OS !== 'ios') {
        Alert.alert(t('calendarUnavailableTitle'), t('calendarUnavailableBody'));
        return;
      }
      if (Number(Platform.Version) < 17) {
        Alert.alert(t('calendarWriteOnlyUnsupportedTitle'), t('calendarWriteOnlyUnsupportedBody'));
        return;
      }

      // iOS 17+ supports EventKit write-only permission and a virtual event calendar.
      const permission = await Calendar.requestCalendarPermissions(true);
      if (permission.status !== 'granted') {
        Alert.alert(t('calendarPermissionTitle'), t('calendarPermissionBody'));
        return;
      }
      const [writeOnlyCalendar] = await Calendar.getCalendars(Calendar.EntityTypes.EVENT);
      if (!writeOnlyCalendar) {
        Alert.alert(t('calendarUnavailableTitle'), t('calendarUnavailableBody'));
        return;
      }
      await writeOnlyCalendar.createEvent(event);
      Alert.alert(t('calendarAddedTitle'), t('calendarAddedBody'));
    } catch {
      Alert.alert(t('calendarErrorTitle'), t('calendarErrorBody'));
    } finally {
      setCalendarBusy(false);
    }
  };

  const shareStatus = async (): Promise<void> => {
    const statusText = currentTrip.status === 'cancelled' ? t('cancelled') : currentTrip.status === 'delayed' ? t('delayed', { minutes: currentTrip.delay }) : t('onTime');
    const deepLink = `srbijavoz://trip/${currentTrip.from.id}~${currentTrip.to.id}~${currentTrip.dayOffset}`;
    const message = `${currentTrip.from.name} → ${currentTrip.to.name} · ${currentTrip.type} ${currentTrip.number} · ${fmt(currentTrip.depart)}–${fmt(currentTrip.arrive)} · ${statusText}\n${deepLink}`;
    await Share.share({ message, url: deepLink });
  };

  const reportDataError = async (): Promise<void> => {
    const version = useTracked.getState().timetable.version;
    const subject = encodeURIComponent(`Greška u podacima · voz ${currentTrip.number}`);
    const body = encodeURIComponent(`Broj voza: ${currentTrip.number}\nVerzija reda vožnje: ${version}\n\nOpis greške:\n`);
    const mailto = `mailto:?subject=${subject}&body=${body}`;
    if (await Linking.canOpenURL(mailto)) await Linking.openURL(mailto);
    else Alert.alert(t('dataError'), t('dataErrorBody'));
  };

  const startLeave = async (): Promise<void> => {
    if (!(await ensureNotificationPermission())) return;
    setSettings({ notifications: true });
    setLeaveActive(true);
    Alert.alert(t('leaveNow'), t('countdownStarted'));
  };

  const toggleOngoing = async (): Promise<void> => {
    if (ongoingActive) {
      await dismissOngoingCountdown(ongoingId.current);
      ongoingId.current = null;
      setOngoingActive(false);
      return;
    }
    if (!(await ensureNotificationPermission())) return;
    setOngoingActive(true);
  };

  const scheduledSource = sourceMark(currentTrip);
  const infoRows: InfoRow[] = [
    { text: currentTrip.publishedSchedule ? t(selectedTimetableInfo.previous ? 'previousScheduleNote' : 'publishedScheduleNote') : t('illustrative'), tone: 'muted' },
    ...(currentTrip.officialNote ? [{ text: t('officialLimitedService'), tone: 'warning' as const }] : []),
    { text: t('devBuildNote'), tone: 'muted' },
    { text: t('disclaimer'), tone: 'muted' },
  ];
  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: 40 }}>
          <View style={s.headRow}>
            <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={t('back')} style={s.back}>
              <Feather name="chevron-left" size={24} color={colors.ink} />
            </Pressable>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
          <Text style={[s.cap, { color: colors.muted }]}>
            {currentTrip.type} {currentTrip.number} · {dayInfo(currentTrip.dayOffset, i18n.language).label}
          </Text>
          <Text style={[s.h1, { color: colors.ink, fontSize: fontSize(30, largeText) }]}>
            {stationName(currentTrip.from, i18n.language)} → {stationName(currentTrip.to, i18n.language)}
          </Text>
          <View style={s.meta}>
            <StatusBadge trip={currentTrip} />
            <Text style={[s.metaT, { color: colors.muted }]}>
              {currentTrip.platform ? `${t('platform', { number: currentTrip.platform })} · ` : ''}
              {dur(currentTrip.duration)} · {scheduledSource}
            </Text>
            {currentTrip.live?.reason ? (
              <Text style={[s.reason, { color: currentTrip.status === 'cancelled' ? colors.accent : colors.muted }]}>{t('feedReason', { reason: currentTrip.live.reason })}</Text>
            ) : null}
          </View>
          <View style={[s.card, { backgroundColor: colors.surface, borderLeftWidth: currentTrip.status === 'cancelled' ? 4 : 0, borderLeftColor: colors.accent }]}>
            {currentTrip.stops.map((stop, index) => {
              const endpoint = index === 0 || index === currentTrip.stops.length - 1;
              return (
                <View key={`${stop.station.id}-${index}`} style={s.stop}>
                  <Text style={[s.t, { color: endpoint ? colors.ink : colors.muted, fontSize: fontSize(14, largeText) }]}>{fmt(stop.time + currentTrip.delay)}</Text>
                  <View style={s.rail}>
                    <View style={[s.dot, { backgroundColor: endpoint ? colors.accent : colors.ink }, endpoint && { width: 10, height: 10, borderRadius: 5, marginTop: 5 }]} />
                    {index < currentTrip.stops.length - 1 && <View style={[s.seg, { backgroundColor: colors.divider }]} />}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[s.n, { color: colors.ink, fontFamily: endpoint ? 'Onest_700Bold' : 'Onest_500Medium', fontSize: fontSize(14, largeText) }]}>
                      {stationName(stop.station, i18n.language)}
                    </Text>
                    {stationClosedNow(stop.station) && <Text style={{ color: colors.warning, fontSize: 12, marginTop: 2 }}>{t('stationClosed')}</Text>}
                  </View>
                </View>
              );
            })}
          </View>

          {secondTrip && transferCheck && (
            <View style={[s.transferBox, { backgroundColor: colors.surface, borderColor: transferCheck.atRisk ? colors.accent : colors.divider }]}>
              <Text style={[s.section, { color: transferCheck.atRisk ? colors.accent : colors.ink }]}>{transferCheck.atRisk ? t('transferAtRisk') : t('transferSafe')}</Text>
              <Text style={[s.altText, { color: colors.ink }]}>
                {currentTrip.number} → {secondTrip.number} · {t('transferNext')}: {transferCheck.slackMin} min
              </Text>
            </View>
          )}

          <View style={s.primaryRow}>
            <Pressable
              accessibilityRole="button"
              disabled={currentTrip.status === 'cancelled'}
              onPress={() => void startLeave()}
              style={[s.action, { backgroundColor: colors.accent, opacity: currentTrip.status === 'cancelled' ? 0.5 : 1 }]}
            >
              <Feather name="navigation" size={17} color="#fff" accessibilityHidden />
              <Text style={[s.actionText, { color: '#fff' }]}>{t('leaveNow')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: ongoingActive }}
              disabled={currentTrip.status === 'cancelled'}
              onPress={() => void toggleOngoing()}
              style={[s.action, { backgroundColor: ongoingActive ? colors.ink : colors.soft, opacity: currentTrip.status === 'cancelled' ? 0.5 : 1 }]}
            >
              <Feather name={ongoingActive ? 'square' : 'clock'} size={17} color={ongoingActive ? colors.bg : colors.ink} accessibilityHidden />
              <Text style={[s.actionText, { color: ongoingActive ? colors.bg : colors.ink }]}>{ongoingActive ? t('countdownStop') : t('departuresIn')}</Text>
            </Pressable>
          </View>

          <View style={s.secondaryRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: tracked }}
              onPress={() => {
                toggle(id);
                if (!tracked) Alert.alert(t('tracking'), t('liveNeedsServer'));
              }}
              style={[s.action, { backgroundColor: tracked ? colors.ink : colors.soft }]}
            >
              <Feather name="bookmark" size={17} color={tracked ? colors.bg : colors.ink} accessibilityHidden />
              <Text style={[s.actionText, { color: tracked ? colors.bg : colors.ink }]}>{tracked ? t('trackedOn') : t('tracking')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: watched }}
              onPress={() => toggleWatched(id)}
              style={[s.action, { backgroundColor: watched ? colors.accent : colors.soft }]}
            >
              <Feather name="eye" size={17} color={watched ? '#fff' : colors.ink} accessibilityHidden />
              <Text style={[s.actionText, { color: watched ? '#fff' : colors.ink }]}>{watched ? t('meetingOff') : t('meetTrain')}</Text>
            </Pressable>
          </View>

          <View style={[s.infoBox, { backgroundColor: colors.surface }]}>
            <Text style={[s.section, { color: colors.ink }]}>{t('reliabilityTitle', { hour: hourBucket ?? '—' })}</Text>
            {reliability ? (
              <>
                <Text style={[s.reliability, { color: colors.ink }]}>{t('reliabilityDelayed', { percent: reliability.pctDelayed })}</Text>
                <Text style={[s.small, { color: colors.muted }]}>
                  {t('reliabilityAverage', { minutes: reliability.avgDelayMin })} · {t('reliabilityCount', { count: reliability.count })}
                </Text>
              </>
            ) : (
              <Text style={[s.reliability, { color: colors.muted }]}>{t('reliabilityNoData')}</Text>
            )}
            {(!hasServer() || !feed.available) && <Text style={[s.small, { color: colors.warning }]}>{!hasServer() ? t('liveNeedsServer') : t('liveFeedUnavailable')}</Text>}
          </View>

          <View style={s.utilityRow}>
            <Pressable accessibilityRole="button" style={[s.utility, { backgroundColor: colors.surface }]} onPress={() => void shareStatus()}>
              <Feather name="share-2" size={16} color={colors.ink} accessibilityHidden />
              <Text style={[s.utilityT, { color: colors.ink }]}>{t('shareStatus')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[s.utility, { backgroundColor: colors.surface }]} onPress={() => Alert.alert(t('transportRules'), t('transportRulesText'))}>
              <Feather name="file-text" size={16} color={colors.ink} accessibilityHidden />
              <Text style={[s.utilityT, { color: colors.ink }]}>{t('transportRules')}</Text>
            </Pressable>
          </View>
          <View style={s.utilityRow}>
            <Pressable accessibilityRole="button" style={[s.utility, { backgroundColor: colors.surface }]} disabled={calendarBusy} onPress={() => void addToCalendar()}>
              {calendarBusy ? <ActivityIndicator size="small" color={colors.ink} /> : <Feather name="calendar" size={16} color={colors.ink} accessibilityHidden />}
              <Text style={[s.utilityT, { color: colors.ink }]}>{t('addToCalendar')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={[s.utility, { backgroundColor: colors.surface }]} onPress={() => void reportDataError()}>
              <Feather name="mail" size={16} color={colors.ink} accessibilityHidden />
              <Text style={[s.utilityT, { color: colors.ink }]}>{t('dataError')}</Text>
            </Pressable>
          </View>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://www.srbijavoz.rs').catch(() => Alert.alert(t('news'), t('newsUnavailable')))} style={s.officialLink}>
            <Feather name="external-link" size={15} color={colors.muted} accessibilityHidden />
            <Text style={[s.officialLinkT, { color: colors.muted }]}>{t('newsOpenOfficialSite')}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  back: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
  cap: { fontSize: 13, color: c.muted, marginTop: 20 },
  h1: { fontSize: 30, lineHeight: 35, fontWeight: '700', color: c.ink, marginTop: 4, fontFamily: 'Unbounded_700Bold' },
  meta: { marginTop: 10, gap: 4 },
  metaT: { fontSize: 13, lineHeight: 18, color: c.muted },
  reason: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  card: { backgroundColor: c.surface, borderRadius: r.card, paddingHorizontal: 18, paddingVertical: 14, marginTop: 18 },
  stop: { flexDirection: 'row', alignItems: 'flex-start', minHeight: 48, paddingVertical: 5 },
  t: { width: 54, fontSize: 14, fontWeight: '700', color: c.ink, lineHeight: 20 },
  rail: { width: 18, alignItems: 'center', alignSelf: 'stretch' },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.ink, marginTop: 6 },
  seg: { flex: 1, width: 2, backgroundColor: c.divider },
  n: { flex: 1, fontSize: 14, color: c.ink, marginLeft: 8, lineHeight: 20 },
  primaryRow: { flexDirection: 'row', gap: 8, marginTop: 14 },
  secondaryRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  action: { flex: 1, minHeight: 50, borderRadius: 14, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  actionText: { fontSize: 14, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  transferBox: { borderWidth: 1, borderRadius: 18, padding: 14, marginTop: 12, gap: 8 },
  section: { fontSize: 16, fontWeight: '700' },
  altText: { fontSize: 14, fontWeight: '600' },
  small: { fontSize: 11, lineHeight: 16 },
  infoBox: { borderRadius: 16, padding: 16, marginTop: 14, gap: 7 },
  reliability: { fontSize: 15, fontWeight: '700', lineHeight: 20 },
  utilityRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  utility: { flex: 1, minHeight: 48, borderRadius: 14, flexDirection: 'row', gap: 7, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  utilityT: { fontSize: 13, fontWeight: '600', textAlign: 'center', flexShrink: 1 },
  officialLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 14 },
  officialLinkT: { fontSize: 13, fontWeight: '600' },
});
