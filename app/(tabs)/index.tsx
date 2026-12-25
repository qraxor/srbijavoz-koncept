import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { c, fontSize, r, useColors } from '../../src/theme';
import { BG_VOZ_ROUTES, dayInfo, stationById, stationName } from '../../src/data';
import { InfoButton, InfoSheet, OfflineBanner, OfflineDataCard, StationField, type InfoRow } from '../../src/ui';
import { useTracked } from '../../src/store';
import { savedRouteLabel } from '../../src/saved-routes';
import { useTranslation } from 'react-i18next';
import { ScreenMotion } from '../../src/motion';

const ROUTES: Array<[string, string]> = [
  ['beograd', 'batajnica'],
  ['beograd', 'ovca'],
  ['beograd', 'resnik'],
  ['zemun', 'lazarevac'],
];

export default function Home() {
  const router = useRouter();
  const from = useTracked((s) => s.search.from);
  const to = useTracked((s) => s.search.to);
  const day = useTracked((s) => s.search.day);
  const setSearch = useTracked((s) => s.setSearch);
  const setFrom = (value: string) => setSearch({ from: value });
  const setTo = (value: string) => setSearch({ to: value });
  const setDay = (value: number) => setSearch({ day: value });
  const [dateOpen, setDateOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const colors = useColors();
  const largeText = useTracked((s) => s.settings.largeText);
  const recents = useTracked((s) => s.recent);
  const addRecent = useTracked((s) => s.addRecent);
  const quick = useTracked((s) => s.quick);
  const setQuick = useTracked((s) => s.setQuick);
  const savedRoutes = useTracked((s) => s.savedRoutes);
  const activeSavedRouteId = useTracked((s) => s.activeSavedRouteId);
  const setActiveSavedRoute = useTracked((s) => s.setActiveSavedRoute);
  const { t, i18n } = useTranslation();
  const same = from === to;
  const bgVozStationIds = [...new Set(BG_VOZ_ROUTES.flat())];
  const go = (f: string, t: string) => {
    setSearch({ from: f, to: t, day });
    addRecent(f, t, day);
    router.push({ pathname: '/results', params: { from: f, to: t, day: String(day) } });
  };
  const infoRows: InfoRow[] = [
    { text: t('illustrative'), tone: 'muted' },
    { text: t('bgVozSourceNote'), tone: 'warning' },
  ];

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: 40 }}>
          <View style={s.brandRow}>
            <View style={s.brand}>
              <View style={s.logo}>
                <MaterialCommunityIcons name="train" size={21} color="#fff" />
              </View>
              <Text style={[s.brandT, { color: colors.ink }]}>SrbijaVoz</Text>
            </View>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
          <Text style={[s.h1, { color: colors.ink, fontSize: fontSize(38, largeText), lineHeight: fontSize(42, largeText) }]}>{t('homeTitle')}</Text>
          <OfflineDataCard />
          <View style={[s.card, { backgroundColor: colors.surface, shadowColor: colors.ink }]}>
            <StationField label={t('from')} value={from} onChange={setFrom} />
            <View style={[s.div, { backgroundColor: colors.divider }]} />
            <StationField label={t('to')} value={to} onChange={setTo} accent />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('swapStations')}
              onPress={() => {
                setFrom(to);
                setTo(from);
              }}
              style={[s.swap, { backgroundColor: colors.soft }]}
            >
              <Feather name="repeat" size={20} color={colors.ink} />
            </Pressable>
            <View style={s.days}>
              {[0, 1, 2].map((d) => (
                <Pressable
                  key={d}
                  accessibilityRole="button"
                  accessibilityState={{ selected: day === d }}
                  onPress={() => setDay(d)}
                  style={[s.chip, { backgroundColor: colors.soft }, day === d && { backgroundColor: colors.ink }]}
                >
                  <Text style={[s.chipT, { color: day === d ? colors.bg : colors.ink }]}>{dayInfo(d, i18n.language).label}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" onPress={() => setDateOpen(true)} style={[s.chip, { backgroundColor: colors.soft }]}>
                <Text style={[s.chipT, { color: colors.ink }]}>{day > 2 ? dayInfo(day, i18n.language).label : t('otherDate')}</Text>
              </Pressable>
            </View>
            {same && <Text style={[s.err, { color: colors.accent }]}>{t('sameStations')}</Text>}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: same }}
              disabled={same}
              onPress={() => go(from, to)}
              style={[s.btn, { backgroundColor: colors.accent, opacity: same ? 0.4 : 1 }]}
            >
              <Feather name="search" size={19} color="#fff" accessibilityHidden />
              <Text style={s.btnT}>{t('find')}</Text>
            </Pressable>
          </View>
          <Text style={[s.cap, { color: colors.muted }]}>
            {t('homeChip')} / {t('workChip')}
          </Text>
          <View style={s.chips}>
            {(['home', 'work'] as const).map((kind) => {
              const saved = quick[kind];
              const title = kind === 'home' ? t('homeChip') : t('workChip');
              const routeText = saved ? `${stationName(stationById(saved.from), i18n.language)} – ${stationName(stationById(saved.to), i18n.language)}` : title;
              return (
                <Pressable
                  key={kind}
                  accessibilityRole="button"
                  onPress={() => (saved ? go(saved.from, saved.to) : setQuick(kind, { from, to }))}
                  onLongPress={() => setQuick(kind, { from, to })}
                  style={[s.quickChip, { backgroundColor: colors.soft }]}
                >
                  <View style={s.quickHead}>
                    <Feather name={kind === 'home' ? 'home' : 'briefcase'} size={14} color={colors.ink} accessibilityHidden />
                    <Text style={[s.quickTitle, { color: colors.ink }]}>{title}</Text>
                  </View>
                  <Text style={[s.quickRoute, { color: colors.muted }]}>{saved ? routeText : `${t('setQuickRoute')} +`}</Text>
                </Pressable>
              );
            })}
          </View>
          {savedRoutes.length > 0 && (
            <>
              <Text style={[s.cap, { color: colors.muted }]}>{t('savedRoutes')}</Text>
              <View style={s.chips}>
                {savedRoutes.map((route) => {
                  const active = route.id === activeSavedRouteId;
                  return (
                    <Pressable
                      key={route.id}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setActiveSavedRoute(route.id);
                        go(route.from, route.to);
                      }}
                      style={[s.quickChip, { backgroundColor: active ? colors.ink : colors.soft }]}
                    >
                      <Text style={[s.quickTitle, { color: active ? colors.bg : colors.ink }]}>{savedRouteLabel(route, i18n.language)}</Text>
                      <Text style={[s.quickRoute, { color: active ? colors.bg : colors.muted }]}>
                        {route.departureTime} · {stationName(stationById(route.from), i18n.language)} → {stationName(stationById(route.to), i18n.language)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}
          <Text style={[s.cap, { color: colors.muted }]}>{t('frequentRoutes')}</Text>
          <View style={s.chips}>
            {ROUTES.map(([f, toId]) => (
              <Pressable key={`${f}-${toId}`} accessibilityRole="button" onPress={() => go(f, toId)} style={[s.rc, { backgroundColor: colors.soft }]}>
                <Text style={[s.chipT, { color: colors.ink }]}>
                  {stationName(stationById(f), i18n.language)} – {stationName(stationById(toId), i18n.language)}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text style={[s.stationList, { color: colors.muted }]}>{bgVozStationIds.map((id) => stationName(stationById(id), i18n.language)).join(' · ')}</Text>
          {recents.length > 0 && (
            <>
              <Text style={[s.cap, { color: colors.muted }]}>{t('recentRoutes')}</Text>
              <View style={s.chips}>
                {recents.slice(0, 5).map((item) => (
                  <Pressable key={`${item.from}-${item.to}`} accessibilityRole="button" onPress={() => go(item.from, item.to)} style={[s.rc, { backgroundColor: colors.soft }]}>
                    <Text style={[s.chipT, { color: colors.ink }]}>
                      {stationName(stationById(item.from), i18n.language)} – {stationName(stationById(item.to), i18n.language)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </ScrollView>
        <Modal visible={dateOpen} animationType="slide" onRequestClose={() => setDateOpen(false)}>
          <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
            <View style={s.dateHeader}>
              <Text style={[s.dateTitle, { color: colors.ink }]}>{t('chooseDate')}</Text>
              <Pressable onPress={() => setDateOpen(false)} accessibilityRole="button" accessibilityLabel={t('close')} style={s.close}>
                <Feather name="x" size={22} color={colors.ink} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={s.dateGrid}>
              {Array.from({ length: 30 }, (_, offset) => (
                <Pressable
                  key={offset}
                  accessibilityRole="button"
                  accessibilityState={{ selected: day === offset }}
                  onPress={() => {
                    setDay(offset);
                    setDateOpen(false);
                  }}
                  style={[s.dateCell, { backgroundColor: day === offset ? colors.ink : colors.surface }]}
                >
                  <Text style={{ color: day === offset ? colors.bg : colors.ink, fontWeight: '600' }}>{dayInfo(offset, i18n.language).label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </SafeAreaView>
        </Modal>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 40, height: 40, borderRadius: 12, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
  brandT: { fontSize: 20, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  h1: { fontSize: 38, lineHeight: 42, fontWeight: '700', color: c.ink, marginTop: 28, letterSpacing: -0.5, fontFamily: 'Unbounded_700Bold' },
  card: { backgroundColor: c.surface, borderRadius: 24, padding: 16, marginTop: 22, elevation: 4, shadowColor: c.ink, shadowOpacity: 0.1, shadowRadius: 16, shadowOffset: { width: 0, height: 8 } },
  div: { height: 1, backgroundColor: c.divider },
  swap: { position: 'absolute', right: 16, top: 54, width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  days: { flexDirection: 'row', gap: 8, marginTop: 12, flexWrap: 'wrap' },
  chip: { height: 40, paddingHorizontal: 14, borderRadius: r.pill, justifyContent: 'center' },
  chipT: { fontSize: 14, fontWeight: '500' },
  err: { fontSize: 13, marginTop: 10 },
  btn: { marginTop: 14, height: 56, borderRadius: r.field, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  btnT: { color: '#fff', fontSize: 17, fontWeight: '600' },
  cap: { fontSize: 13, fontWeight: '600', color: c.muted, marginTop: 24, marginBottom: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickChip: { minHeight: 58, minWidth: 140, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9, justifyContent: 'center' },
  quickHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quickTitle: { fontSize: 13, fontWeight: '700' },
  quickRoute: { fontSize: 11, marginTop: 2 },
  rc: { height: 40, paddingHorizontal: 14, borderRadius: r.pill, backgroundColor: c.soft, justifyContent: 'center' },
  stationList: { color: c.muted, fontSize: 13, lineHeight: 21, marginTop: 8 },
  dateHeader: { minHeight: 64, paddingHorizontal: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dateTitle: { fontSize: 22, fontWeight: '700' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  dateGrid: { padding: 20, gap: 8 },
  dateCell: { minHeight: 48, borderRadius: 14, paddingHorizontal: 16, justifyContent: 'center' },
});
