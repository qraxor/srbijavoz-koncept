import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, LayoutChangeEvent, PanResponder, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { Text } from '../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Svg, { Circle, G, Path, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import * as Haptics from 'expo-haptics';
import { fontSize, r, useColors } from '../src/theme';
import { useTracked } from '../src/store';
import { ScreenMotion } from '../src/motion';
import { InfoButton, InfoSheet, OfflineBanner, type InfoRow } from '../src/ui';
import {
  DOUBLE_TAP_DISTANCE_PT,
  DOUBLE_TAP_MS,
  MAP_BASE_HEIGHT,
  MAP_BASE_WIDTH,
  MAP_LABEL_FONT_SIZE,
  MAP_MAX_SCALE,
  MAP_MIN_SCALE,
  MAP_STATION_BY_ID,
  STATION_HIT_RADIUS_PT,
  TAP_SLOP_PT,
  baseToScreen,
  centerCameraOnStation,
  clampCamera,
  detailLevelForScale,
  fitPixelsPerBase,
  getRailPaths,
  layoutStationLabels,
  nextStationSelection,
  panCamera,
  pickStationAtPoint,
  pixelsPerBase,
  sameCamera,
  sanitizeMapState,
  screenToBase,
  searchMapStations,
  stationDisplayName,
  stationScreenPoints,
  zoomCameraAt,
  type LabelCandidate,
  type MapCamera,
  type MapPoint,
  type MapStation,
  type MapViewport,
  type StationScreenPoint,
} from '../src/rail-map';

type TouchPoint = { locationX: number; locationY: number };
type GestureSnapshot = {
  mode: 'pan' | 'pinch';
  startCamera: MapCamera;
  startPoint: MapPoint;
  lastPoint: MapPoint;
  anchorBase: MapPoint | null;
  startDistance: number;
  moved: boolean;
  changed: boolean;
};
type LastTap = { time: number; x: number; y: number };

function touchPoints(touches: ReadonlyArray<TouchPoint>): MapPoint[] {
  return touches.map((touch) => ({ x: touch.locationX, y: touch.locationY }));
}

function midpoint(a: MapPoint, b: MapPoint): MapPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: MapPoint, b: MapPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export default function NetworkMap() {
  const router = useRouter();
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const largeText = useTracked((state) => state.settings.largeText);
  const fromId = useTracked((state) => state.map.fromId);
  const toId = useTracked((state) => state.map.toId);
  const setMap = useTracked((state) => state.setMap);
  const [initialMap] = useState(() => sanitizeMapState(useTracked.getState().map));
  const [infoOpen, setInfoOpen] = useState(false);
  const [query, setQuery] = useState('');

  const isWide = windowWidth >= 760;
  const listPanelWidth = 320;
  const mapAreaHeight = Math.max(250, Math.min(440, Math.round(windowHeight * 0.42)));
  const estimatedViewport = useMemo<MapViewport>(() => {
    const width = isWide ? Math.max(320, windowWidth - 32 - listPanelWidth - 12) : Math.max(240, windowWidth - 32);
    const height = isWide ? Math.max(320, windowHeight - 280) : mapAreaHeight;
    return { width, height };
  }, [isWide, listPanelWidth, mapAreaHeight, windowHeight, windowWidth]);
  const [viewport, setViewport] = useState<MapViewport>(estimatedViewport);
  const [camera, setCamera] = useState<MapCamera>(() => clampCamera({ scale: initialMap.scale, centerX: initialMap.centerX, centerY: initialMap.centerY }, estimatedViewport));
  const viewportRef = useRef(viewport);
  const cameraRef = useRef(camera);
  const cameraTouchedRef = useRef(false);
  const gestureRef = useRef<GestureSnapshot | null>(null);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<LastTap | null>(null);
  viewportRef.current = viewport;

  useEffect(() => {
    const next = clampCamera(cameraRef.current, viewport);
    if (sameCamera(next, cameraRef.current)) return;
    cameraRef.current = next;
    setCamera(next);
  }, [viewport]);

  // A cold deep link can render before AsyncStorage finishes rehydrating the persisted camera.
  useEffect(() => {
    if (useTracked.persist.hasHydrated()) return;
    return useTracked.persist.onFinishHydration(() => {
      if (cameraTouchedRef.current) return;
      const saved = sanitizeMapState(useTracked.getState().map);
      const next = clampCamera({ scale: saved.scale, centerX: saved.centerX, centerY: saved.centerY }, viewportRef.current);
      cameraRef.current = next;
      setCamera(next);
    });
  }, []);

  useEffect(
    () => () => {
      if (tapTimerRef.current !== null) clearTimeout(tapTimerRef.current);
    },
    [],
  );

  const handleMapLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (!(width > 0) || !(height > 0)) return;
    setViewport((current) => (Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5 ? current : { width, height }));
  }, []);

  const lightHaptic = useCallback(() => {
    void Haptics.selectionAsync().catch(() => undefined);
  }, []);
  const impactHaptic = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  }, []);

  const commitCamera = useCallback(
    (next: MapCamera, persist: boolean) => {
      const clamped = clampCamera(next, viewportRef.current);
      if (!sameCamera(clamped, cameraRef.current)) {
        cameraTouchedRef.current = true;
        cameraRef.current = clamped;
        setCamera(clamped);
      }
      if (persist) setMap({ scale: clamped.scale, centerX: clamped.centerX, centerY: clamped.centerY });
    },
    [setMap],
  );

  const applyStationSelection = useCallback(
    (stationId: string) => {
      const current = useTracked.getState().map;
      const next = nextStationSelection({ fromId: current.fromId, toId: current.toId }, stationId);
      setMap(next);
      lightHaptic();
    },
    [lightHaptic, setMap],
  );

  const clearSelection = useCallback(() => {
    setMap({ fromId: null, toId: null });
    lightHaptic();
  }, [lightHaptic, setMap]);

  const cancelPendingTap = useCallback(() => {
    if (tapTimerRef.current !== null) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
    lastTapRef.current = null;
  }, []);

  const handleMapTap = useCallback(
    (point: MapPoint) => {
      const now = Date.now();
      const last = lastTapRef.current;
      if (last && now - last.time <= DOUBLE_TAP_MS && distance(point, last) <= DOUBLE_TAP_DISTANCE_PT) {
        if (tapTimerRef.current !== null) {
          clearTimeout(tapTimerRef.current);
          tapTimerRef.current = null;
        }
        lastTapRef.current = null;
        const next = zoomCameraAt(cameraRef.current, 2, point, viewportRef.current);
        if (!sameCamera(next, cameraRef.current)) {
          commitCamera(next, true);
          impactHaptic();
        }
        return;
      }
      if (tapTimerRef.current !== null) clearTimeout(tapTimerRef.current);
      lastTapRef.current = { time: now, x: point.x, y: point.y };
      tapTimerRef.current = setTimeout(() => {
        tapTimerRef.current = null;
        lastTapRef.current = null;
        const hit = pickStationAtPoint(point, stationScreenPoints(cameraRef.current, viewportRef.current), STATION_HIT_RADIUS_PT);
        if (hit) applyStationSelection(hit.id);
      }, DOUBLE_TAP_MS);
    },
    [applyStationSelection, commitCamera, impactHaptic],
  );

  const handleMarkerPress = useCallback(
    (stationId: string) => {
      cancelPendingTap();
      applyStationSelection(stationId);
    },
    [applyStationSelection, cancelPendingTap],
  );

  const beginGesture = useCallback((touches: MapPoint[]) => {
    const vp = viewportRef.current;
    if (touches.length >= 2) {
      const [first, second] = touches;
      if (!first || !second) return;
      const startCamera = cameraRef.current;
      const focal = midpoint(first, second);
      gestureRef.current = {
        mode: 'pinch',
        startCamera,
        startPoint: focal,
        lastPoint: focal,
        anchorBase: screenToBase(focal, startCamera, vp),
        startDistance: Math.max(1, distance(first, second)),
        moved: true,
        changed: false,
      };
      return;
    }
    const point = touches[0];
    if (!point) {
      gestureRef.current = null;
      return;
    }
    gestureRef.current = { mode: 'pan', startCamera: cameraRef.current, startPoint: point, lastPoint: point, anchorBase: null, startDistance: 0, moved: false, changed: false };
  }, []);

  const moveGesture = useCallback(
    (touches: MapPoint[]) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const vp = viewportRef.current;
      if (touches.length >= 2) {
        const [first, second] = touches;
        if (!first || !second) return;
        const focal = midpoint(first, second);
        if (gesture.mode === 'pinch' && gesture.anchorBase) {
          const scale = Math.min(MAP_MAX_SCALE, Math.max(MAP_MIN_SCALE, gesture.startCamera.scale * (Math.max(1, distance(first, second)) / gesture.startDistance)));
          const ppb = fitPixelsPerBase(vp) * scale;
          if (ppb > 0) {
            const centerX = gesture.anchorBase.x - (focal.x - vp.width / 2) / ppb;
            const centerY = gesture.anchorBase.y - (focal.y - vp.height / 2) / ppb;
            const next = clampCamera({ scale, centerX, centerY }, vp);
            if (!sameCamera(next, cameraRef.current)) {
              commitCamera(next, false);
              gesture.changed = true;
            }
          }
          gesture.lastPoint = focal;
          return;
        }
        cancelPendingTap();
        const startCamera = cameraRef.current;
        gestureRef.current = {
          mode: 'pinch',
          startCamera,
          startPoint: focal,
          lastPoint: focal,
          anchorBase: screenToBase(focal, startCamera, vp),
          startDistance: Math.max(1, distance(first, second)),
          moved: true,
          changed: gesture.changed,
        };
        return;
      }
      const point = touches[0];
      if (!point) return;
      if (gesture.mode === 'pinch') {
        gestureRef.current = { mode: 'pan', startCamera: cameraRef.current, startPoint: point, lastPoint: point, anchorBase: null, startDistance: 0, moved: true, changed: gesture.changed };
        return;
      }
      const dx = point.x - gesture.startPoint.x;
      const dy = point.y - gesture.startPoint.y;
      if (!gesture.moved && Math.hypot(dx, dy) > TAP_SLOP_PT) {
        gesture.moved = true;
        cancelPendingTap();
      }
      gesture.lastPoint = point;
      if (gesture.moved) {
        const next = panCamera(gesture.startCamera, dx, dy, vp);
        if (!sameCamera(next, cameraRef.current)) {
          commitCamera(next, false);
          gesture.changed = true;
        }
      }
    },
    [cancelPendingTap, commitCamera],
  );

  const finishGesture = useCallback(
    (allowTap: boolean) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      if (gesture.changed) commitCamera(cameraRef.current, true);
      if (allowTap && gesture.mode === 'pan' && !gesture.moved && distance(gesture.startPoint, gesture.lastPoint) <= TAP_SLOP_PT) handleMapTap(gesture.lastPoint);
    },
    [commitCamera, handleMapTap],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onStartShouldSetPanResponderCapture: () => true,
        onMoveShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponderCapture: () => true,
        onPanResponderGrant: (event) => beginGesture(touchPoints(event.nativeEvent.touches)),
        onPanResponderMove: (event) => moveGesture(touchPoints(event.nativeEvent.touches)),
        onPanResponderRelease: () => finishGesture(true),
        onPanResponderTerminate: () => finishGesture(false),
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
      }),
    [beginGesture, finishGesture, moveGesture],
  );

  const zoomBy = useCallback(
    (factor: number) => {
      const vp = viewportRef.current;
      const next = zoomCameraAt(cameraRef.current, factor, { x: vp.width / 2, y: vp.height / 2 }, vp);
      if (sameCamera(next, cameraRef.current)) return;
      commitCamera(next, true);
      impactHaptic();
    },
    [commitCamera, impactHaptic],
  );
  const handleZoomIn = useCallback(() => zoomBy(1.6), [zoomBy]);
  const handleZoomOut = useCallback(() => zoomBy(1 / 1.6), [zoomBy]);

  const resetCamera = useCallback(() => {
    const next = clampCamera({ scale: 1, centerX: MAP_BASE_WIDTH / 2, centerY: MAP_BASE_HEIGHT / 2 }, viewportRef.current);
    commitCamera(next, true);
    impactHaptic();
  }, [commitCamera, impactHaptic]);

  const onListStationPress = useCallback(
    (station: MapStation) => {
      applyStationSelection(station.id);
      const vp = viewportRef.current;
      const currentCamera = cameraRef.current;
      const point = baseToScreen(station, currentCamera, vp);
      const margin = 44;
      if (point.x < margin || point.x > vp.width - margin || point.y < margin || point.y > vp.height - margin) {
        commitCamera(centerCameraOnStation(currentCamera, station, vp), true);
      }
    },
    [applyStationSelection, commitCamera],
  );

  const searchResults = useMemo(() => searchMapStations(query, i18n.language), [i18n.language, query]);
  const fromStation = fromId ? MAP_STATION_BY_ID.get(fromId) : undefined;
  const toStation = toId ? MAP_STATION_BY_ID.get(toId) : undefined;
  const infoRows: InfoRow[] = [
    { text: t('mapHint'), tone: 'muted' },
    { text: t('mapZoomHint'), tone: 'muted' },
    { text: '© OpenStreetMap contributors', tone: 'muted' },
  ];

  const detailLevel = detailLevelForScale(camera.scale);
  const rails = useMemo(() => getRailPaths(detailLevel), [detailLevel]);
  const stationPoints = useMemo(() => stationScreenPoints(camera, viewport), [camera, viewport]);
  const visiblePoints = useMemo(
    () => stationPoints.filter((point) => point.x >= -24 && point.x <= viewport.width + 24 && point.y >= -24 && point.y <= viewport.height + 24),
    [stationPoints, viewport],
  );
  const orderedPoints = useMemo(() => {
    const selected: StationScreenPoint[] = [];
    const rest: StationScreenPoint[] = [];
    for (const point of visiblePoints) {
      if (point.station.id === fromId || point.station.id === toId) selected.push(point);
      else rest.push(point);
    }
    rest.sort((a, b) => a.station.tier - b.station.tier || a.station.rank - b.station.rank);
    return [...rest, ...selected];
  }, [fromId, toId, visiblePoints]);

  const labelFontSize = largeText ? MAP_LABEL_FONT_SIZE * 1.2 : MAP_LABEL_FONT_SIZE;
  const labels = useMemo(() => {
    const candidates: LabelCandidate[] = stationPoints
      .filter((point) => point.x >= -20 && point.x <= viewport.width + 20 && point.y >= -20 && point.y <= viewport.height + 20)
      .map((point) => {
        const selectedFrom = point.station.id === fromId;
        const selectedTo = point.station.id === toId;
        const selected = selectedFrom || selectedTo;
        const label = selected || detailLevel === 'detailed' || (detailLevel === 'medium' ? point.station.tier <= 1 : point.station.tier === 0);
        let priority = 100 + point.station.tier * 10 + point.station.rank;
        if (selectedFrom) priority = 0;
        else if (selectedTo) priority = 0.5;
        return { id: point.station.id, text: stationDisplayName(point.station, i18n.language), x: point.x, y: point.y, priority, label };
      });
    return layoutStationLabels(candidates, viewport, labelFontSize);
  }, [detailLevel, fromId, i18n.language, labelFontSize, stationPoints, toId, viewport]);

  const ppb = pixelsPerBase(camera, viewport);
  const safePpb = ppb > 0 ? ppb : 1;
  const railTransform = `translate(${viewport.width / 2} ${viewport.height / 2}) scale(${safePpb}) translate(${-camera.centerX} ${-camera.centerY})`;
  const majorStroke = (detailLevel === 'overview' ? 2.9 : detailLevel === 'medium' ? 3.3 : 3.7) / safePpb;
  const minorStroke = (detailLevel === 'overview' ? 1.5 : detailLevel === 'medium' ? 1.9 : 2.3) / safePpb;

  const zoomInDisabled = camera.scale >= MAP_MAX_SCALE - 0.001;
  const zoomOutDisabled = camera.scale <= MAP_MIN_SCALE + 0.001;
  const hasSelection = Boolean(fromId || toId);

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <View style={s.head}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('back')} onPress={() => router.back()} style={[s.back, { backgroundColor: colors.surface }]}>
            <Feather name="chevron-left" size={24} color={colors.ink} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={[s.title, { color: colors.ink, fontSize: fontSize(21, largeText) }]}>{t('mapTitle')}</Text>
            <Text style={[s.sub, { color: colors.muted }]}>{t('mapHint')}</Text>
          </View>
          <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
        </View>
        <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />

        <View style={[s.selectionBar, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
          <View style={s.selectionColumn}>
            <Text style={[s.selectionLabel, { color: colors.muted }]}>{t('from')}</Text>
            <Text numberOfLines={1} style={[s.selectionValue, { color: fromStation ? colors.ink : colors.muted, fontSize: fontSize(14, largeText) }]}>
              {fromStation ? stationDisplayName(fromStation, i18n.language) : '—'}
            </Text>
          </View>
          <Feather name="arrow-right" size={15} color={colors.muted} style={s.selectionArrow} accessibilityHidden />
          <View style={s.selectionColumn}>
            <Text style={[s.selectionLabel, { color: colors.muted }]}>{t('to')}</Text>
            <Text numberOfLines={1} style={[s.selectionValue, { color: toStation ? colors.ink : colors.muted, fontSize: fontSize(14, largeText) }]}>
              {toStation ? stationDisplayName(toStation, i18n.language) : '—'}
            </Text>
          </View>
          {hasSelection ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t('mapClearSelection')} onPress={clearSelection} hitSlop={6} style={[s.clearSelection, { backgroundColor: colors.soft }]}>
              <Feather name="x" size={16} color={colors.ink} accessibilityHidden />
            </Pressable>
          ) : null}
        </View>

        <View style={[s.workspace, isWide ? s.workspaceWide : s.workspaceNarrow]}>
          <View style={[s.mapCard, { backgroundColor: colors.surface, borderColor: colors.divider }, isWide ? { flex: 1 } : { height: mapAreaHeight }]} onLayout={handleMapLayout}>
            <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers}>
              <Svg width="100%" height="100%" viewBox={`0 0 ${viewport.width} ${viewport.height}`} style={StyleSheet.absoluteFill}>
                <G transform={railTransform}>
                  <Path d={rails.minor} fill="none" stroke={colors.switchOff} strokeOpacity={0.6} strokeWidth={minorStroke} strokeLinecap="round" strokeLinejoin="round" />
                  <Path d={rails.major} fill="none" stroke={colors.muted} strokeWidth={majorStroke} strokeLinecap="round" strokeLinejoin="round" />
                </G>
                {orderedPoints.map(({ station, x, y }) => {
                  const selectedFrom = station.id === fromId;
                  const selectedTo = station.id === toId;
                  const selected = selectedFrom || selectedTo;
                  const name = stationDisplayName(station, i18n.language);
                  const accessibilityLabel = selectedFrom ? `${t('from')}: ${name}` : selectedTo ? `${t('to')}: ${name}` : name;
                  return (
                    <G key={station.id} accessible accessibilityLabel={accessibilityLabel} onPress={() => handleMarkerPress(station.id)} testID={`map-station-${station.id}`}>
                      <Circle cx={x} cy={y} r={STATION_HIT_RADIUS_PT} fill="transparent" />
                      {selected ? <Circle cx={x} cy={y} r={9} fill={colors.accent} fillOpacity={0.18} /> : null}
                      <Circle
                        cx={x}
                        cy={y}
                        r={selected ? 5.5 : station.isSchedule ? 4.2 : 3.6}
                        fill={selected ? colors.accent : colors.surface}
                        stroke={selected ? colors.accent : colors.ink}
                        strokeWidth={selected ? 2 : 1.3}
                      />
                      {selected ? <Circle cx={x} cy={y} r={2} fill={colors.surface} /> : null}
                    </G>
                  );
                })}
                {labels.map((label) => {
                  const selected = label.id === fromId || label.id === toId;
                  return (
                    <G key={`label-${label.id}`}>
                      <SvgText
                        x={label.x}
                        y={label.y}
                        fill={colors.surface}
                        stroke={colors.surface}
                        strokeWidth={3.4}
                        strokeLinejoin="round"
                        fontSize={labelFontSize}
                        fontWeight={selected ? '700' : '600'}
                        textAnchor={label.anchor}
                      >
                        {label.text}
                      </SvgText>
                      <SvgText x={label.x} y={label.y} fill={selected ? colors.accent : colors.ink} fontSize={labelFontSize} fontWeight={selected ? '700' : '600'} textAnchor={label.anchor}>
                        {label.text}
                      </SvgText>
                    </G>
                  );
                })}
              </Svg>
            </View>
            <View style={[s.mapControls, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('zoomIn')}
                accessibilityState={{ disabled: zoomInDisabled }}
                disabled={zoomInDisabled}
                onPress={handleZoomIn}
                style={[s.mapControlButton, zoomInDisabled && s.disabled]}
              >
                <Feather name="plus" size={20} color={colors.ink} accessibilityHidden />
              </Pressable>
              <View style={[s.controlDivider, { backgroundColor: colors.divider }]} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('zoomOut')}
                accessibilityState={{ disabled: zoomOutDisabled }}
                disabled={zoomOutDisabled}
                onPress={handleZoomOut}
                style={[s.mapControlButton, zoomOutDisabled && s.disabled]}
              >
                <Feather name="minus" size={20} color={colors.ink} accessibilityHidden />
              </Pressable>
              <View style={[s.controlDivider, { backgroundColor: colors.divider }]} />
              <Pressable accessibilityRole="button" accessibilityLabel={t('mapReset')} onPress={resetCamera} style={s.mapControlButton}>
                <Feather name="maximize" size={18} color={colors.ink} accessibilityHidden />
              </Pressable>
            </View>
          </View>

          <View style={[s.listPanel, { backgroundColor: colors.surface, borderColor: colors.divider }, isWide ? { width: listPanelWidth } : { flex: 1 }]}>
            <Text style={[s.listTitle, { color: colors.ink, fontSize: fontSize(14, largeText) }]}>{t('mapStationList')}</Text>
            <View style={[s.searchBox, { backgroundColor: colors.bg, borderColor: colors.divider }]}>
              <Feather name="search" size={16} color={colors.muted} accessibilityHidden />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={t('stationSearch')}
                placeholderTextColor={colors.muted}
                accessibilityLabel={t('stationSearch')}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                style={[s.searchInput, { color: colors.ink, fontSize: fontSize(14, largeText) }]}
              />
              {query.length > 0 ? (
                <Pressable accessibilityRole="button" accessibilityLabel={t('mapClearSearch')} onPress={() => setQuery('')} hitSlop={8} style={s.searchClear}>
                  <Feather name="x" size={16} color={colors.muted} accessibilityHidden />
                </Pressable>
              ) : null}
            </View>
            <FlatList
              data={searchResults}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              showsVerticalScrollIndicator={false}
              initialNumToRender={20}
              windowSize={7}
              style={s.stationList}
              ListEmptyComponent={<Text style={[s.empty, { color: colors.muted }]}>{t('mapSearchEmpty')}</Text>}
              renderItem={({ item }) => {
                const selectedFrom = item.id === fromId;
                const selectedTo = item.id === toId;
                const selected = selectedFrom || selectedTo;
                const name = stationDisplayName(item, i18n.language);
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={selectedFrom ? `${t('from')}: ${name}` : selectedTo ? `${t('to')}: ${name}` : name}
                    onPress={() => onListStationPress(item)}
                    style={[s.stationRow, { borderBottomColor: colors.divider, backgroundColor: selected ? colors.soft : 'transparent' }]}
                  >
                    {selected ? (
                      <View style={[s.badge, { backgroundColor: colors.accent }]}>
                        <Text style={s.badgeText}>{selectedFrom ? t('from') : t('to')}</Text>
                      </View>
                    ) : (
                      <View style={[s.badge, s.badgePlaceholder, { borderColor: colors.divider }]} />
                    )}
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={[s.stationName, { color: colors.ink, fontSize: fontSize(15, largeText) }]}>
                        {name}
                      </Text>
                      {item.isSchedule ? <Text style={[s.stationMeta, { color: colors.muted }]}>BG:VOZ</Text> : null}
                    </View>
                  </Pressable>
                );
              }}
            />
          </View>
        </View>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
  back: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  title: { fontWeight: '700', fontFamily: 'Unbounded_700Bold' },
  sub: { fontSize: 13, marginTop: 2 },
  selectionBar: { marginHorizontal: 16, borderRadius: r.field, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 8 },
  selectionColumn: { flex: 1, minWidth: 0 },
  selectionLabel: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.4 },
  selectionValue: { fontWeight: '600', marginTop: 1 },
  selectionArrow: { marginTop: 12 },
  clearSelection: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  workspace: { flex: 1, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, gap: 12 },
  workspaceWide: { flexDirection: 'row' },
  workspaceNarrow: { flexDirection: 'column' },
  mapCard: { borderRadius: r.card, borderWidth: 1, overflow: 'hidden' },
  mapControls: { position: 'absolute', top: 10, right: 10, borderRadius: 14, borderWidth: 1, overflow: 'hidden' },
  mapControlButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  controlDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 8 },
  disabled: { opacity: 0.35 },
  listPanel: { borderRadius: r.card, borderWidth: 1, padding: 12, minHeight: 0 },
  listTitle: { fontWeight: '700', marginBottom: 8 },
  searchBox: { height: 44, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  searchInput: { flex: 1, paddingVertical: 0, fontFamily: 'Onest_400Regular' },
  searchClear: { padding: 4 },
  stationList: { flex: 1, marginTop: 8 },
  stationRow: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  badge: { minWidth: 30, height: 22, borderRadius: 11, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  badgePlaceholder: { borderWidth: 1, backgroundColor: 'transparent' },
  badgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700', fontFamily: 'Onest_700Bold' },
  stationName: { fontWeight: '600' },
  stationMeta: { fontSize: 11, marginTop: 1 },
  empty: { textAlign: 'center', paddingVertical: 24, fontSize: 14 },
});
