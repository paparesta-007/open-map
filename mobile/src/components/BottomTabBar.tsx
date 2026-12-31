import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import type { VehicleTrackingMode } from '@livetracking/shared';
import {
  CalendarClock,
  Home,
  LocateFixed,
  Map as MapIcon,
  Route,
  TrainFront,
  X,
} from 'lucide-react-native';
import { LIQUID_COLORS, LIQUID_FONT, liquidStyles } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import { AnimatedSegmentedControl } from './AnimatedSegmentedControl';
import type { MobileMapStyle } from './MapLibreWebView';
import {
  LiquidActivePill,
  LiquidGlassBackdrop,
  LiquidGlassPressable,
} from './LiquidGlassSurface';

export type MobileNavTab = 'home' | 'map' | 'routes' | 'stations' | 'nearby' | 'timetables';

interface BottomTabBarProps {
  activeTab: MobileNavTab;
  bottomInset: number;
  onSelectTab: (tab: MobileNavTab) => void;
  onLocateMe?: () => void;
  locatingUser?: boolean;
  mapStyle?: MobileMapStyle;
  onChangeMapStyle?: (s: MobileMapStyle) => void;
  trackingMode?: VehicleTrackingMode;
  onChangeTrackingMode?: (m: VehicleTrackingMode) => void;
  totalVehicles?: number;
  totalActiveLayers?: number;
  optionsOpen?: boolean;
  onToggleOptions?: () => void;
}

const TABS: {
  id: MobileNavTab;
  label: string;
  renderIcon: (color: string, focused?: boolean) => React.ReactNode;
}[] = [
  {
    id: 'home',
    label: 'Home',
    renderIcon: (color, focused) => (
      <Home
        size={18}
        color={color}
        strokeWidth={focused ? 2.3 : 1.85}
        fill={focused ? color : 'none'}
        fillOpacity={focused ? 0.22 : 0}
      />
    ),
  },
  {
    id: 'map',
    label: 'Mappa',
    renderIcon: (color, focused) => (
      <MapIcon
        size={18}
        color={color}
        strokeWidth={focused ? 2.3 : 1.85}
        fill={focused ? color : 'none'}
        fillOpacity={focused ? 0.2 : 0}
      />
    ),
  },
  {
    id: 'routes',
    label: 'Percorsi',
    renderIcon: (color, focused) => (
      <Route size={18} color={color} strokeWidth={focused ? 2.4 : 1.85} />
    ),
  },
  {
    id: 'stations',
    label: 'Stazioni',
    renderIcon: (color, focused) => (
      <TrainFront
        size={18}
        color={color}
        strokeWidth={focused ? 2.3 : 1.85}
        fill={focused ? color : 'none'}
        fillOpacity={focused ? 0.18 : 0}
      />
    ),
  },
  {
    id: 'timetables',
    label: 'Orari',
    renderIcon: (color, focused) => (
      <CalendarClock
        size={18}
        color={color}
        strokeWidth={focused ? 2.3 : 1.85}
        fill={focused ? color : 'none'}
        fillOpacity={focused ? 0.18 : 0}
      />
    ),
  },
];

const MAP_STYLE_OPTIONS: { id: MobileMapStyle; label: string }[] = [
  { id: 'normal', label: 'Normale' },
  { id: 'satellite', label: 'Satellite' },
  { id: '3d', label: '3D' },
];

const TRACKING_OPTIONS: { id: VehicleTrackingMode; label: string }[] = [
  { id: 'normal', label: 'Normale' },
  { id: 'fast', label: 'Fast' },
  { id: 'livesim', label: 'LiveSim' },
];

function M3TabItem({
  active,
  label,
  renderIcon,
  onPress,
  pillBg,
  activeIconColor,
  inactiveIconColor,
  activeLabelColor,
  inactiveLabelColor,
}: {
  active: boolean;
  label: string;
  renderIcon: (color: string, focused?: boolean) => React.ReactNode;
  onPress: () => void;
  pillBg: string;
  activeIconColor: string;
  inactiveIconColor: string;
  activeLabelColor: string;
  inactiveLabelColor: string;
}) {
  const [anim] = useState(() => new Animated.Value(active ? 1 : 0));

  useEffect(() => {
    Animated.spring(anim, {
      toValue: active ? 1 : 0,
      useNativeDriver: true,
      tension: 210,
      friction: 22,
    }).start();
  }, [active, anim]);

  const iconColor = active ? activeIconColor : inactiveIconColor;
  const pillScaleX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 1],
  });
  const pillScaleY = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.7, 1],
  });

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.m3TabBtn, pressed && styles.m3TabPressed]}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
    >
      <View style={styles.m3IconPillOuter}>
        <Animated.View
          pointerEvents="none"
          style={[
            styles.m3IconPillBg,
            {
              backgroundColor: pillBg,
              opacity: anim,
              transform: [{ scaleX: pillScaleX }, { scaleY: pillScaleY }],
            },
          ]}
        />
        {renderIcon(iconColor, active)}
      </View>
      <Text
        numberOfLines={1}
        style={[
          styles.m3TabLabel,
          { color: active ? activeLabelColor : inactiveLabelColor },
          active && styles.m3TabLabelActive,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export const BottomTabBar = React.memo(function BottomTabBar({
  activeTab,
  bottomInset,
  onSelectTab,
  onLocateMe,
  locatingUser = false,
  mapStyle = 'normal',
  onChangeMapStyle,
  trackingMode = 'normal',
  onChangeTrackingMode,
  totalVehicles = 0,
  totalActiveLayers = 0,
  optionsOpen = false,
  onToggleOptions,
}: BottomTabBarProps) {
  const { isAndroid, palette } = usePlatformTheme();
  const [barWidth, setBarWidth] = useState(0);
  const slideAnim = useRef(new Animated.Value(0)).current;
  const activeIdx = TABS.findIndex((t) => t.id === activeTab);
  const showSlidingPill = activeIdx >= 0;
  const segWidth = barWidth > 16 ? (barWidth - 8) / TABS.length : 0;

  useEffect(() => {
    if (segWidth <= 0 || activeIdx < 0) return;
    Animated.spring(slideAnim, {
      toValue: activeIdx * segWidth,
      useNativeDriver: true,
      tension: 190,
      friction: 22,
    }).start();
  }, [activeIdx, segWidth, slideAnim]);

  return (
    <View
      style={[
        isAndroid ? styles.m3Wrapper : styles.wrapper,
        !isAndroid && { bottom: Math.max(10, bottomInset + 6) },
      ]}
      pointerEvents="box-none"
    >
      {/* Floating Apple Liquid Glass Map Options Sheet above dock */}
      {optionsOpen && activeTab === 'map' && (
        <View style={[styles.optionsShadow, isAndroid && styles.m3OptionsPad]}>
          <View style={styles.optionsSheet}>
            <LiquidGlassBackdrop variant="panel" borderRadius={26} />
            <View style={styles.optionsHeader}>
              <View>
                <Text style={[styles.optionsTitle, { color: palette.text }]}>
                  Opzioni mappa
                </Text>
                {totalVehicles > 0 && (
                  <Text style={[styles.optionsSub, { color: palette.textMuted }]}>
                    {totalVehicles.toLocaleString('it-IT')} mezzi live
                    {totalActiveLayers > 0 ? ` · ${totalActiveLayers} livelli` : ''}
                  </Text>
                )}
              </View>
              <Pressable
                onPress={onToggleOptions}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Chiudi opzioni mappa"
                style={({ pressed }) => [
                  styles.optionsCloseBtn,
                  { backgroundColor: palette.well },
                  pressed && { opacity: 0.72 },
                ]}
              >
                <X size={16} color={palette.textMuted} />
              </Pressable>
            </View>

            {onChangeMapStyle && (
              <View style={styles.optionsWell}>
                <AnimatedSegmentedControl
                  options={MAP_STYLE_OPTIONS}
                  value={mapStyle}
                  onChange={(id) => onChangeMapStyle(id as MobileMapStyle)}
                  isAndroid={isAndroid}
                  trackBg={palette.well}
                  activeBg={
                    isAndroid
                      ? palette.accentSoft
                      : palette.isDark
                        ? 'rgba(255, 255, 255, 0.16)'
                        : '#FFFFFF'
                  }
                  activeTextColor={isAndroid ? palette.accentSoftFg : palette.text}
                  inactiveTextColor={palette.textMuted}
                  height={40}
                  radius={999}
                />
              </View>
            )}

            {onChangeTrackingMode && (
              <View style={styles.trackingSection}>
                <Text style={[styles.trackingHeading, { color: palette.textMuted }]}>
                  Fluidità mappa
                </Text>
                <AnimatedSegmentedControl
                  options={TRACKING_OPTIONS}
                  value={trackingMode}
                  onChange={(id) => onChangeTrackingMode(id as VehicleTrackingMode)}
                  isAndroid={isAndroid}
                  trackBg={palette.well}
                  activeBg={
                    isAndroid
                      ? palette.accentSoft
                      : palette.isDark
                        ? 'rgba(255, 255, 255, 0.16)'
                        : '#FFFFFF'
                  }
                  activeTextColor={isAndroid ? palette.accentSoftFg : palette.text}
                  inactiveTextColor={palette.textMuted}
                  height={40}
                  radius={999}
                />
              </View>
            )}
          </View>
        </View>
      )}

      {isAndroid ? (
        /* Material 3 Floating GPS button (on Map) + Flat Anchored Navigation Bar */
        <>
          {onLocateMe && activeTab === 'map' && (
            <View style={styles.m3GpsRow} pointerEvents="box-none">
              <Pressable
                onPress={onLocateMe}
                accessibilityRole="button"
                accessibilityLabel="Centra sulla mia posizione"
                style={({ pressed }) => [
                  styles.m3GpsBtn,
                  {
                    backgroundColor: locatingUser ? palette.accent : palette.accentSoft,
                    borderColor: palette.border,
                  },
                  pressed && { opacity: 0.78 },
                ]}
              >
                <LocateFixed
                  size={20}
                  color={locatingUser ? palette.accentFg : palette.accentSoftFg}
                />
              </Pressable>
            </View>
          )}
          <View
            style={[
              styles.m3NavBar,
              {
                backgroundColor: palette.surfaceAlt,
                paddingBottom: Math.max(12, bottomInset + 6),
              },
            ]}
          >
            {TABS.map((t) => (
              <M3TabItem
                key={t.id}
                active={activeTab === t.id}
                label={t.label}
                renderIcon={t.renderIcon}
                onPress={() => onSelectTab(t.id)}
                pillBg={palette.accentSoft}
                activeIconColor={palette.accentSoftFg}
                inactiveIconColor={palette.textMuted}
                activeLabelColor={palette.text}
                inactiveLabelColor={palette.textMuted}
              />
            ))}
          </View>
        </>
      ) : (
        /* Apple iOS 26 Floating Liquid Glass Capsule Dock + Separated 52x52 GPS Island */
        <View style={styles.dockRow} pointerEvents="box-none">
          <View
            style={[
              styles.barShadow,
              liquidStyles.floatingIsland,
              {
                elevation: 0,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: palette.isDark
                  ? 'rgba(255, 255, 255, 0.14)'
                  : 'rgba(0, 0, 0, 0.08)',
              },
            ]}
          >
            <View
              onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
              style={styles.bar}
            >
              <LiquidGlassBackdrop variant="nav" borderRadius={999} />
              {segWidth > 0 && showSlidingPill && (
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.slidingPill,
                    {
                      width: segWidth,
                      backgroundColor: 'transparent',
                      overflow: 'hidden',
                      elevation: 0,
                      shadowColor: palette.isDark ? '#FFFFFF' : '#000000',
                      shadowOpacity: palette.isDark ? 0.16 : 0.10,
                      shadowRadius: palette.isDark ? 12 : 8,
                      transform: [{ translateX: slideAnim }],
                    },
                  ]}
                >
                  <LiquidActivePill borderRadius={999} isDark={palette.isDark} />
                </Animated.View>
              )}

              {TABS.map((t) => {
                const active = activeTab === t.id;
                const activeColor = palette.isDark ? '#FFFFFF' : palette.accent;
                const color = active ? activeColor : palette.textMuted;
                return (
                  <Pressable
                    key={t.id}
                    onPress={() => onSelectTab(t.id)}
                    style={({ pressed }) => [
                      styles.tabBtn,
                      segWidth === 0 &&
                        active && {
                          backgroundColor: palette.isDark
                            ? 'rgba(255, 255, 255, 0.20)'
                            : 'rgba(255, 255, 255, 0.88)',
                        },
                      pressed && { transform: [{ scale: 0.94 }], opacity: 0.88 },
                    ]}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                  >
                    {t.renderIcon(color)}
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.tabLabel,
                        { color: palette.textMuted },
                        active && { color: activeColor, fontWeight: '600' },
                      ]}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {onLocateMe && activeTab === 'map' && (
            <LiquidGlassPressable
              onPress={onLocateMe}
              accessibilityRole="button"
              accessibilityLabel="Centra sulla mia posizione"
              style={[
                styles.gpsShadow,
                liquidStyles.floatingIsland,
                {
                  elevation: 0,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: palette.isDark
                    ? 'rgba(255, 255, 255, 0.14)'
                    : 'rgba(0, 0, 0, 0.08)',
                },
                locatingUser && { backgroundColor: palette.accent },
                styles.gpsBtn,
              ]}
            >
              {!locatingUser && <LiquidGlassBackdrop variant="pill" borderRadius={999} />}
              <LocateFixed
                size={20}
                color={locatingUser ? palette.accentFg : palette.text}
              />
            </LiquidGlassPressable>
          )}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 14,
    right: 14,
    zIndex: 45,
    gap: 10,
  },
  m3Wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 45,
    gap: 10,
  },
  m3OptionsPad: {
    marginHorizontal: 14,
  },
  m3GpsRow: {
    alignItems: 'flex-end',
    paddingHorizontal: 16,
    marginBottom: 4,
  },
  m3GpsBtn: {
    width: 48,
    height: 48,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 5,
  },
  m3NavBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 10,
    paddingHorizontal: 8,
  },
  m3TabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: 16,
    overflow: 'hidden',
    paddingVertical: 2,
  },
  m3TabPressed: {
    opacity: 0.72,
  },
  m3IconPillOuter: {
    width: 56,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  m3IconPillBg: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 15,
    backgroundColor: '#C6E7D4',
  },
  m3TabLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '500',
  },
  m3TabLabelActive: {
    fontWeight: '700',
  },
  dockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  barShadow: {
    flex: 1,
    borderRadius: 999,
    borderWidth: 0,
  },
  bar: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    height: 54,
    padding: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  slidingPill: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  tabBtn: {
    flex: 1,
    zIndex: 2,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minHeight: 46,
    borderRadius: 999,
    paddingHorizontal: 2,
  },
  tabBtnFallbackActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
  },
  tabLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  tabLabelActive: {
    color: LIQUID_COLORS.accent,
    fontWeight: '600',
  },
  gpsShadow: {
    width: 52,
    height: 52,
    borderRadius: 999,
    borderWidth: 0,
  },
  gpsBtn: {
    width: 52,
    height: 52,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  gpsBtnActive: {
    backgroundColor: LIQUID_COLORS.accent,
  },
  optionsShadow: {
    borderRadius: 26,
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  optionsSheet: {
    position: 'relative',
    borderRadius: 26,
    overflow: 'hidden',
    padding: 16,
  },
  optionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  optionsTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 16,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.2,
  },
  optionsSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12.5,
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  optionsCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: LIQUID_COLORS.well,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionsWell: {
    marginBottom: 14,
  },
  wellSegBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  wellSegText: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  wellSegTextActive: {
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  trackingSection: {
    gap: 8,
  },
  trackingHeading: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: -0.1,
    color: LIQUID_COLORS.inkMuted,
    paddingHorizontal: 4,
  },
});
