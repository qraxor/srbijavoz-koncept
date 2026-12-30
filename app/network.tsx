import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, FlatList, LayoutChangeEvent, PanResponder, Pressable, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { Text } from '../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Svg, { Circle, G, Path, Rect, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import * as Haptics from 'expo-haptics';
import { fontSize, r, useColors } from '../src/theme';
import { useTracked } from '../src/store';
import { ScreenMotion, useReducedMotion } from '../src/motion';
import { InfoButton, InfoSheet, OfflineBanner, StatusBadge, type InfoRow } from '../src/ui';
import { fmt, type Trip } from '../src/data';
import { useNow } from '../src/useNow';
import { applyLive, type EnrichedTrip } from '../src/live';
import { appStationIdForMapStation, nextMapRouteDepartures, polylinePath, polylinePointAt, resolveMapRoute, savedRouteDraftForMapRoute, slicePolyline, type MapRoute } from '../src/map-route';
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
  fitCameraToBounds,
  fitPixelsPerBase,
  getRailPaths,
  interpolateCamera,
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

const ROUTE_REVEAL_MS = 520;
const ROUTE_FIT_MS = 440;
const CARD_SLIDE_MS = 240;
const ROUTE_FIT_PADDING = 28;
const ROUTE_CARD_GAP = 12;
const ROUTE_CARD_FALLBACK_HEIGHT = 176;
const ROUTE_TRIP_LIMIT = 3;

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
  const updates = useTracked((state) => state.feed.updates);
  const walkMin = useTracked((state) => state.settings.walkMin);
  const addSavedRoute = useTracked((state) => state.addSavedRoute);
  const setActiveSavedRoute = useTracked((state) => state.setActiveSavedRoute);
  const reduceMotion = useReducedMotion();
  const { now } = useNow();
  const [initialMap] = useState(() => sanitizeMapState(useTracked.getState().map));
  const [infoOpen, setInfoOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [routeCardHeight, setRouteCardHeight] = useState(0);
  const route = useMemo(() => (fromId && toId ? resolveMapRoute(fromId, toId) : null), [fromId, toId]);
  const routeKey = route?.key ?? null;
  const routeActive = route !== null;

  const isWide = windowWidth >= 760;
  const listPanelWidth = 320;
  const mapAreaHeight = Math.max(250, Math.min(routeActive ? 520 : 440, Math.round(windowHeight * (routeActive ? 0.52 : 0.42))));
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
  const routeReveal = useRef(new Animated.Value(1)).current;
  const [revealState, setRevealState] = useState<{ key: string | null; progress: number }>({ key: null, progress: 1 });
  const cameraTransitionRef = useRef<{ animation: Animated.CompositeAnimation; listenerId: string; value: Animated.Value } | null>(null);
  viewportRef.current = viewport;

  const stopCameraTransition = useCallback(() => {
    const transition = cameraTransitionRef.current;
    if (!transition) return;
    cameraTransitionRef.current = null;
    transition.animation.stop();
    transition.value.removeListener(transition.listenerId);
  }, []);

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
      stopCameraTransition();
    },
    [stopCameraTransition],
  );

  // Draw the red route from A to B (400–600 ms); jump straight to the end when motion is reduced.
  useEffect(() => {
    if (!routeKey) return;
    routeReveal.stopAnimation();
    if (reduceMotion !== false) {
      routeReveal.setValue(1);
      setRevealState({ key: routeKey, progress: 1 });
      return;
    }
    routeReveal.setValue(0);
    setRevealState({ key: routeKey, progress: 0 });
    const listenerId = routeReveal.addListener(({ value }) => {
      setRevealState({ key: routeKey, progress: Math.max(0, Math.min(1, value)) });
    });
    const animation = Animated.timing(routeReveal, { toValue: 1, duration: ROUTE_REVEAL_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    animation.start(({ finished }) => {
      if (finished) setRevealState({ key: routeKey, progress: 1 });
    });
    return () => {
      routeReveal.removeListener(listenerId);
      animation.stop();
    };
  }, [reduceMotion, routeKey, routeReveal]);

  const handleMapLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (!(width > 0) || !(height > 0)) return;
    setViewport((current) => (Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5 ? current : { width, height }));
  }, []);

  const handleRouteCardLayout = useCallback((event: LayoutChangeEvent) => {
    const height = Math.round(event.nativeEvent.layout.height);
    if (!(height > 0)) return;
    setRouteCardHeight((current) => (Math.abs(current - height) < 1 ? current : height));
  }, []);

  const lightHaptic = useCallback(() => {
    void Haptics.selectionAsync().catch(() => undefined);
  }, []);
  const impactHaptic = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  }, []);

  const commitCamera = useCallback(
    (next: MapCamera, persist: boolean) => {
      stopCameraTransition();
      const clamped = clampCamera(next, viewportRef.current);
      if (!sameCamera(clamped, cameraRef.current)) {
        cameraTouchedRef.current = true;
        cameraRef.current = clamped;
        setCamera(clamped);
      }
      if (persist) setMap({ scale: clamped.scale, centerX: clamped.centerX, centerY: clamped.centerY });
    },
    [setMap, stopCameraTransition],
  );

  // Glide the camera to a route fit; users can interrupt it by touching the map.
  const startCameraTransition = useCallback(
    (target: MapCamera, persist: boolean) => {
      stopCameraTransition();
      const vp = viewportRef.current;
      const clampedTarget = clampCamera(target, vp);
      const start = cameraRef.current;
      if (sameCamera(start, clampedTarget)) {
        if (persist) setMap({ scale: clampedTarget.scale, centerX: clampedTarget.centerX, centerY: clampedTarget.centerY });
        return;
      }
      cameraTouchedRef.current = true;
      const value = new Animated.Value(0);
      const listenerId = value.addListener(({ value: progress }) => {
        const next = interpolateCamera(start, clampedTarget, progress, vp);
        cameraRef.current = next;
        setCamera(next);
      });
      const animation = Animated.timing(value, { toValue: 1, duration: ROUTE_FIT_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false });
      cameraTransitionRef.current = { animation, listenerId, value };
      animation.start(({ finished }) => {
        if (cameraTransitionRef.current?.value === value) cameraTransitionRef.current = null;
        value.removeListener(listenerId);
        if (!finished) return;
        cameraRef.current = clampedTarget;
        setCamera(clampedTarget);
        if (persist) setMap({ scale: clampedTarget.scale, centerX: clampedTarget.centerX, centerY: clampedTarget.centerY });
      });
    },
    [setMap, stopCameraTransition],
  );

  // Fit the selected route above the bottom card whenever the pair, viewport or card height changes.
  useEffect(() => {
    if (!route) return;
    const bottomInset = routeCardHeight > 0 ? routeCardHeight + ROUTE_CARD_GAP : ROUTE_CARD_FALLBACK_HEIGHT;
    const target = fitCameraToBounds(route.bounds, viewport, ROUTE_FIT_PADDING, bottomInset);
    if (reduceMotion === false) {
      startCameraTransition(target, true);
      return;
    }
    stopCameraTransition();
    cameraTouchedRef.current = true;
    commitCamera(target, true);
  }, [commitCamera, reduceMotion, route, routeCardHeight, startCameraTransition, stopCameraTransition, viewport]);

  const applyStationSelection = useCallback(
    (stationId: string) => {
      stopCameraTransition();
      const current = useTracked.getState().map;
      const next = nextStationSelection({ fromId: current.fromId, toId: current.toId }, stationId);
      setMap(next);
      lightHaptic();
    },
    [lightHaptic, setMap, stopCameraTransition],
  );

  const clearSelection = useCallback(() => {
    stopCameraTransition();
    setMap({ fromId: null, toId: null });
    lightHaptic();
  }, [lightHaptic, setMap, stopCameraTransition]);

  const cancelPendingTap = useCallback(() => {
    if (tapTimerRef.current !== null) {
      clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
    lastTapRef.current = null;
  }, []);

  const handleMapTap = useCallback(
    (point: MapPoint) => {
      const timestamp = Date.now();
      const last = lastTapRef.current;
      if (last && timestamp - last.time <= DOUBLE_TAP_MS && distance(point, last) <= DOUBLE_TAP_DISTANCE_PT) {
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
      lastTapRef.current = { time: timestamp, x: point.x, y: point.y };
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

  const beginGesture = useCallback(
    (touches: MapPoint[]) => {
      stopCameraTransition();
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
    },
    [stopCameraTransition],
  );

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
  const timetablePair = Boolean(fromId && toId && appStationIdForMapStation(fromId) && appStationIdForMapStation(toId));
  const routeDepartures = useMemo(() => {
    if (!route?.direct || !route.fromAppId || !route.toAppId) return null;
    const next = nextMapRouteDepartures(route.fromAppId, route.toAppId, now, ROUTE_TRIP_LIMIT + 2);
    if (!next) return null;
    const trips = applyLive(next.trips, updates, now)
      .filter((trip) => trip.status !== 'cancelled')
      .slice(0, ROUTE_TRIP_LIMIT);
    return { dayOffset: next.dayOffset, trips };
  }, [now, route, updates]);
  const openTrip = useCallback((trip: Trip) => router.push(`/trip/${trip.id}`), [router]);
  const saveMapRoute = useCallback(() => {
    const firstDeparture = routeDepartures?.trips[0];
    if (!route || !firstDeparture) return;
    const draft = savedRouteDraftForMapRoute(route, firstDeparture.depart, walkMin);
    if (!draft) return;
    const id = addSavedRoute(draft);
    if (!id) return;
    setActiveSavedRoute(id);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    router.navigate('/(tabs)/now');
  }, [addSavedRoute, route, routeDepartures, router, setActiveSavedRoute, walkMin]);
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
    const routeStopPriority = new Map<string, number>();
    if (route) route.stopStationIds.forEach((stationId, index) => routeStopPriority.set(stationId, 10 + index / 100));
    const candidates: LabelCandidate[] = stationPoints
      .filter((point) => point.x >= -20 && point.x <= viewport.width + 20 && point.y >= -20 && point.y <= viewport.height + 20)
      .map((point) => {
        const selectedFrom = point.station.id === fromId;
        const selectedTo = point.station.id === toId;
        const selected = selectedFrom || selectedTo;
        const routeStop = routeStopPriority.get(point.station.id);
        const label = selected || routeStop !== undefined || detailLevel === 'detailed' || (detailLevel === 'medium' ? point.station.tier <= 1 : point.station.tier === 0);
        let priority = 100 + point.station.tier * 10 + point.station.rank;
        if (selectedFrom) priority = 0;
        else if (selectedTo) priority = 0.5;
        else if (routeStop !== undefined) priority = routeStop;
        return { id: point.station.id, text: stationDisplayName(point.station, i18n.language), x: point.x, y: point.y, priority, label };
      });
    return layoutStationLabels(candidates, viewport, labelFontSize);
  }, [detailLevel, fromId, i18n.language, labelFontSize, route, stationPoints, toId, viewport]);

  const ppb = pixelsPerBase(camera, viewport);
  const safePpb = ppb > 0 ? ppb : 1;
  const railTransform = `translate(${viewport.width / 2} ${viewport.height / 2}) scale(${safePpb}) translate(${-camera.centerX} ${-camera.centerY})`;
  const majorStroke = (detailLevel === 'overview' ? 2.9 : detailLevel === 'medium' ? 3.3 : 3.7) / safePpb;
  const minorStroke = (detailLevel === 'overview' ? 1.5 : detailLevel === 'medium' ? 1.9 : 2.3) / safePpb;

  const revealProgress = route && revealState.key === route.key ? revealState.progress : reduceMotion === false && route ? 0 : 1;
  const routePoints = route ? route.points[detailLevel] : null;
  const revealedRoute = useMemo(() => (routePoints && revealProgress > 0 ? slicePolyline(routePoints, revealProgress) : []), [revealProgress, routePoints]);
  const routePathData = useMemo(() => polylinePath(revealedRoute), [revealedRoute]);
  const routeStroke = detailLevel === 'overview' ? 4 : detailLevel === 'medium' ? 4.6 : 5.2;
  const routeHaloStroke = routeStroke + 4.2;
  const routeDash = route && !route.direct ? [9 / safePpb, 7 / safePpb] : undefined;
  const noDirectLabelText = t('mapRouteNoDirect');
  const noDirectFont = largeText ? 13 : 12;
  const noDirectHeight = noDirectFont + 12;
  const noDirectWidth = noDirectLabelText.length * noDirectFont * 0.56 + 22;
  const noDirectAnchorBase = route && !route.direct ? polylinePointAt(route.points[detailLevel], 0.5) : null;
  const noDirectAnchor = noDirectAnchorBase ? baseToScreen(noDirectAnchorBase, camera, viewport) : null;
  const showNoDirectLabel = Boolean(route && !route.direct && noDirectAnchor && (reduceMotion !== false || revealProgress >= 0.35));
  const noDirectX = noDirectAnchor ? Math.max(6, Math.min(viewport.width - noDirectWidth - 6, noDirectAnchor.x - noDirectWidth / 2)) : 0;
  const noDirectY = noDirectAnchor ? Math.max(6, Math.min(viewport.height - noDirectHeight - 6, noDirectAnchor.y - noDirectHeight - 12)) : 0;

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
                  <Path d={rails.minor} fill="none" stroke={colors.switchOff} strokeOpacity={route ? 0.26 : 0.6} strokeWidth={minorStroke} strokeLinecap="round" strokeLinejoin="round" />
                  <Path d={rails.major} fill="none" stroke={colors.muted} strokeOpacity={route ? 0.32 : 1} strokeWidth={majorStroke} strokeLinecap="round" strokeLinejoin="round" />
                  {route && routePathData.length > 0 ? (
                    <G testID="map-route-highlight">
                      <Path
                        d={routePathData}
                        fill="none"
                        stroke={colors.surface}
                        strokeOpacity={0.92}
                        strokeWidth={routeHaloStroke / safePpb}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        {...(routeDash ? { strokeDasharray: routeDash } : {})}
                      />
                      <Path
                        d={routePathData}
                        fill="none"
                        stroke={colors.routeRed}
                        strokeWidth={routeStroke / safePpb}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        {...(routeDash ? { strokeDasharray: routeDash } : {})}
                      />
                    </G>
                  ) : null}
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
                {showNoDirectLabel ? (
                  <G>
                    <Rect x={noDirectX} y={noDirectY} width={noDirectWidth} height={noDirectHeight} rx={noDirectHeight / 2} fill={colors.surface} stroke={colors.routeRed} strokeWidth={1.2} />
                    <SvgText
                      x={noDirectX + noDirectWidth / 2}
                      y={noDirectY + noDirectHeight / 2 + noDirectFont * 0.36}
                      fill={colors.routeRed}
                      fontSize={noDirectFont}
                      fontWeight="700"
                      textAnchor="middle"
                    >
                      {noDirectLabelText}
                    </SvgText>
                  </G>
                ) : null}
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
            {route && fromStation && toStation ? (
              <RouteCard
                key={route.key}
                route={route}
                fromStation={fromStation}
                toStation={toStation}
                departures={routeDepartures}
                timetablePair={timetablePair}
                reduceMotion={reduceMotion}
                onOpenTrip={openTrip}
                onSave={saveMapRoute}
                onCardLayout={handleRouteCardLayout}
              />
            ) : null}
            {fromId && toId && !route ? (
              <View style={[s.routeNotice, { backgroundColor: colors.surface, borderColor: colors.divider }]}>
                <Text style={[s.routeHint, { color: colors.muted, fontSize: fontSize(13, largeText) }]}>{t('mapRouteUnavailable')}</Text>
              </View>
            ) : null}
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

type RouteCardProps = {
  route: MapRoute;
  fromStation: MapStation;
  toStation: MapStation;
  departures: { dayOffset: 0 | 1; trips: EnrichedTrip[] } | null;
  timetablePair: boolean;
  reduceMotion: boolean | null;
  onOpenTrip: (trip: Trip) => void;
  onSave: () => void;
  onCardLayout: (event: LayoutChangeEvent) => void;
};

function RouteCard({ route, fromStation, toStation, departures, timetablePair, reduceMotion, onOpenTrip, onSave, onCardLayout }: RouteCardProps) {
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const largeText = useTracked((state) => state.settings.largeText);
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    slide.stopAnimation();
    if (reduceMotion !== false) {
      slide.setValue(1);
      return;
    }
    slide.setValue(0);
    const animation = Animated.timing(slide, { toValue: 1, duration: CARD_SLIDE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [reduceMotion, slide]);

  const title = `${stationDisplayName(fromStation, i18n.language)} → ${stationDisplayName(toStation, i18n.language)}`;
  const trips = departures?.trips ?? [];
  const heading = departures?.dayOffset === 1 ? `${t('mapRouteNextTrains')} · ${t('tomorrow')}` : t('mapRouteNextTrains');
  const statusText = (trip: EnrichedTrip): string => {
    if (trip.status === 'cancelled') return t('cancelled');
    if (trip.status === 'delayed') return t('delayed', { minutes: trip.delay ?? 0 });
    if (trip.status === 'onTime') return t('onTime');
    return t('scheduled');
  };
  const badgeBackground = route.direct ? colors.routeRed : colors.bg;
  const badgeBorder = route.direct ? colors.routeRed : colors.warning;
  const badgeColor = route.direct ? '#FFFFFF' : colors.warning;

  return (
    <Animated.View
      onLayout={onCardLayout}
      style={[
        s.routeCard,
        { backgroundColor: colors.surface, borderColor: colors.divider },
        { opacity: slide, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [26, 0] }) }] },
      ]}
    >
      <View style={s.routeHead}>
        <Text accessibilityRole="header" numberOfLines={1} style={[s.routeTitle, { color: colors.ink, fontSize: fontSize(14, largeText) }]}>
          {title}
        </Text>
        <View style={[s.routeBadge, { backgroundColor: badgeBackground, borderColor: badgeBorder }]}>
          <Text numberOfLines={1} style={[s.routeBadgeText, { color: badgeColor, fontSize: fontSize(11, largeText) }]}>
            {route.direct ? t('mapRouteDirect') : t('mapRouteNoDirect')}
          </Text>
        </View>
      </View>
      {route.direct ? (
        trips.length > 0 ? (
          <View style={s.routeBody}>
            <View style={s.routeTrips}>
              <Text numberOfLines={1} style={[s.routeSection, { color: colors.muted, fontSize: fontSize(11, largeText) }]}>
                {heading}
              </Text>
              {trips.map((trip) => (
                <Pressable
                  key={trip.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${fmt(trip.depart)} · ${t('trainNumber')} ${trip.number} · ${statusText(trip)}`}
                  accessibilityHint={t('tripDetails')}
                  onPress={() => onOpenTrip(trip)}
                  hitSlop={{ top: 4, bottom: 4 }}
                  style={s.routeTripRow}
                >
                  <Text style={[s.routeTripTime, { color: colors.ink, fontSize: fontSize(14, largeText) }]}>{fmt(trip.depart)}</Text>
                  <Text style={[s.routeTripNumber, { color: colors.muted, fontSize: fontSize(12, largeText) }]}>{trip.number}</Text>
                  <View style={s.routeTripStatus}>
                    <StatusBadge trip={trip} />
                  </View>
                </Pressable>
              ))}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('myRoute')}
              onPress={onSave}
              style={({ pressed }) => [s.routeSave, { backgroundColor: colors.routeRed }, pressed && s.routeSavePressed]}
            >
              <Feather name="bookmark" size={15} color="#FFFFFF" accessibilityHidden />
              <Text numberOfLines={1} style={[s.routeSaveText, { fontSize: fontSize(13, largeText) }]}>
                {t('myRoute')}
              </Text>
            </Pressable>
          </View>
        ) : (
          <Text style={[s.routeHint, { color: colors.muted, fontSize: fontSize(13, largeText) }]}>{t('mapRouteNoTrains')}</Text>
        )
      ) : (
        <Text style={[s.routeHint, { color: colors.muted, fontSize: fontSize(13, largeText) }]}>{timetablePair ? t('mapRouteNoTimetable') : t('mapRouteNoDirectHint')}</Text>
      )}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  routeCard: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 8,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    elevation: 8,
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  routeNotice: { position: 'absolute', left: 8, right: 8, bottom: 8, borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  routeHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  routeTitle: { flex: 1, minWidth: 0, fontWeight: '700', fontFamily: 'Onest_700Bold' },
  routeBadge: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 3, maxWidth: '55%' },
  routeBadgeText: { fontWeight: '700', fontFamily: 'Onest_700Bold' },
  routeBody: { flexDirection: 'row', alignItems: 'flex-end', gap: 10, marginTop: 6 },
  routeTrips: { flex: 1, minWidth: 0 },
  routeSection: { fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 2 },
  routeTripRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 6 },
  routeTripTime: { fontWeight: '700', fontFamily: 'Onest_700Bold' },
  routeTripNumber: { fontWeight: '600' },
  routeTripStatus: { flex: 1, alignItems: 'flex-end', minWidth: 0 },
  routeSave: { minHeight: 44, borderRadius: 14, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  routeSavePressed: { opacity: 0.88 },
  routeSaveText: { color: '#FFFFFF', fontWeight: '700', fontFamily: 'Onest_700Bold' },
  routeHint: { marginTop: 6, lineHeight: 18 },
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
