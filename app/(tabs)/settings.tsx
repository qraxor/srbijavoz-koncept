import React, { useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '../../src/typography';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { c, fontSize, useColors } from '../../src/theme';
import { Language, useTracked, type SavedRoute } from '../../src/store';
import { ScreenMotion } from '../../src/motion';
import { hasServer } from '../../src/api';
import { ensureNotificationPermission } from '../../src/notify';
import { getCurrentPublishedTimetableInfo, getPublishedTimetableInfo, serviceDateKey, stationById, stationName } from '../../src/data';
import { isValidRouteTime, sanitizeSavedRoute, savedRouteLabel } from '../../src/saved-routes';
import { timetableAboutSummary } from '../../src/timetable-about';
import { InfoButton, InfoSheet, OfflineBanner, SegmentedControl, StationField, Toggle, type InfoRow } from '../../src/ui';
import Constants from 'expo-constants';

const languages: Array<{ id: Language; label: string }> = [
  { id: 'sr-Latn', label: 'Srpski (latinica)' },
  { id: 'sr-Cyrl', label: 'Српски (ћирилица)' },
  { id: 'en', label: 'English' },
  { id: 'ru', label: 'Русский' },
];

type RouteDraft = {
  name: string;
  from: string;
  to: string;
  departureTime: string;
  warnMinutes: number;
  walkMinutes: number;
  enabled: boolean;
};

const FALLBACK_DRAFT: RouteDraft = {
  name: '',
  from: 'knezevac',
  to: 'vukovspomenik',
  departureTime: '08:00',
  warnMinutes: 10,
  walkMinutes: 5,
  enabled: true,
};

export default function SettingsScreen() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const settings = useTracked((s) => s.settings);
  const feed = useTracked((s) => s.feed);
  const timetable = useTracked((s) => s.timetable);
  const setSettings = useTracked((s) => s.setSettings);
  const clearRecent = useTracked((s) => s.clearRecent);
  const clearData = useTracked((s) => s.clearData);
  const colors = useColors();
  const savedRoutes = useTracked((s) => s.savedRoutes);
  const activeSavedRouteId = useTracked((s) => s.activeSavedRouteId);
  const addSavedRoute = useTracked((s) => s.addSavedRoute);
  const updateSavedRoute = useTracked((s) => s.updateSavedRoute);
  const removeSavedRoute = useTracked((s) => s.removeSavedRoute);
  const setActiveSavedRoute = useTracked((s) => s.setActiveSavedRoute);
  const [infoOpen, setInfoOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RouteDraft>(FALLBACK_DRAFT);
  const [editorError, setEditorError] = useState<string | null>(null);
  const timetableInfo = getPublishedTimetableInfo(serviceDateKey(0)) ?? getCurrentPublishedTimetableInfo();
  const timetableAbout = timetableAboutSummary(timetableInfo, timetable.source === 'server' ? timetable.updatedAt : null, i18n.language);
  const timetableUpdateLabel = timetableAbout.updatedAtLabel ?? t('timetableUpdateUnknown');
  const timetableStatusLabel = t(timetableAbout.status === 'preliminary' ? 'timetableStatusPreliminary' : 'timetableStatusConfirmed');
  const infoRows: InfoRow[] = [
    { text: !hasServer() ? t('serverUnavailable') : feed.available ? t('liveConfigured') : t('liveFeedUnavailable'), tone: hasServer() && feed.available ? 'success' : 'warning' },
    { text: t('devBuildNote'), tone: 'muted' },
    { text: t('disclaimer'), tone: 'muted' },
    { text: t('illustrative'), tone: 'muted' },
  ];

  const closeEditor = (): void => {
    setEditorOpen(false);
    setEditingId(null);
    setEditorError(null);
  };

  const openCreate = (): void => {
    const search = useTracked.getState().search;
    const base: RouteDraft = { ...FALLBACK_DRAFT, from: search.from, to: search.to, walkMinutes: settings.walkMin };
    const usable = sanitizeSavedRoute({ ...base, id: 'draft' }, 'draft') !== null;
    setDraft(usable ? base : FALLBACK_DRAFT);
    setEditingId(null);
    setEditorError(null);
    setEditorOpen(true);
  };

  const openEdit = (route: SavedRoute): void => {
    setDraft({
      name: route.name,
      from: route.from,
      to: route.to,
      departureTime: route.departureTime,
      warnMinutes: route.warnMinutes,
      walkMinutes: route.walkMinutes,
      enabled: route.enabled,
    });
    setEditingId(route.id);
    setEditorError(null);
    setEditorOpen(true);
  };

  const saveDraft = (): void => {
    if (draft.from === draft.to) {
      setEditorError(t('sameStations'));
      return;
    }
    if (!isValidRouteTime(draft.departureTime)) {
      setEditorError(t('routeInvalid'));
      return;
    }
    const sanitized = sanitizeSavedRoute({ ...draft, id: editingId ?? 'draft' }, editingId ?? 'draft');
    if (!sanitized) {
      setEditorError(t('routeInvalid'));
      return;
    }
    const fields = {
      name: sanitized.name,
      from: sanitized.from,
      to: sanitized.to,
      departureTime: sanitized.departureTime,
      warnMinutes: sanitized.warnMinutes,
      walkMinutes: sanitized.walkMinutes,
      enabled: sanitized.enabled,
    };
    if (editingId) {
      updateSavedRoute(editingId, fields);
    } else {
      const id = addSavedRoute(fields);
      if (id && !activeSavedRouteId) setActiveSavedRoute(id);
    }
    closeEditor();
  };

  const confirmDelete = (route: SavedRoute): void => {
    Alert.alert(t('deleteRoute'), savedRouteLabel(route, i18n.language), [
      { text: t('cancelAction'), style: 'cancel' },
      {
        text: t('deleteRoute'),
        style: 'destructive',
        onPress: () => {
          removeSavedRoute(route.id);
          if (editingId === route.id) closeEditor();
        },
      },
    ]);
  };

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={{ padding: 24, gap: 14 }}>
          <View style={s.head}>
            <Text style={[s.h1, { color: colors.ink, fontSize: fontSize(32, settings.largeText) }]}>{t('settings')}</Text>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
          <Text style={[s.label, { color: colors.muted }]}>{t('language')}</Text>
          <View style={[s.group, { backgroundColor: colors.surface }]}>
            {languages.map((lang, index) => {
              const selected = settings.language === lang.id;
              return (
                <Pressable
                  key={lang.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => setSettings({ language: lang.id })}
                  style={[s.groupRow, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider }]}
                >
                  <Text style={[s.text, { color: colors.ink, fontSize: fontSize(15, settings.largeText) }]}>{lang.label}</Text>
                  <View style={[s.radio, { borderColor: selected ? colors.accent : colors.muted, backgroundColor: selected ? colors.accent : 'transparent' }]}>
                    {selected ? <Feather name="check" size={13} color="#fff" accessibilityHidden /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Text style={[s.label, { color: colors.muted }]}>{t('theme')}</Text>
          <SegmentedControl
            options={[
              { id: 'light', label: t('light') },
              { id: 'dark', label: t('dark') },
              { id: 'system', label: t('system') },
            ]}
            value={settings.theme}
            onChange={(theme) => setSettings({ theme })}
          />
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: settings.largeText }}
            onPress={() => setSettings({ largeText: !settings.largeText })}
            style={[s.row, { backgroundColor: colors.surface }]}
          >
            <Text style={[s.text, { color: colors.ink }]}>{t('largeText')}</Text>
            <Toggle value={settings.largeText} />
          </Pressable>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: settings.notifications }}
            onPress={async () => {
              if (settings.notifications) setSettings({ notifications: false });
              else setSettings({ notifications: await ensureNotificationPermission() });
            }}
            style={[s.row, { backgroundColor: colors.surface }]}
          >
            <Text style={[s.text, { color: colors.ink }]}>{t('notifications')}</Text>
            <Toggle value={settings.notifications} />
          </Pressable>

          <Text style={[s.label, { color: colors.muted }]}>{t('savedRoutes')}</Text>
          <Text style={[s.small, { color: colors.muted }]}>{t('savedRoutesHelp')}</Text>
          {savedRoutes.map((route) => {
            const active = route.id === activeSavedRouteId;
            const label = savedRouteLabel(route, i18n.language);
            return (
              <View key={route.id} style={[s.routePanel, { backgroundColor: colors.surface, borderColor: active ? colors.accent : colors.surface, borderWidth: active ? 1 : 0 }]}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked: active }}
                  accessibilityLabel={`${t('activeRoute')}: ${label}`}
                  onPress={() => setActiveSavedRoute(route.id)}
                  style={s.routeHead}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[s.routeTitle, { color: colors.ink, fontSize: fontSize(17, settings.largeText) }]}>{label}</Text>
                    <Text style={[s.small, { color: colors.muted }]}>
                      {stationName(stationById(route.from), i18n.language)} → {stationName(stationById(route.to), i18n.language)} · {route.departureTime}
                    </Text>
                  </View>
                  <View style={[s.radio, { borderColor: active ? colors.accent : colors.muted, backgroundColor: active ? colors.accent : 'transparent' }]}>
                    {active ? <Feather name="check" size={13} color="#fff" accessibilityHidden /> : null}
                  </View>
                </Pressable>
                <View style={s.routeActions}>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{ checked: route.enabled }}
                    accessibilityLabel={`${t('routeEnabled')}: ${label}`}
                    onPress={() => updateSavedRoute(route.id, { enabled: !route.enabled })}
                    style={[s.routeAction, { backgroundColor: route.enabled ? colors.ink : colors.soft }]}
                  >
                    <Feather name={route.enabled ? 'bell' : 'bell-off'} size={15} color={route.enabled ? colors.bg : colors.ink} accessibilityHidden />
                    <Text style={[s.small, { color: route.enabled ? colors.bg : colors.ink, fontWeight: '600' }]}>{t('notifications')}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${t('editRoute')}: ${label}`} onPress={() => openEdit(route)} style={[s.routeAction, { backgroundColor: colors.soft }]}>
                    <Feather name="edit-2" size={15} color={colors.ink} accessibilityHidden />
                    <Text style={[s.small, { color: colors.ink, fontWeight: '600' }]}>{t('editRoute')}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${t('deleteRoute')}: ${label}`}
                    onPress={() => confirmDelete(route)}
                    style={[s.routeAction, { backgroundColor: colors.soft }]}
                  >
                    <Feather name="trash-2" size={15} color={colors.ink} accessibilityHidden />
                    <Text style={[s.small, { color: colors.ink, fontWeight: '600' }]}>{t('deleteRoute')}</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
          {editorOpen ? (
            <View style={[s.routePanel, { backgroundColor: colors.surface }]}>
              <Text style={[s.routeTitle, { color: colors.ink }]}>{editingId ? t('editRoute') : t('addRoute')}</Text>
              <TextInput
                accessibilityLabel={t('routeName')}
                placeholder={t('routeNamePlaceholder')}
                placeholderTextColor={colors.muted}
                value={draft.name}
                onChangeText={(name) => setDraft((current) => ({ ...current, name: name.slice(0, 60) }))}
                style={[s.nameInput, { color: colors.ink, backgroundColor: colors.bg }]}
              />
              <StationField label={t('from')} value={draft.from} onChange={(from) => setDraft((current) => ({ ...current, from }))} />
              <StationField label={t('to')} value={draft.to} onChange={(to) => setDraft((current) => ({ ...current, to }))} accent />
              <View style={s.timeRow}>
                <Text style={[s.small, { color: colors.ink }]}>{t('departureTime')}</Text>
                <TextInput
                  accessibilityLabel={t('departureTime')}
                  keyboardType="numbers-and-punctuation"
                  value={draft.departureTime}
                  onChangeText={(departureTime) => setDraft((current) => ({ ...current, departureTime: departureTime.slice(0, 5) }))}
                  placeholder="08:00"
                  placeholderTextColor={colors.muted}
                  style={[s.timeInput, { color: colors.ink, backgroundColor: colors.bg }]}
                />
              </View>
              <Text style={[s.small, { color: colors.muted }]}>{t('warnMinutes')}</Text>
              <View style={s.choices}>
                {[5, 10, 15, 20].map((minutes) => (
                  <Pressable
                    key={minutes}
                    accessibilityRole="button"
                    accessibilityState={{ selected: draft.warnMinutes === minutes }}
                    onPress={() => setDraft((current) => ({ ...current, warnMinutes: minutes }))}
                    style={[s.miniChip, { backgroundColor: draft.warnMinutes === minutes ? colors.ink : colors.bg }]}
                  >
                    <Text style={{ color: draft.warnMinutes === minutes ? colors.bg : colors.ink, fontWeight: '600' }}>{minutes}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={[s.small, { color: colors.muted }]}>{t('walkMinutes')}</Text>
              <View style={s.choices}>
                {[5, 10, 15].map((minutes) => (
                  <Pressable
                    key={minutes}
                    accessibilityRole="button"
                    accessibilityState={{ selected: draft.walkMinutes === minutes }}
                    onPress={() => setDraft((current) => ({ ...current, walkMinutes: minutes }))}
                    style={[s.miniChip, { backgroundColor: draft.walkMinutes === minutes ? colors.ink : colors.bg }]}
                  >
                    <Text style={{ color: draft.walkMinutes === minutes ? colors.bg : colors.ink, fontWeight: '600' }}>{minutes}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: draft.enabled }}
                onPress={() => setDraft((current) => ({ ...current, enabled: !current.enabled }))}
                style={[s.row, { backgroundColor: colors.soft }]}
              >
                <Text style={[s.text, { color: colors.ink, flex: 1 }]}>{t('routeEnabled')}</Text>
                <Toggle value={draft.enabled} />
              </Pressable>
              {editorError ? (
                <Text accessibilityLiveRegion="polite" style={[s.small, { color: colors.accent, fontWeight: '600' }]}>
                  {editorError}
                </Text>
              ) : null}
              <View style={s.editorActions}>
                <Pressable accessibilityRole="button" onPress={closeEditor} style={[s.editorButton, { backgroundColor: colors.soft }]}>
                  <Text style={[s.actionText, { color: colors.ink }]}>{t('cancelAction')}</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={saveDraft} style={[s.editorButton, { backgroundColor: colors.ink, borderColor: colors.ink, borderWidth: 1, flex: 1.4 }]}>
                  <Text style={[s.actionText, { color: colors.bg }]}>{t('saveRoute')}</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable accessibilityRole="button" onPress={openCreate} style={[s.row, { backgroundColor: colors.soft }]}>
              <Text style={[s.text, { color: colors.ink }]}>{t('addRoute')}</Text>
              <Feather name="plus" size={18} color={colors.ink} accessibilityHidden />
            </Pressable>
          )}
          <Text style={[s.label, { color: colors.muted }]}>{t('quietHours')}</Text>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: settings.quietHours.enabled }}
            onPress={() => setSettings({ quietHours: { ...settings.quietHours, enabled: !settings.quietHours.enabled } })}
            style={[s.row, { backgroundColor: colors.surface }]}
          >
            <Text style={[s.text, { color: colors.ink }]}>{t('quietHoursOn')}</Text>
            <Toggle value={settings.quietHours.enabled} />
          </Pressable>
          <Text style={[s.small, { color: colors.muted }]}>{t('quietHoursHelp')}</Text>
          <Pressable accessibilityRole="button" onPress={clearRecent} style={[s.row, { backgroundColor: colors.surface }]}>
            <Text style={[s.text, { color: colors.ink }]}>{t('clearSearch')}</Text>
            <Feather name="rotate-ccw" size={16} color={colors.muted} accessibilityHidden />
          </Pressable>
          <Pressable accessibilityRole="button" onPress={clearData} style={[s.row, { backgroundColor: colors.surface }]}>
            <Text style={[s.text, { color: colors.ink }]}>{t('clearData')}</Text>
            <Feather name="trash-2" size={16} color={colors.muted} accessibilityHidden />
          </Pressable>
          <Text style={[s.label, { color: colors.muted }]}>{t('about')}</Text>
          <Text style={[s.text, { color: colors.ink }]}>SrbijaVoz koncept · {Constants.expoConfig?.version ?? ''}</Text>
          <Text style={[s.small, { color: colors.muted }]}>{t('timetableLastUpdate', { date: timetableUpdateLabel })}</Text>
          <Text style={[s.small, { color: colors.muted }]}>{timetableStatusLabel}</Text>
          <Text style={[s.small, { color: colors.muted }]}>© OpenStreetMap contributors</Text>
          <Pressable accessibilityRole="button" onPress={() => router.push('/diagnostics')} style={[s.row, { backgroundColor: colors.surface }]}>
            <Text style={[s.text, { color: colors.ink }]}>{t('diagnostics')}</Text>
            <Feather name="chevron-right" size={20} color={colors.ink} accessibilityHidden />
          </Pressable>
          <Pressable accessibilityRole="link" onPress={() => void Linking.openURL('https://www.srbijavoz.rs')}>
            <Text style={[s.link, { color: colors.ink }]}>{t('officialLink')}</Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}
const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  h1: { flex: 1, fontSize: 32, fontWeight: '700', color: c.ink, fontFamily: 'Unbounded_700Bold' },
  label: { color: c.muted, fontSize: 13, fontWeight: '600', marginTop: 10 },
  row: { minHeight: 52, backgroundColor: c.surface, borderRadius: 16, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  text: { color: c.ink, fontSize: 15 },
  group: { borderRadius: 18, paddingHorizontal: 16 },
  groupRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  choices: { flexDirection: 'row', gap: 8 },
  miniChip: { minWidth: 48, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  routePanel: { borderRadius: 18, padding: 16, gap: 9 },
  routeHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  routeTitle: { fontSize: 18, fontWeight: '700' },
  small: { fontSize: 12, lineHeight: 17 },
  routeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  routeAction: { minHeight: 38, borderRadius: 12, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  timeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  timeInput: { width: 92, height: 42, borderRadius: 12, paddingHorizontal: 12, textAlign: 'center', fontWeight: '700', fontFamily: 'Onest_700Bold' },
  nameInput: { height: 46, borderRadius: 12, paddingHorizontal: 12, fontSize: 15, fontFamily: 'Onest_400Regular' },
  editorActions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  editorButton: { flex: 1, minHeight: 44, borderRadius: 13, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  actionText: { fontSize: 14, fontWeight: '700' },
  selected: { backgroundColor: c.soft },
  link: { color: c.ink, textDecorationLine: 'underline', paddingVertical: 8 },
});
