import React, { useCallback, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../src/typography';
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
  isPublishedBgStation,
  isPublishedBgTimetableValid,
  serviceDateKey,
  stationById,
  stationName,
  TrainType,
  Status,
} from '../src/data';
import { InfoButton, InfoSheet, OfflineBanner, SegmentedControl, TripCard, type InfoRow } from '../src/ui';
import { useQuery } from '@tanstack/react-query';
import { hasServer, trainApi } from '../src/api';
import { useTranslation } from 'react-i18next';
import { useTracked } from '../src/store';
import { useNow } from '../src/useNow';
import { ScreenMotion } from '../src/motion';
import { applyLive } from '../src/live';

const ItemSeparator = () => <View style={s.sep} />;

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
  const activeFilterCount = effectiveTypes.length + statuses.length;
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
        <View style={s.controls}>
          <SegmentedControl
            options={[
              { id: 'time', label: t('sortTime') },
              { id: 'duration', label: t('sortDuration') },
            ]}
            value={sort}
            onChange={setSort}
            style={s.sortControl}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('filters')}
            onPress={() => setFilterOpen(true)}
            style={[s.filterButton, { backgroundColor: activeFilterCount ? colors.ink : colors.surface }]}
          >
            <Feather name="sliders" size={15} color={activeFilterCount ? colors.bg : colors.ink} accessibilityHidden />
            <Text style={[s.filterT, { color: activeFilterCount ? colors.bg : colors.ink }]}>{t('filters')}</Text>
            {activeFilterCount ? (
              <View style={s.filterCount}>
                <Text style={s.filterCountT}>{activeFilterCount}</Text>
              </View>
            ) : null}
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
          contentContainerStyle={{ padding: 24, paddingBottom: 40 }}
          ItemSeparatorComponent={ItemSeparator}
          ListEmptyComponent={
            usesPublishedTimetable && !timetableValid ? null : isLoading ? (
              <Text style={[s.note, { color: colors.muted }]}>{t('loading')}</Text>
            ) : isError ? (
              <Pressable accessibilityRole="button" onPress={() => void refetch()}>
                <Text style={[s.note, { color: colors.accent }]}>{t('retry')}</Text>
              </Pressable>
            ) : (
              <Text style={[s.note, { color: colors.muted }]}>{usesPublishedTimetable ? t('noTrains') : usesBgVozNetwork ? t('bgBranchScheduleUnavailable') : t('scheduleNotLoaded')}</Text>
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
              <View style={s.filterChips}>
                {availableTypes.map((type) => {
                  const on = effectiveTypes.includes(type);
                  return (
                    <Pressable
                      key={type}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() => setTypes((prev) => (prev.includes(type) ? prev.filter((x) => x !== type) : [...prev, type]))}
                      style={[s.filterChip, { backgroundColor: on ? colors.ink : colors.soft }]}
                    >
                      <Text style={[s.filterChipT, { color: on ? colors.bg : colors.ink, fontSize: fontSize(14, largeText) }]}>{type}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={[s.filterLabel, { color: colors.muted }]}>{t('status')}</Text>
              <View style={s.filterChips}>
                {(
                  [
                    { id: 'scheduled', label: t('scheduled') },
                    { id: 'onTime', label: t('onTime') },
                    { id: 'delayed', label: t('late') },
                    { id: 'cancelled', label: t('cancelled') },
                  ] as const
                ).map(({ id, label }) => {
                  const on = statuses.includes(id);
                  return (
                    <Pressable
                      key={id}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      onPress={() => setStatuses((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
                      style={[s.filterChip, { backgroundColor: on ? colors.ink : colors.soft }]}
                    >
                      <Text style={[s.filterChipT, { color: on ? colors.bg : colors.ink, fontSize: fontSize(14, largeText) }]}>{label}</Text>
                    </Pressable>
                  );
                })}
              </View>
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
  title: { fontSize: 18, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  sub: { fontSize: 13, color: c.muted },
  stripScroll: { flexGrow: 0, flexShrink: 0 },
  strip: { flexDirection: 'row', gap: 6, paddingHorizontal: 24, paddingTop: 20 },
  day: { width: 60, height: 72, borderRadius: 16, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' },
  dow: { fontSize: 12, color: c.muted },
  dom: { fontSize: 22, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  sep: { height: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 24, paddingTop: 14 },
  sortControl: { flex: 1 },
  filterButton: { minHeight: 44, borderRadius: 15, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 },
  filterT: { fontSize: 13, fontWeight: '600' },
  filterCount: { minWidth: 18, height: 18, borderRadius: 9, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  filterCountT: { color: '#fff', fontSize: 11, fontWeight: '700' },
  note: { color: c.muted, textAlign: 'center', padding: 12, fontSize: 13 },
  offline: { color: c.warning, textAlign: 'center', paddingVertical: 6, paddingHorizontal: 24, fontSize: 13, fontWeight: '600' },
  sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000066' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 32 },
  sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { fontSize: 22, fontWeight: '700', fontFamily: 'Unbounded_700Bold' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  filterLabel: { marginTop: 14, marginBottom: 8, fontSize: 13, fontWeight: '600' },
  filterChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  filterChip: { minHeight: 40, borderRadius: 20, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  filterChipT: { fontSize: 14, fontWeight: '600' },
  sheetActions: { flexDirection: 'row', gap: 12, marginTop: 18 },
  reset: { flex: 1, minHeight: 48, justifyContent: 'center', alignItems: 'center', backgroundColor: c.soft, borderRadius: 14 },
  apply: { flex: 2, minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 14 },
  applyText: { color: '#fff', fontWeight: '700' },
});
