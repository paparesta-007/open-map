import React, { useEffect, useRef, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { VehicleTrackingMode } from '@livetracking/shared';
import {
  CalendarClock,
  Compass,
  LocateFixed,
  Map as MapIcon,
  Route,
  X,
} from 'lucide-react-native';
import { LIQUID_COLORS, LIQUID_FONT, liquidStyles } from '../theme/liquidGlass';
import type { MobileMapStyle } from './MapLibreWebView';
import { LiquidGlassBackdrop } from './LiquidGlassSurface';

export type MobileNavTab = 'map' | 'routes' | 'nearby' | 'timetables';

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

const TABS: Array<{
  id: MobileNavTab;
  label: string;
  renderIcon: (color: string) => React.ReactNode;
}> = [
  {
    id: 'map',
    label: 'Mappa',
    renderIcon: (color) => <MapIcon size={16} color={color} />,
  },
  {
    id: 'routes',
    label: 'Percorsi',
    renderIcon: (color) => <Route size={16} color={color} />,
  },
  {
    id: 'nearby',
    label: 'Vicino',
    renderIcon: (color) => <Compass size={16} color={color} />,
  },
  {
    id: 'timetables',
    label: 'Orari',
    renderIcon: (color) => <CalendarClock size={16} color={color} />,
  },
];

const MAP_STYLE_OPTIONS: Array<{ id: MobileMapStyle; label: string }> = [
  { id: 'normal', label: 'Normale' },
  { id: 'satellite', label: 'Satellite' },
  { id: '3d', label: '3D' },
];

const TRACKING_OPTIONS: Array<{ id: VehicleTrackingMode; label: string }> = [
  { id: 'normal', label: 'Normale' },
  { id: 'fast', label: 'Fast' },
  { id: 'livesim', label: 'LiveSim' },
];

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
  const [barWidth, setBarWidth] = useState(0);
  const slideAnim = useRef(new Animated.Value(0)).current;
  const activeIdx = Math.max(
    0,
    TABS.findIndex((t) => t.id === activeTab),
  );
  const segWidth = barWidth > 16 ? (barWidth - 8) / TABS.length : 0;

  useEffect(() => {
    if (segWidth <= 0) return;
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
        styles.wrapper,
        { bottom: Math.max(10, bottomInset + 6) },
      ]}
      pointerEvents="box-none"
    >
      {/* Web-identical Floating Liquid Glass Map Options Sheet above dock */}
      {optionsOpen && activeTab === 'map' && (
        <View style={styles.optionsSheet}>
          <LiquidGlassBackdrop variant="sheet" borderRadius={26} />
          <View style={styles.optionsHeader}>
            <View>
              <Text style={styles.optionsTitle}>Opzioni mappa</Text>
              <Text style={styles.optionsSub}>
                {totalVehicles.toLocaleString('it-IT')} mezzi live · {totalActiveLayers} livelli
              </Text>
            </View>
            <Pressable
              onPress={onToggleOptions}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Chiudi opzioni mappa"
              style={({ pressed }) => [styles.optionsCloseBtn, pressed && { opacity: 0.72 }]}
            >
              <X size={16} color={LIQUID_COLORS.inkMuted} />
            </Pressable>
          </View>

          {onChangeMapStyle && (
            <View style={[liquidStyles.glassWell, styles.optionsWell]}>
              {MAP_STYLE_OPTIONS.map((opt) => {
                const active = mapStyle === opt.id;
                return (
                  <Pressable
                    key={opt.id}
                    onPress={() => onChangeMapStyle(opt.id)}
                    style={({ pressed }) => [
                      styles.wellSegBtn,
                      active && liquidStyles.activeSeg,
                      pressed && { opacity: 0.72 },
                    ]}
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[styles.wellSegText, active && styles.wellSegTextActive]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {onChangeTrackingMode && (
            <View style={styles.trackingSection}>
              <Text style={styles.trackingHeading}>Fluidità mappa</Text>
              <View style={liquidStyles.glassWell}>
                {TRACKING_OPTIONS.map((m) => {
                  const active = trackingMode === m.id;
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => onChangeTrackingMode(m.id)}
                      style={({ pressed }) => [
                        styles.wellSegBtn,
                        active && liquidStyles.activeSeg,
                        pressed && { opacity: 0.72 },
                      ]}
                      accessibilityState={{ selected: active }}
                    >
                      <Text style={[styles.wellSegText, active && styles.wellSegTextActive]}>
                        {m.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
        </View>
      )}

      {/* Apple iOS 26 Floating Liquid Glass Capsule Dock + Separated 50x50 GPS Island */}
      <View style={styles.dockRow} pointerEvents="box-none">
        <View
          onLayout={(e) => setBarWidth(e.nativeEvent.layout.width)}
          style={[styles.bar, liquidStyles.floatingIsland]}
        >
          <LiquidGlassBackdrop variant="floating" borderRadius={999} />
          {segWidth > 0 && (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.slidingPill,
                liquidStyles.activeSeg,
                {
                  width: segWidth,
                  transform: [{ translateX: slideAnim }],
                },
              ]}
            />
          )}

          {TABS.map((t) => {
            const active = activeTab === t.id;
            const color = active ? LIQUID_COLORS.inkPrimary : LIQUID_COLORS.inkSubtle;
            return (
              <Pressable
                key={t.id}
                onPress={() => onSelectTab(t.id)}
                style={({ pressed }) => [
                  styles.tabBtn,
                  segWidth === 0 && active && styles.tabBtnFallbackActive,
                  pressed && { opacity: 0.72 },
                ]}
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

        {onLocateMe && activeTab === 'map' && (
          <Pressable
            onPress={onLocateMe}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.gpsBtn,
              liquidStyles.floatingIsland,
              locatingUser && styles.gpsBtnActive,
              pressed && { opacity: 0.72 },
            ]}
            accessibilityLabel="Centra sulla mia posizione"
          >
            {!locatingUser && <LiquidGlassBackdrop variant="floating" borderRadius={999} />}
            <LocateFixed
              size={20}
              color={locatingUser ? '#FFFFFF' : LIQUID_COLORS.inkPrimary}
            />
          </Pressable>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 45,
    gap: 8,
  },
  dockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bar: {
    flex: 1,
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    height: 50,
    padding: 4,
    borderRadius: 999,
  },
  slidingPill: {
    position: 'absolute',
    top: 4,
    bottom: 4,
    left: 4,
    borderRadius: 999,
  },
  tabBtn: {
    flex: 1,
    zIndex: 2,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minHeight: 44,
    borderRadius: 999,
    paddingHorizontal: 4,
  },
  tabBtnFallbackActive: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
  },
  tabLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '500',
    color: LIQUID_COLORS.inkSubtle,
  },
  tabLabelActive: {
    color: LIQUID_COLORS.inkPrimary,
    fontWeight: '600',
  },
  gpsBtn: {
    width: 50,
    height: 50,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gpsBtnActive: {
    backgroundColor: LIQUID_COLORS.accent,
    borderColor: LIQUID_COLORS.accent,
  },
  optionsSheet: {
    backgroundColor: Platform.OS === 'android' ? '#FFFFFF' : 'rgba(255,255,255,0.92)',
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.88)',
    padding: 16,
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 14,
  },
  optionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  optionsTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    fontWeight: '600',
    color: LIQUID_COLORS.inkPrimary,
  },
  optionsSub: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    color: LIQUID_COLORS.inkMuted,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  optionsCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 999,
    backgroundColor: 'rgba(15,23,42,0.06)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionsWell: {
    marginBottom: 12,
  },
  wellSegBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: 12,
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
