import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../src/typography';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { c, useColors } from '../../src/theme';
import { Trip, getPublishedTimetableInfo, isPublishedBgStation, serviceDateKey, tripFromId } from '../../src/data';
import { InfoButton, InfoSheet, OfflineBanner, TripCard, type InfoRow } from '../../src/ui';
import { useTracked } from '../../src/store';
import { useTranslation } from 'react-i18next';
import { ScreenMotion } from '../../src/motion';
import { useNow } from '../../src/useNow';

const TrackedSeparator = () => <View style={s.sep} />;

export default function Tracked() {
  const router = useRouter();
  const ids = useTracked((s) => s.tracked);
  const timetable = useTracked((s) => s.timetable);
  const colors = useColors();
  const { t } = useTranslation();
  const [infoOpen, setInfoOpen] = useState(false);
  const { now } = useNow();
  const openTrip = useCallback((trip: Trip) => router.push(`/trip/${trip.id}`), [router]);
  const trips = ids.map((tripId) => tripFromId(tripId, now)).filter((t): t is Trip => !!t && t.dayOffset >= 0);
  const expiredTrackedServiceDate = ids.flatMap((tripId) => {
    const [fromId, toId, dayPart] = tripId.split('~');
    if (!fromId || !toId || !isPublishedBgStation(fromId) || !isPublishedBgStation(toId) || !/^\d+$/.test(dayPart ?? '')) return [];
    const dayOffset = Number(dayPart);
    if (!Number.isSafeInteger(dayOffset)) return [];
    const serviceDate = serviceDateKey(dayOffset, now);
    return getPublishedTimetableInfo(serviceDate) ? [] : [serviceDate];
  })[0];
  const expiredScheduleMessage = expiredTrackedServiceDate ? t('publishedScheduleExpired', { from: timetable.validFrom, to: timetable.validTo }) : null;
  const infoRows: InfoRow[] = [
    { text: t('timetableValidity', { version: timetable.version, from: timetable.validFrom, to: timetable.validTo }), tone: 'muted' },
    { text: t('disclaimer'), tone: 'muted' },
  ];
  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <View style={s.head}>
          <Text style={[s.h1, { color: colors.ink }]}>{t('tracked')}</Text>
          <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
        </View>
        <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
        <FlashList
          data={trips}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ padding: 24, paddingBottom: 40 }}
          ItemSeparatorComponent={TrackedSeparator}
          ListHeaderComponent={expiredScheduleMessage && trips.length > 0 ? <Text style={[s.note, { color: colors.warning }]}>{expiredScheduleMessage}</Text> : null}
          ListEmptyComponent={
            <View style={s.emptyWrap}>
              <View style={[s.emptyIcon, { backgroundColor: colors.soft }]}>
                <Feather name="bookmark" size={22} color={colors.ink} accessibilityHidden />
              </View>
              <Text style={[s.empty, { color: expiredScheduleMessage ? colors.warning : colors.muted }]}>{expiredScheduleMessage ?? t('trackingEmpty')}</Text>
              <Pressable accessibilityRole="button" onPress={() => router.push('/')} style={[s.button, { backgroundColor: colors.accent }]}>
                <Feather name="search" size={16} color="#fff" accessibilityHidden />
                <Text style={s.buttonText}>{t('find')}</Text>
              </Pressable>
            </View>
          }
          renderItem={({ item }) => <TripCard trip={item} onPress={openTrip} />}
        />
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 24, paddingTop: 16 },
  h1: { fontSize: 32, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  sep: { height: 10 },
  emptyWrap: { alignItems: 'center', paddingTop: 24 },
  emptyIcon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  empty: { color: c.muted, textAlign: 'center', fontSize: 14, lineHeight: 21 },
  note: { color: c.muted, fontSize: 12, textAlign: 'center', marginBottom: 10 },
  button: { marginTop: 16, minHeight: 48, paddingHorizontal: 22, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 15 },
});
