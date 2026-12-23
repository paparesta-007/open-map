import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CalendarClock, Compass, Map as MapIcon, Route } from 'lucide-react-native';
import { LIQUID_COLORS, LIQUID_FONT, liquidStyles } from '../theme/liquidGlass';

export type MobileNavTab = 'map' | 'routes' | 'nearby' | 'timetables';

interface BottomTabBarProps {
  activeTab: MobileNavTab;
  bottomInset: number;
  onSelectTab: (tab: MobileNavTab) => void;
}

const TABS: Array<{
  id: MobileNavTab;
  label: string;
  renderIcon: (color: string) => React.ReactNode;
}> = [
  {
    id: 'map',
    label: 'Mappa',
    renderIcon: (color) => <MapIcon size={17} color={color} />,
  },
  {
    id: 'routes',
    label: 'Percorsi',
    renderIcon: (color) => <Route size={17} color={color} />,
  },
  {
    id: 'nearby',
    label: 'Vicino',
    renderIcon: (color) => <Compass size={17} color={color} />,
  },
  {
    id: 'timetables',
    label: 'Orari',
    renderIcon: (color) => <CalendarClock size={17} color={color} />,
  },
];

export const BottomTabBar = React.memo(function BottomTabBar({
  activeTab,
  bottomInset,
  onSelectTab,
}: BottomTabBarProps) {
  return (
    <View
      style={[
        styles.wrapper,
        { bottom: Math.max(12, bottomInset + 8) },
      ]}
      pointerEvents="box-none"
    >
      <View style={[styles.bar, liquidStyles.floatingIsland]}>
        {TABS.map((t) => {
          const active = activeTab === t.id;
          const color = active ? '#FFFFFF' : LIQUID_COLORS.inkMuted;
          return (
            <Pressable
              key={t.id}
              onPress={() => onSelectTab(t.id)}
              style={[styles.tabBtn, active && styles.tabBtnActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              {t.renderIcon(color)}
              <Text
                numberOfLines={1}
                style={[styles.tabLabel, active && styles.tabLabelActive]}
              >
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 14,
    right: 14,
    alignItems: 'center',
    zIndex: 45,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 4,
    gap: 4,
    width: '100%',
    maxWidth: 420,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 40,
    borderRadius: 999,
    paddingHorizontal: 6,
  },
  tabBtnActive: {
    backgroundColor: LIQUID_COLORS.pillActive,
  },
  tabLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11.5,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
  },
  tabLabelActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
