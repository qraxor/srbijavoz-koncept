import React, { useState } from 'react';
import { Alert, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../../src/typography';
import { Feather } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ScreenMotion } from '../../src/motion';
import { c, fontSize, r, useColors } from '../../src/theme';
import { fetchOfficialNews } from '../../src/api';
import { formatNewsDate, type NewsCategory, type NewsFeed } from '../../src/news';
import { useTracked } from '../../src/store';
import { InfoButton, InfoSheet, OfflineBanner, type InfoRow } from '../../src/ui';

const NEWS_KEY = ['official-news'] as const;
const emptyFeed: NewsFeed = { items: [], fetchedAt: null, available: false, isStale: true, failureCode: 'source-unavailable' };

function displayTime(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' }).format(timestamp);
}

export default function OfficialNews() {
  const colors = useColors();
  const { t, i18n } = useTranslation();
  const [infoOpen, setInfoOpen] = useState(false);
  const queryClient = useQueryClient();
  const largeText = useTracked((state) => state.settings.largeText);
  const {
    data = emptyFeed,
    isLoading,
    isRefetching,
    refetch,
  } = useQuery({
    queryKey: NEWS_KEY,
    queryFn: async () => {
      const response = await fetchOfficialNews();
      if (!response.available && response.items.length === 0) {
        const cached = queryClient.getQueryData<NewsFeed>(NEWS_KEY);
        if (cached?.items.length) return { ...cached, available: false, isStale: true, failureCode: response.failureCode };
      }
      return response;
    },
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
  });

  const checkedAt = data.fetchedAt ? displayTime(data.fetchedAt, i18n.language) : null;
  const unavailableText = data.failureCode === 'source-blocked' ? t('newsSourceBlocked') : t('newsUnavailable');
  const statusText = data.available
    ? checkedAt
      ? t('newsUpdated', { time: checkedAt })
      : t('newsSource')
    : data.items.length > 0
      ? checkedAt
        ? t('newsStale', { time: checkedAt })
        : t('newsCached')
      : unavailableText;
  const infoRows: InfoRow[] = [
    { text: t('newsSource'), tone: 'muted' },
    { text: t('newsNoAlerts'), tone: 'warning' },
    { text: t('disclaimer'), tone: 'muted' },
  ];

  const openArticle = (url: string): void => {
    void Linking.openURL(url).catch(() => Alert.alert(t('news'), t('newsUnavailable')));
  };
  const noticeLabel = (category: NewsCategory): string => t(category === 'cancel' ? 'noticeCancel' : category === 'delay' ? 'noticeDelay' : category === 'works' ? 'noticeWorks' : 'noticeInfo');
  const noticeColor = (category: NewsCategory): string => (category === 'cancel' ? colors.accent : category === 'delay' ? colors.warning : colors.muted);
  const openOfficialSite = (): void => {
    void Linking.openURL('https://srbijavoz.rs/vesti/').catch(() => Alert.alert(t('news'), t('newsUnavailable')));
  };

  return (
    <ScreenMotion>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={['top']}>
        <OfflineBanner />
        <ScrollView contentContainerStyle={s.container} refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}>
          <View style={s.head}>
            <Text style={[s.title, { color: colors.ink, fontSize: fontSize(32, largeText) }]}>{t('news')}</Text>
            <InfoButton onPress={() => setInfoOpen(true)} label={t('infoTitle')} />
          </View>
          <InfoSheet visible={infoOpen} onClose={() => setInfoOpen(false)} rows={infoRows} />
          <Text style={[s.intro, { color: colors.muted, fontSize: fontSize(14, largeText) }]}>{t('newsIntro')}</Text>
          <View style={[s.sourceBox, { backgroundColor: colors.surface }]}>
            <Feather name={data.available ? 'check-circle' : 'alert-circle'} size={18} color={data.available ? colors.success : colors.warning} />
            <Text style={[s.status, { color: data.available ? colors.success : colors.warning }]}>{statusText}</Text>
          </View>
          {!data.available && data.items.length === 0 && (
            <Pressable accessibilityRole="button" onPress={() => void refetch()} style={[s.retry, { backgroundColor: colors.soft }]}>
              <Feather name="refresh-cw" size={15} color={colors.ink} />
              <Text style={[s.retryText, { color: colors.ink }]}>{t('retry')}</Text>
            </Pressable>
          )}
          {!data.available && data.failureCode === 'source-blocked' && data.items.length > 0 && <Text style={[s.empty, { color: colors.warning }]}>{t('newsSourceBlocked')}</Text>}
          {!data.available && (
            <Pressable accessibilityRole="link" onPress={openOfficialSite} style={s.officialLink}>
              <Feather name="external-link" size={15} color={colors.accent} />
              <Text style={[s.open, { color: colors.accent }]}>{t('newsOpenOfficialSite')}</Text>
            </Pressable>
          )}
          {isLoading && data.items.length === 0 ? (
            <Text style={[s.empty, { color: colors.muted }]}>{t('loading')}</Text>
          ) : data.items.length === 0 ? (
            data.available && <Text style={[s.empty, { color: colors.muted }]}>{t('newsEmpty')}</Text>
          ) : (
            data.items.map((article) => (
              <Pressable
                key={article.id}
                accessibilityRole="link"
                accessibilityLabel={`${article.title}. ${t('newsOpen')}`}
                onPress={() => openArticle(article.url)}
                style={[s.article, { backgroundColor: colors.surface, borderColor: colors.divider }]}
              >
                <View style={s.articleMeta}>
                  <Text style={[s.date, { color: colors.muted }]}>{formatNewsDate(article.publishedAt, i18n.language)}</Text>
                  <Feather name="external-link" size={16} color={colors.muted} />
                </View>
                {article.category || article.trains?.length ? (
                  <View style={s.noticeRow}>
                    {article.category ? (
                      <Text style={[s.noticeBadge, { color: noticeColor(article.category), borderColor: noticeColor(article.category) }]}>{noticeLabel(article.category)}</Text>
                    ) : null}
                    {article.trains?.map((number) => (
                      <Text key={number} style={[s.trainChip, { color: colors.ink, backgroundColor: colors.soft }]}>
                        #{number}
                      </Text>
                    ))}
                  </View>
                ) : null}
                <Text style={[s.articleTitle, { color: colors.ink, fontSize: fontSize(18, largeText) }]}>{article.title}</Text>
                {!!article.excerpt && <Text style={[s.excerpt, { color: colors.muted, fontSize: fontSize(13, largeText) }]}>{article.excerpt}</Text>}
                <Text style={[s.open, { color: colors.accent }]}>{t('newsOpen')}</Text>
              </Pressable>
            ))
          )}
        </ScrollView>
      </SafeAreaView>
    </ScreenMotion>
  );
}

const s = StyleSheet.create({
  container: { padding: 24, paddingBottom: 36, gap: 12 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { flex: 1, color: c.ink, fontSize: 32, fontWeight: '700', fontFamily: 'Unbounded_700Bold' },
  intro: { color: c.muted, lineHeight: 21 },
  sourceBox: { minHeight: 46, borderRadius: 14, paddingHorizontal: 14, flexDirection: 'row', gap: 9, alignItems: 'center' },
  status: { flex: 1, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  retry: { minHeight: 42, borderRadius: 12, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center' },
  retryText: { fontSize: 13, fontWeight: '600' },
  empty: { textAlign: 'center', paddingVertical: 26, lineHeight: 21 },
  article: { borderWidth: 1, borderRadius: r.card, padding: 16, gap: 9 },
  articleMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  noticeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  noticeBadge: { fontSize: 11, fontWeight: '700', borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  trainChip: { fontSize: 11, fontWeight: '700', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  date: { fontSize: 11, fontWeight: '600' },
  articleTitle: { fontSize: 18, lineHeight: 24, fontWeight: '700' },
  excerpt: { fontSize: 13, lineHeight: 19 },
  open: { fontSize: 13, fontWeight: '700', marginTop: 1 },
  officialLink: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 },
});
