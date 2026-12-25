import { Tabs } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { ColorValue } from 'react-native';
import { useColors } from '../../src/theme';
import { useTranslation } from 'react-i18next';

const icon =
  (name: React.ComponentProps<typeof Feather>['name']) =>
  ({ color }: { color: ColorValue }) => <Feather name={name} size={22} color={color as string} />;

export default function TabsLayout() {
  const colors = useColors();
  const { t } = useTranslation();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarLabelStyle: { fontFamily: 'Onest_600SemiBold', fontSize: 11 },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.divider, height: 64, paddingBottom: 8, paddingTop: 6 },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('search'), tabBarIcon: icon('search') }} />
      <Tabs.Screen name="now" options={{ title: t('sadaPolazim'), tabBarIcon: icon('navigation') }} />
      <Tabs.Screen name="schedule" options={{ title: t('schedule'), tabBarIcon: icon('clock') }} />
      <Tabs.Screen name="news" options={{ title: t('news'), tabBarIcon: icon('file-text') }} />
      <Tabs.Screen name="tracked" options={{ title: t('tracked'), tabBarIcon: icon('bookmark') }} />
      <Tabs.Screen name="settings" options={{ title: t('settings'), tabBarIcon: icon('settings') }} />
    </Tabs>
  );
}
