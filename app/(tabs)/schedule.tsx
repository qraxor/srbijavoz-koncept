import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View, RefreshControl } from 'react-native';
import { Text } from '../../src/typography';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { c, fontSize, r, useColors } from '../../src/theme';
import {
  TIMETABLE_VERSION,
  fmt,
  getCurrentPublishedTimetableInfo,
  getPublishedTimetableInfo,
  isBgVozStation,
  isCurrentTimetableStation,
  isPublishedBgStation,
  isPublishedBgTimetableValid,
  serviceDateKey,
  stationById,
  stationName,
} from '../../src/data';
import { InfoButton, InfoSheet, OfflineBanner, SegmentedControl, StationField, StatusBadge, type InfoRow } from '../../src/ui';
import { useQuery } from '@tanstack/react-query';
import { hasServer, trainApi } from '../../src/api';
import { useTranslation } from 'react-i18next';
import { useTracked } from '../../src/store';
import { applyLive } from '../../src/live';
import { locateNearestStation } from '../../src/station-location';
import { ScreenMotion } from '../../src/motion';
import { routeColor, routeForTrip } from '../../src/routes';

const RowSeparator = () => <View style={s.sep} />;

export default function Schedule() {
  const router = useRouter();
  const st = useTracked((state) => state.schedule.stationId);
  const arrivals = useTracked((state) => state.schedule.arrivals);
  const setSchedule = useTracked((state) => state.setSchedule);
  const recentStations = useTracked((state) => state.recentStations);
  const addRecentStation = useTracked((state) => state.addRecentStation);
  const { t, i18n } = useTranslation();
  const [infoOpen, setInfoOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const colors = useColors();
  const largeText = useTracked((state) => state.settings.largeText);
  const feed = useTracked((state) => state.feed);
  const updates = feed.updates;
  const liveStatusText = !hasServer() ? t('liveNeedsServer') : feed.available ? t('liveConfigured') : t('liveFeedUnavailable');
  const serviceDate = serviceDateKey(0);
  const timetableInfo = getPublishedTimetableInfo(serviceDate) ?? getCurrentPublishedTimetableInfo();
  const {
    data = [],
    refetch,
    isRefetching,
  } = useQuery({ queryKey: ['board', st, arrivals, serviceDate, TIMETABLE_VERSION], queryFn: () => trainApi.departures(st, arrivals), refetchInterval: 30_000 });
  const timetableValid = isPublishedBgStation(st) && isPublishedBgTimetableValid(0);
  const list = timetableValid ? applyLive(data, updates) : [];
  const timetableLabel = isPublishedBgStation(st)
    ? t(timetableInfo.previous ? 'previousTimetable' : 'publishedTimetable')
    : isBgVozStation(st)
      ? t('bgBranchScheduleUnavailable')
      : t('scheduleNotLoaded');
  const infoRows: InfoRow[] = [
    { text: timetableLabel, tone: timetableInfo.provisional ? 'warning' : 'muted' },
    ...(isPublishedBgStation(st)
      ? [
          {
            text: timetableValid
              ? t('timetableValidity', { version: timetableInfo.version, from: timetableInfo.validFrom, to: timetableInfo.validTo })
              : t('publishedScheduleExpired', { from: timetableInfo.validFrom, to: timetableInfo.validTo }),
            tone: timetableValid ? ('muted' as const) : ('warning' as const),
          },
        ]
      : []),
    ...(isPublishedBgStation(st) && timetableValid ? [{ text: t(timetableInfo.previous ? 'previousScheduleNote' : 'publishedScheduleNote'), tone: 'warning' as const }] : []),
    { text: liveStatusText, tone: hasServer() && feed.available ? ('success' as const) : ('warning' as const) },
  ];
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
      addRecentStation(result.station.id);
      setSchedule({ stationId: result.station.id });
      if (!result.precise) Alert.alert(t('locationApproximateTitle'), t('locationApproximateBody'));
    } finally {
      setLocating(false);
    }
  };
  const recentSuggestions = recentStations.filter((id) => id !== st && isCurrentTimetableStation(id)).slice(0, 4);
  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <View style={s.head}>
          <Text style={[s.h1, { color: colors.ink }]}>{t('schedule')}</Text>
          <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
        </View>
        <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
        <View style={[s.pick, { backgroundColor: colors.surface }]}>
          <StationField label={t('station')} value={st} onChange={(stationId) => setSchedule({ stationId })} accent />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chipsScroll} contentContainerStyle={s.chips}>
          <Pressable accessibilityRole="button" disabled={locating} onPress={() => void locate()} style={[s.chip, { backgroundColor: colors.soft }]}>
            <Feather name="crosshair" size={14} color={colors.ink} />
            <Text style={[s.chipT, { color: colors.ink }]}>{locating ? t('findingLocation') : t('nearestStation')}</Text>
          </Pressable>
          {recentSuggestions.map((stationId) => (
            <Pressable
              key={stationId}
              accessibilityRole="button"
              onPress={() => {
                addRecentStation(stationId);
                setSchedule({ stationId });
              }}
              style={[s.chip, { backgroundColor: colors.soft }]}
            >
              <Text style={[s.chipT, { color: colors.ink }]}>{stationName(stationById(stationId), i18n.language)}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <SegmentedControl
          options={[
            { id: 'departures', label: t('departures') },
            { id: 'arrivals', label: t('arrivals') },
          ]}
          value={arrivals ? 'arrivals' : 'departures'}
          onChange={(mode) => setSchedule({ arrivals: mode === 'arrivals' })}
          style={s.modes}
        />
        <FlashList
          data={list}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ padding: 24, paddingBottom: 40 }}
          ItemSeparatorComponent={RowSeparator}
          ListEmptyComponent={
            isPublishedBgStation(st) && !timetableValid ? null : (
              <Text style={[s.empty, { color: colors.muted }]}>{isBgVozStation(st) && !isPublishedBgStation(st) ? t('bgBranchScheduleUnavailable') : t('noDepartures')}</Text>
            )
          }
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}
          renderItem={({ item }) => {
            const route = routeForTrip(item);
            const routeTint = route ? routeColor(route, colors) : undefined;
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push(`/trip/${item.id}`)}
                style={[
                  s.row,
                  {
                    backgroundColor: colors.surface,
                    borderLeftWidth: routeTint || item.status === 'cancelled' ? 4 : 0,
                    borderLeftColor: item.status === 'cancelled' ? colors.accent : (routeTint ?? colors.accent),
                  },
                ]}
              >
                <Text numberOfLines={1} style={[s.time, { color: colors.ink, fontSize: fontSize(22, largeText) }]}>
                  {fmt(arrivals ? item.arrive : item.depart)}
                </Text>
                <View style={{ flex: 1, gap: 1 }}>
                  <View style={s.destRow}>
                    {routeTint ? <View style={[s.routeDot, { backgroundColor: routeTint }]} /> : null}
                    <Text style={[s.dest, { color: colors.ink, fontSize: fontSize(16, largeText) }]}>{arrivals ? item.from.name : item.to.name}</Text>
                  </View>
                  <View style={s.metaRow}>
                    <Text style={[s.sub, { color: colors.muted, fontSize: fontSize(12, largeText) }]}>
                      {item.type} {item.number}
                      {item.platform ? ` · ${t('platform', { number: item.platform })}` : ''}
                    </Text>
                    <StatusBadge trip={item} />
                  </View>
                  {item.source === 'feed' ? <Text style={[s.live, { color: colors.success }]}>{t('sourceFeed', { time: item.sourceTime ?? '' })}</Text> : null}
                  {item.live?.reason ? <Text style={[s.sub, { color: item.status === 'cancelled' ? colors.accent : colors.muted }]}>{item.live.reason}</Text> : null}
                </View>
              </Pressable>
            );
          }}
        />
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 24, paddingTop: 16 },
  h1: { fontSize: 32, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  pick: { marginHorizontal: 24, marginTop: 12, backgroundColor: c.surface, borderRadius: r.card, paddingHorizontal: 12 },
  chipsScroll: { flexGrow: 0, marginTop: 10 },
  chips: { paddingHorizontal: 24, gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, borderRadius: r.pill, paddingHorizontal: 14 },
  chipT: { fontSize: 13, fontWeight: '600' },
  sep: { height: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: c.surface, borderRadius: 18, paddingVertical: 13, paddingHorizontal: 16, minHeight: 68 },
  time: { fontSize: 22, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold', flexShrink: 0 },
  live: { fontSize: 11, fontWeight: '600' },
  destRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  routeDot: { width: 8, height: 8, borderRadius: 4 },
  dest: { fontSize: 16, fontWeight: '600', color: c.ink, flexShrink: 1 },
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2, marginTop: 2 },
  sub: { fontSize: 12, color: c.muted },
  empty: { color: c.muted, textAlign: 'center', marginTop: 32 },
  modes: { marginHorizontal: 24, marginTop: 12 },
});
