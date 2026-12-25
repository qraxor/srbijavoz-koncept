import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Text } from '../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { getCurrentPublishedTimetableInfo, stationById, stationName } from '../src/data';
import {
  LANE_WIDTH,
  NETWORK_HEIGHT,
  NETWORK_LINKS,
  NETWORK_STATIONS,
  NETWORK_WIDTH,
  RAIL_WIDTH,
  isInterchange,
  routePath,
  stationCapsuleHeight,
  stationCapsuleRotation,
  stationCapsuleSpan,
  stationRoutes,
} from '../src/network';
import { BG_VOZ_ROUTE_LIST, routeColor, routeLabel } from '../src/routes';
import { useColors, fontSize, r } from '../src/theme';
import { useTracked } from '../src/store';
import { ScreenMotion } from '../src/motion';
import { InfoButton, InfoSheet, OfflineBanner, type InfoRow } from '../src/ui';

const labelLines = (name: string): string[] => {
  if (name.length <= 16 || !name.includes(' ')) return [name];
  const words = name.split(' ');
  let splitAt = 1;
  let bestDifference = Number.POSITIVE_INFINITY;
  for (let index = 1; index < words.length; index += 1) {
    const left = words.slice(0, index).join(' ').length;
    const right = words.slice(index).join(' ').length;
    const difference = Math.abs(left - right);
    if (difference < bestDifference) {
      bestDifference = difference;
      splitAt = index;
    }
  }
  return [words.slice(0, splitAt).join(' '), words.slice(splitAt).join(' ')];
};

function MapLabel({ x, y, lines, anchor, fill, halo }: { x: number; y: number; lines: string[]; anchor: 'start' | 'middle' | 'end'; fill: string; halo: string }) {
  return (
    <G>
      {lines.map((line, index) => {
        const lineY = y + index * 13;
        return (
          <G key={`${line}-${index}`}>
            <SvgText x={x} y={lineY} fill={halo} stroke={halo} strokeWidth={3} strokeLinejoin="round" fontSize={11.5} fontWeight="600" textAnchor={anchor}>
              {line}
            </SvgText>
            <SvgText x={x} y={lineY} fill={fill} fontSize={11.5} fontWeight="600" textAnchor={anchor}>
              {line}
            </SvgText>
          </G>
        );
      })}
    </G>
  );
}

export default function NetworkMap() {
  const router = useRouter();
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const { width } = useWindowDimensions();
  const largeText = useTracked((state) => state.settings.largeText);
  const [infoOpen, setInfoOpen] = useState(false);
  const timetable = getCurrentPublishedTimetableInfo();
  const mapWidth = Math.min(width - 44, 520);
  const mapHeight = (mapWidth * NETWORK_HEIGHT) / NETWORK_WIDTH;

  const stations = useMemo(
    () =>
      NETWORK_STATIONS.map((station) => {
        const name = stationName(stationById(station.id), i18n.language);
        return { ...station, name, lines: labelLines(name), routes: stationRoutes(station.id) };
      }),
    [i18n.language],
  );
  const infoRows: InfoRow[] = [
    { text: t('networkHint'), tone: 'muted' },
    { text: t('timetableValidity', { version: timetable.version, from: timetable.validFrom, to: timetable.validTo }), tone: 'muted' },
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
            <View style={{ flex: 1 }}>
              <Text style={[s.title, { color: colors.ink, fontSize: fontSize(24, largeText) }]}>{t('mapTitle')}</Text>
              <Text style={[s.sub, { color: colors.muted }]}>{t('networkMapHint')}</Text>
            </View>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />

          <View style={[s.mapCard, { backgroundColor: colors.surface }]} accessible accessibilityLabel={t('mapTitle')}>
            <Svg width={mapWidth} height={mapHeight} viewBox={`0 0 ${NETWORK_WIDTH} ${NETWORK_HEIGHT}`}>
              {NETWORK_LINKS.map((link) => {
                const from = NETWORK_STATIONS.find((station) => station.id === link.from);
                const to = NETWORK_STATIONS.find((station) => station.id === link.to);
                if (!from || !to) return null;
                return <Line key={`rail-${link.from}-${link.to}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={colors.divider} strokeWidth={RAIL_WIDTH} strokeLinecap="round" />;
              })}
              {BG_VOZ_ROUTE_LIST.map((route) => (
                <Path key={`route-${route.id}`} d={routePath(route.id)} fill="none" stroke={routeColor(route, colors)} strokeWidth={LANE_WIDTH} strokeLinecap="round" strokeLinejoin="round" />
              ))}
              {stations.map((station) => {
                if (!station.routes.length) return null;
                if (isInterchange(station.id)) {
                  return <Circle key={`stop-${station.id}`} cx={station.x} cy={station.y} r={6.5} fill={colors.surface} stroke={colors.ink} strokeWidth={2} />;
                }
                const span = stationCapsuleSpan(station.id);
                const height = stationCapsuleHeight();
                return (
                  <G key={`stop-${station.id}`} transform={`translate(${station.x},${station.y}) rotate(${stationCapsuleRotation(station.id)})`}>
                    <Rect x={-span / 2} y={-height / 2} width={span} height={height} rx={height / 2} ry={height / 2} fill={colors.surface} stroke={colors.ink} strokeWidth={1.8} />
                  </G>
                );
              })}
              {stations.map((station) => (
                <MapLabel
                  key={`label-${station.id}`}
                  x={station.x + station.label.dx}
                  y={station.y + station.label.dy}
                  lines={station.lines}
                  anchor={station.label.anchor}
                  fill={station.routes.length ? colors.ink : colors.muted}
                  halo={colors.surface}
                />
              ))}
            </Svg>
          </View>

          <View style={[s.legend, { backgroundColor: colors.surface }]}>
            <Text style={[s.legendTitle, { color: colors.ink, fontSize: fontSize(15, largeText) }]}>{t('networkLegend')}</Text>
            {BG_VOZ_ROUTE_LIST.map((route) => {
              const color = routeColor(route, colors);
              return (
                <View key={route.id} style={s.legendRow}>
                  <View style={[s.routeCode, { borderColor: color }]}>
                    <Text style={[s.routeCodeText, { color }]}>{route.code}</Text>
                  </View>
                  <View style={[s.legendLine, { backgroundColor: color }]} />
                  <Text style={[s.legendText, { color: colors.ink, fontSize: fontSize(13, largeText) }]}>{routeLabel(route, i18n.language)}</Text>
                </View>
              );
            })}
          </View>
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  container: { padding: 16, paddingBottom: 36, gap: 12 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  back: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  title: { fontWeight: '700', fontFamily: 'Unbounded_700Bold' },
  sub: { fontSize: 13, marginTop: 2 },
  mapCard: { borderRadius: r.card, padding: 6, alignItems: 'center', overflow: 'hidden' },
  legend: { borderRadius: r.card, padding: 16, gap: 10 },
  legendTitle: { fontWeight: '700' },
  legendRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  routeCode: { width: 25, height: 25, borderRadius: 13, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  routeCodeText: { fontSize: 12, fontWeight: '800' },
  legendLine: { width: 30, height: 4, borderRadius: 2 },
  legendText: { flex: 1, lineHeight: 18 },
});
