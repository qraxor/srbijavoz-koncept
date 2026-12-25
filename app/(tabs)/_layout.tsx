import { Tabs } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { ColorValue } from 'react-native';
import { useColors } from '../../src/theme';
import { useTranslation } from 'react-i18next';

const icon =
  (name: React.ComponentProps<typeof Feather>['name']) =>
  ({ color }: { color: ColorValue }) => <Feather name={name} size={21} color={color as string} />;

export default function TabsLayout() {
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontFamily: 'Onest_600SemiBold', fontSize: 10, letterSpacing: -0.1, marginTop: 1 },
        tabBarItemStyle: { paddingHorizontal: 0 },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.divider, height: 62, paddingBottom: 6, paddingTop: 5 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('tabSearch'), tabBarIcon: icon('search') }} />
      <Tabs.Screen name="now" options={{ title: t('tabNow'), tabBarIcon: icon('navigation') }} />
      <Tabs.Screen name="schedule" options={{ title: t('tabSchedule'), tabBarIcon: icon('clock') }} />
      <Tabs.Screen name="news" options={{ title: t('tabNews'), tabBarIcon: icon('file-text') }} />
      <Tabs.Screen name="tracked" options={{ title: t('tabTracked'), tabBarIcon: icon('bookmark') }} />
      <Tabs.Screen name="settings" options={{ title: t('tabSettings'), tabBarIcon: icon('settings') }} />
    </Tabs>
  );
}
