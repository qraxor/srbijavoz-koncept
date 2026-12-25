import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useNetworkState } from 'expo-network';
import { useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { c, fontSize, useColors } from '../src/theme';
import { hasServer } from '../src/api';
import { useTracked } from '../src/store';
import { refreshTimetableOnReconnect } from '../src/offline';
import { ScreenMotion } from '../src/motion';
import { OfflineBanner, formatSyncTime } from '../src/ui';

export default function DiagnosticsScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const network = useNetworkState();
  const largeText = useTracked((state) => state.settings.largeText);
  const feed = useTracked((state) => state.feed);
  const timetable = useTracked((state) => state.timetable);
  const tracked = useTracked((state) => state.tracked);
  const watched = useTracked((state) => state.watched);
  const recent = useTracked((state) => state.recent);
  const recentStations = useTracked((state) => state.recentStations);
  const reliability = useTracked((state) => state.reliability);
  const savedRoutes = useTracked((state) => state.savedRoutes);
  const lastSyncedAt = useTracked((state) => state.lastSyncedAt);
  const offlineRefreshPending = useTracked((state) => state.offlineRefreshPending);
  const requestOfflineRefresh = useTracked((state) => state.requestOfflineRefresh);
  const setLastSyncedAt = useTracked((state) => state.setLastSyncedAt);
  const [refreshing, setRefreshing] = useState(false);

  const offline = network.isConnected === false || network.isInternetReachable === false;
  const lastFetch = formatSyncTime(feed.fetchedAt, i18n.language);
  const updatedAt = formatSyncTime(timetable.updatedAt, i18n.language);
  const lastUpdate = formatSyncTime(lastSyncedAt ?? timetable.updatedAt ?? feed.fetchedAt, i18n.language);
  const observations = Object.values(reliability).reduce((total, entries) => total + entries.length, 0);
  const timetableSource = timetable.source === 'server' ? t('diagTimetableSourceServer') : t('diagTimetableSourceBundled');

  const refresh = async (): Promise<void> => {
    if (offline) {
      requestOfflineRefresh();
      return;
    }
    setRefreshing(true);
    try {
      const updated = await refreshTimetableOnReconnect();
      if (updated) {
        await queryClient.invalidateQueries({ queryKey: ['search'] });
        await queryClient.invalidateQueries({ queryKey: ['board'] });
      }
      await queryClient.invalidateQueries();
      if (hasServer()) setLastSyncedAt(Date.now());
    } finally {
      setRefreshing(false);
    }
  };
  const refreshLabel = offlineRefreshPending && offline ? t('offlineRefreshQueued') : offline ? t('offlineRefreshWhenOnline') : t('diagRefresh');

  const rows: Array<{ label: string; value: string; hint?: string }> = [
    { label: t('diagAppVersion'), value: Constants.expoConfig?.version ?? '—' },
    { label: t('diagPlatform'), value: `${Platform.OS}${Platform.Version !== undefined ? ` ${Platform.Version}` : ''}` },
    { label: t('diagNetwork'), value: offline ? t('diagOffline') : t('diagOnline') },
    { label: t('diagServer'), value: hasServer() ? t('diagServerConfigured') : t('diagServerNotConfigured') },
    { label: t('diagLiveFeed'), value: feed.available ? t('diagLiveAvailable') : t('diagLiveUnavailable') },
    { label: t('diagUpdates'), value: String(feed.updates.length) },
    { label: t('diagLastFetch'), value: lastFetch ?? t('diagNever') },
    { label: t('offlineLastUpdate'), value: lastUpdate ?? t('offlineNeverUpdated') },
    {
      label: t('diagTimetable'),
      value: timetableSource,
      hint: `${t('timetableValidity', { version: timetable.version, from: timetable.validFrom, to: timetable.validTo })}${updatedAt ? ` · ${t('diagTimetableUpdated')}: ${updatedAt}` : ''}`,
    },
    { label: t('savedRoutes'), value: String(savedRoutes.length) },
    { label: t('diagTracked'), value: String(tracked.length) },
    { label: t('diagWatched'), value: String(watched.length) },
    { label: t('diagRecentRoutes'), value: String(recent.length) },
    { label: t('diagRecentStations'), value: String(recentStations.length) },
    { label: t('diagReliability'), value: String(observations) },
  ];

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={s.container}>
          <View style={s.head}>
            <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => router.back()} style={[s.back, { backgroundColor: colors.surface }]}>
              <Feather name="chevron-left" size={24} color={colors.ink} />
            </Pressable>
            <Text style={[s.title, { color: colors.ink, fontSize: fontSize(24, largeText) }]}>{t('diagnostics')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('diagRefresh')} disabled={refreshing} onPress={() => void refresh()} style={[s.back, { backgroundColor: colors.surface }]}>
              {refreshing ? <ActivityIndicator color={colors.ink} /> : <Feather name="refresh-cw" size={18} color={colors.ink} />}
            </Pressable>
          </View>
          <View style={[s.card, { backgroundColor: colors.surface }]}>
            {rows.map((row, index) => (
              <View key={row.label} style={[s.row, index > 0 && { borderTopColor: colors.divider, borderTopWidth: 1 }]}>
                <Text style={[s.label, { color: colors.muted, fontSize: fontSize(13, largeText) }]}>{row.label}</Text>
                <Text style={[s.value, { color: colors.ink, fontSize: fontSize(14, largeText) }]}>{row.value}</Text>
                {row.hint ? <Text style={[s.hint, { color: colors.muted }]}>{row.hint}</Text> : null}
              </View>
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            disabled={refreshing || (offline && offlineRefreshPending)}
            onPress={() => void refresh()}
            style={[s.refresh, { backgroundColor: colors.soft, opacity: refreshing || (offline && offlineRefreshPending) ? 0.7 : 1 }]}
          >
            <Feather name="refresh-cw" size={16} color={colors.ink} accessibilityHidden />
            <Text style={[s.refreshText, { color: colors.ink }]}>{refreshLabel}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  container: { padding: 24, paddingBottom: 40, gap: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 24, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  card: { borderRadius: 18, paddingHorizontal: 16 },
  row: { paddingVertical: 12, gap: 2 },
  label: { fontSize: 13, fontWeight: '600', color: c.muted },
  value: { fontSize: 14, fontWeight: '600', color: c.ink },
  hint: { fontSize: 12, lineHeight: 17 },
  refresh: { minHeight: 48, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  refreshText: { fontSize: 15, fontWeight: '600', color: c.ink },
});
