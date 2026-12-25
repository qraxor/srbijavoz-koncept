import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './typography';
import { useTranslation } from 'react-i18next';
import { useColors } from './theme';

function BoundaryFallback({ onRetry }: { onRetry: () => void }) {
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <View style={[s.container, { backgroundColor: colors.bg }]} accessibilityRole="alert">
      <Text style={[s.title, { color: colors.ink }]}>{t('errorTitle')}</Text>
      <Text style={[s.body, { color: colors.muted }]}>{t('errorBody')}</Text>
      <Pressable accessibilityRole="button" onPress={onRetry} style={[s.button, { backgroundColor: colors.accent }]}>
        <Text style={s.buttonText}>{t('errorRetry')}</Text>
      </Pressable>
    </View>
  );
}

type State = { hasError: boolean };

/** Catches render errors in any route and offers an in-place retry without losing saved data. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return <BoundaryFallback onRetry={() => this.setState({ hasError: false })} />;
    }
    return this.props.children;
  }
}

const s = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', textAlign: 'center', fontFamily: 'Unbounded_700Bold' },
  body: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  button: { marginTop: 8, minHeight: 48, borderRadius: 14, paddingHorizontal: 24, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
