import React, { useCallback, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { c, fontSize, useColors } from '../src/theme';
import {
  ACTIVE_BUNDLE_TRAIN_TYPES,
  TIMETABLE_VERSION,
  bgVozNetworkPath,
  dayInfo,
  filterExpiredTimetableTrips,
  filterTrips,
  getCurrentPublishedTimetableInfo,
  getPublishedTimetableInfo,
  groundMinutesBetween,
  isPublishedBgStation,
  isPublishedBgTimetableValid,
  serviceDateKey,
  stationById,
  stationName,
  TrainType,
  Status,
} from '../src/data';
import { InfoButton, InfoSheet, OfflineBanner, TripCard, type InfoRow } from '../src/ui';
import { useQuery } from '@tanstack/react-query';
import { hasServer, trainApi } from '../src/api';
import { useTranslation } from 'react-i18next';
import { useTracked } from '../src/store';
import { useNow } from '../src/useNow';
import { ScreenMotion } from '../src/motion';
import { applyLive, buildAlternative } from '../src/live';
import { findPublishedTransferOptions, type TransferOption } from '../src/transfers';
import { routeColor, routeForTrip } from '../src/routes';

function TransferOptionCard({ option, onPress }: { option: TransferOption; onPress: () => void }) {
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const firstRoute = routeForTrip(option.first);
  const secondRoute = routeForTrip(option.second);
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={[s.transfer, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
      <View style={s.transferLeg}>
        {firstRoute ? <View style={[s.routeDot, { backgroundColor: routeColor(firstRoute, colors) }]} /> : null}
        <Text style={[s.replacementTitle, { color: colors.ink }]}>
          {option.first.number} · {fmtTime(option.first.depart)} → {stationName(option.via, i18n.language)} {fmtTime(option.first.arrive)}
        </Text>
      </View>
      <Text style={[s.transferSlack, { color: option.slackMin < 8 ? colors.warning : colors.success }]}>
        {t('transferSafe')} · {option.slackMin} min
      </Text>
      <View style={s.transferLeg}>
        {secondRoute ? <View style={[s.routeDot, { backgroundColor: routeColor(secondRoute, colors) }]} /> : null}
        <Text style={[s.replacementTitle, { color: colors.ink }]}>
          {option.second.number} · {fmtTime(option.second.depart)} → {stationName(option.second.to, i18n.language)} {fmtTime(option.second.arrive)}
        </Text>
      </View>
    </Pressable>
  );
}

const fmtTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export default function Results() {
  const router = useRouter();
  const p = useLocalSearchParams<{ from: string; to: string; day?: string }>();
  const [d, setD] = useState(Number(p.day ?? 0));
  const { t, i18n } = useTranslation();
  const [sort, setSort] = useState<'time' | 'duration'>('time');
  const [filterOpen, setFilterOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [types, setTypes] = useState<TrainType[]>([]);
  const [statuses, setStatuses] = useState<Status[]>([]);
  const colors = useColors();
  const largeText = useTracked((state) => state.settings.largeText);
  const feed = useTracked((state) => state.feed);
  const { now } = useNow();
  const openTrip = useCallback((trip: { id: string }) => router.push(`/trip/${trip.id}`), [router]);
  const selectedDate = serviceDateKey(d, now);
  const nowMin = d === 0 ? now.getHours() * 60 + now.getMinutes() : 0;
  const usesPublishedTimetable = isPublishedBgStation(p.from) && isPublishedBgStation(p.to) && p.from !== p.to;
  const usesBgVozNetwork = bgVozNetworkPath(p.from, p.to) !== undefined;
  const timetableValid = usesPublishedTimetable && isPublishedBgTimetableValid(d, now);
  const timetableInfo = getPublishedTimetableInfo(selectedDate) ?? getCurrentPublishedTimetableInfo();
  const { data: loaded, isLoading, isError, refetch } = useQuery({ queryKey: ['search', p.from, p.to, selectedDate, TIMETABLE_VERSION], queryFn: () => trainApi.search(p.from, p.to, d) });
  const visibleLoaded = usesPublishedTimetable ? filterExpiredTimetableTrips(loaded ?? [], d, now) : (loaded ?? []);
  const enriched = useMemo(() => applyLive(visibleLoaded, feed.updates), [visibleLoaded, feed.updates]);
  const availableTypes = useMemo<TrainType[]>(() => {
    const present = new Set((loaded ?? []).map((trip) => trip.type));
    return ACTIVE_BUNDLE_TRAIN_TYPES.filter((type) => present.size === 0 || present.has(type));
  }, [loaded]);
  const effectiveTypes = useMemo(() => types.filter((type) => availableTypes.includes(type)), [types, availableTypes]);
  const trips = useMemo(() => filterTrips(enriched, { types: effectiveTypes, statuses, sort }), [enriched, sort, effectiveTypes, statuses]);
  const cancelled = useMemo(() => trips.filter((trip) => trip.status === 'cancelled'), [trips]);
  const hasViableDirectTrip = enriched.some((trip) => trip.status !== 'cancelled');
  const transferOptions = useMemo(
    () => (timetableValid && !hasViableDirectTrip ? findPublishedTransferOptions(p.from, p.to, d, 5, nowMin, 5, now) : []),
    [timetableValid, hasViableDirectTrip, p.from, p.to, d, nowMin, selectedDate],
  );
  const timetableNote = usesPublishedTimetable
    ? timetableValid
      ? t(timetableInfo.previous ? 'previousScheduleNote' : 'publishedScheduleNote')
      : t('publishedScheduleExpired', { from: timetableInfo.validFrom, to: timetableInfo.validTo })
    : usesBgVozNetwork
      ? t('bgBranchScheduleUnavailable')
      : t('scheduleNotLoaded');
  const infoRows: InfoRow[] = [
    { text: timetableNote, tone: usesPublishedTimetable && (!timetableValid || timetableInfo.provisional) ? 'warning' : 'muted' },
    ...(usesPublishedTimetable && timetableValid
      ? [{ text: t('timetableValidity', { version: timetableInfo.version, from: timetableInfo.validFrom, to: timetableInfo.validTo }), tone: 'muted' as const }]
      : []),
    { text: !hasServer() ? t('liveNeedsServer') : feed.available ? t('liveConfigured') : t('liveFeedUnavailable'), tone: hasServer() && feed.available ? ('success' as const) : ('warning' as const) },
  ];
  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <OfflineBanner />
        <View style={s.head}>
          <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={t('back')} style={s.back}>
            <Feather name="chevron-left" size={24} color={colors.ink} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[s.title, { color: colors.ink, fontSize: fontSize(18, largeText) }]}>
              {stationName(stationById(p.from), i18n.language)} → {stationName(stationById(p.to), i18n.language)}
            </Text>
            <Text style={[s.sub, { color: colors.muted }]}>{dayInfo(d, i18n.language).label}</Text>
          </View>
          <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
        </View>
        <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.stripScroll} contentContainerStyle={s.strip}>
          {Array.from({ length: 30 }, (_, o) => (
            <Pressable
              key={o}
              accessibilityRole="button"
              accessibilityState={{ selected: d === o }}
              onPress={() => setD(o)}
              style={[s.day, { backgroundColor: colors.surface }, d === o && { backgroundColor: colors.ink }]}
            >
              <Text style={[s.dow, { color: colors.muted }, d === o && { color: colors.bg }]}>{dayInfo(o, i18n.language).dow}</Text>
              <Text style={[s.dom, { color: colors.ink }, d === o && { color: colors.bg }]}>{dayInfo(o, i18n.language).dom}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <View style={s.sort}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: sort === 'time' }} onPress={() => setSort('time')}>
            <Text style={[s.sortText, { color: colors.ink }]}>{t('sortTime')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: sort === 'duration' }} onPress={() => setSort('duration')}>
            <Text style={[s.sortText, { color: colors.ink }]}>{t('sortDuration')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setFilterOpen(true)}>
            <Text style={[s.sortText, { color: colors.accent }]}>
              {t('filters')}
              {types.length + statuses.length ? ` · ${types.length + statuses.length}` : ''}
            </Text>
          </Pressable>
        </View>
        {isError && loaded && (!usesPublishedTimetable || timetableValid) && (
          <Text style={[s.offline, { color: colors.warning }]}>
            {t('noConnection')} · {t('savedDataShown')}
          </Text>
        )}
        <FlashList
          data={trips}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ padding: 24, gap: 12 }}
          ListHeaderComponent={
            cancelled.length || transferOptions.length ? (
              <View style={{ gap: 10, marginBottom: 8 }}>
                {cancelled.map((cancelledTrip) => {
                  const alternative = buildAlternative(enriched, cancelledTrip, groundMinutesBetween(cancelledTrip.from.id, cancelledTrip.to.id), nowMin);
                  const ground = <Text style={[s.altText, { color: colors.ink }]}>{t('groundAlternative', { minutes: alternative.ground.minutes })}</Text>;
                  const next = alternative.nextTrain ? (
                    <Pressable accessibilityRole="button" onPress={() => router.push(`/trip/${alternative.nextTrain?.id}`)} style={[s.altLink, { backgroundColor: colors.soft }]}>
                      <Text style={[s.altText, { color: colors.ink }]}>
                        {t('nextTrain')} · {alternative.nextTrain.number} · {dayInfo(alternative.nextTrain.dayOffset, i18n.language).label} · {fmtTime(alternative.nextTrain.depart)}
                      </Text>
                    </Pressable>
                  ) : (
                    <Text style={[s.altText, { color: colors.muted }]}>{t('noReplacement')}</Text>
                  );
                  return (
                    <View key={`alt-${cancelledTrip.id}`} style={[s.replacement, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
                      <Text style={[s.replacementTitle, { color: colors.accent }]}>
                        {t('replacementTitle')} · {cancelledTrip.number}
                      </Text>
                      {alternative.ground.groundFirst ? (
                        <>
                          {ground}
                          {next}
                        </>
                      ) : (
                        <>
                          {next}
                          {ground}
                        </>
                      )}
                      <Text style={[s.note, { color: colors.muted }]}>{t('groundEstimateNote')}</Text>
                    </View>
                  );
                })}
                {transferOptions.map((option) => (
                  <TransferOptionCard
                    key={`${option.first.id}-${option.second.id}`}
                    option={option}
                    onPress={() => router.push({ pathname: '/trip/[id]', params: { id: option.first.id, connection: option.second.id } })}
                  />
                ))}
              </View>
            ) : null
          }
          ListEmptyComponent={
            usesPublishedTimetable && !timetableValid ? null : isLoading ? (
              <Text style={[s.note, { color: colors.muted }]}>{t('loading')}</Text>
            ) : isError ? (
              <Pressable accessibilityRole="button" onPress={() => void refetch()}>
                <Text style={[s.note, { color: colors.accent }]}>{t('retry')}</Text>
              </Pressable>
            ) : (
              <Text style={[s.note, { color: colors.muted }]}>
                {usesPublishedTimetable ? (transferOptions.length ? t('connectionsShown') : t('noTrains')) : usesBgVozNetwork ? t('bgBranchScheduleUnavailable') : t('scheduleNotLoaded')}
              </Text>
            )
          }
          renderItem={({ item }) => <TripCard trip={item} onPress={openTrip} />}
        />
        <Modal visible={filterOpen} transparent animationType="slide" onRequestClose={() => setFilterOpen(false)}>
          <View style={s.sheetBackdrop}>
            <View style={[s.sheet, { backgroundColor: colors.surface }]}>
              <View style={s.sheetHead}>
                <Text style={[s.sheetTitle, { color: colors.ink }]}>{t('filters')}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={t('close')} onPress={() => setFilterOpen(false)} style={s.close}>
                  <Feather name="x" size={22} color={colors.ink} />
                </Pressable>
              </View>
              <Text style={[s.filterLabel, { color: colors.muted }]}>{t('trainType')}</Text>
              {availableTypes.map((type) => (
                <Pressable
                  key={type}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: effectiveTypes.includes(type) }}
                  onPress={() => setTypes((prev) => (prev.includes(type) ? prev.filter((x) => x !== type) : [...prev, type]))}
                  style={s.filterRow}
                >
                  <Text style={[s.filterText, { color: colors.ink }]}>{type}</Text>
                  <Text style={{ color: colors.ink }}>{types.includes(type) ? '✓' : '○'}</Text>
                </Pressable>
              ))}
              <Text style={[s.filterLabel, { color: colors.muted }]}>{t('status')}</Text>
              {(
                [
                  { id: 'scheduled', label: t('scheduled') },
                  { id: 'onTime', label: t('onTime') },
                  { id: 'delayed', label: t('late') },
                  { id: 'cancelled', label: t('cancelled') },
                ] as const
              ).map(({ id, label }) => (
                <Pressable
                  key={id}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: statuses.includes(id) }}
                  onPress={() => setStatuses((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
                  style={s.filterRow}
                >
                  <Text style={[s.filterText, { color: colors.ink }]}>{label}</Text>
                  <Text style={{ color: colors.ink }}>{statuses.includes(id) ? '✓' : '○'}</Text>
                </Pressable>
              ))}
              <View style={s.sheetActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setTypes([]);
                    setStatuses([]);
                  }}
                  style={s.reset}
                >
                  <Text style={{ color: colors.ink }}>{t('clear')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => setFilterOpen(false)} style={[s.apply, { backgroundColor: colors.accent }]}>
                  <Text style={s.applyText}>{t('showTrains', { count: trips.length })}</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  back: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '700', color: c.ink, fontFamily: 'SpaceGrotesk_700Bold' },
  sub: { fontSize: 13, color: c.muted },
  stripScroll: { flexGrow: 0, flexShrink: 0 },
  strip: { flexDirection: 'row', gap: 6, paddingHorizontal: 24, paddingTop: 20 },
  day: { width: 60, height: 72, borderRadius: 16, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
  dow: { fontSize: 12, color: c.muted },
  dom: { fontSize: 22, fontWeight: '700', color: c.ink, fontFamily: 'SpaceGrotesk_700Bold' },
  sort: { flexDirection: 'row', justifyContent: 'space-around', paddingTop: 12 },
  sortText: { color: c.ink, fontSize: 14, padding: 8 },
  note: { color: c.muted, textAlign: 'center', padding: 12, fontSize: 12 },
  offline: { color: c.warning, textAlign: 'center', paddingVertical: 6, fontSize: 13, fontWeight: '600' },
  replacement: { borderWidth: 1, borderRadius: 18, padding: 14, gap: 8 },
  replacementTitle: { fontSize: 15, fontWeight: '700' },
  altText: { fontSize: 14, fontWeight: '600' },
  altLink: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, justifyContent: 'center' },
  transfer: { borderWidth: 1, borderRadius: 18, padding: 14, gap: 7 },
  transferLeg: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  routeDot: { width: 8, height: 8, borderRadius: 4 },
  transferSlack: { fontSize: 12, fontWeight: '700' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000066' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24 },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { fontSize: 22, fontWeight: '700' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  filterLabel: { marginTop: 10, marginBottom: 4, fontSize: 13, fontWeight: '600' },
  filterRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  filterText: { fontSize: 15 },
  sheetActions: { flexDirection: 'row', gap: 12, marginTop: 12 },
  reset: { flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', backgroundColor: c.soft, borderRadius: 14 },
  apply: { flex: 2, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 14 },
  applyText: { color: '#fff', fontWeight: '600' },
});
