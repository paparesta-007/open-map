import React from 'react';
import {
  Platform,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { LIQUID_GLASS_CONFIG } from '../theme/liquidGlass';
import { usePlatformTheme } from '../theme/PlatformThemeContext';

export type LiquidGlassVariant = 'sheet' | 'fullPage' | 'floating';

export function LiquidGlassBackdrop({
  variant = 'sheet',
  borderRadius = 0,
  borderTopLeftRadius,
  borderTopRightRadius,
}: {
  variant?: LiquidGlassVariant;
  borderRadius?: number;
  borderTopLeftRadius?: number;
  borderTopRightRadius?: number;
}) {
  const radiusStyle = {
    borderRadius,
    ...(borderTopLeftRadius !== undefined ? { borderTopLeftRadius } : null),
    ...(borderTopRightRadius !== undefined ? { borderTopRightRadius } : null),
  };

  const { palette } = usePlatformTheme();
  const intensity = LIQUID_GLASS_CONFIG.blur[variant];
  const overlayColor = palette.isDark
    ? variant === 'floating'
      ? 'rgba(28, 28, 30, 0.78)'
      : variant === 'sheet'
        ? 'rgba(22, 22, 24, 0.88)'
        : 'rgba(11, 11, 13, 0.94)'
    : LIQUID_GLASS_CONFIG.overlay[variant];
  const showRim = variant === 'floating' || variant === 'sheet';

  const useNativeBlur = Platform.OS === 'ios' || variant === 'floating';

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clipFill, radiusStyle]}>
      {useNativeBlur && (
        <BlurView
          intensity={intensity}
          tint={palette.isDark ? 'dark' : 'light'}
          blurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
          style={StyleSheet.absoluteFill}
        />
      )}
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: overlayColor },
          showRim &&
            variant === 'floating' && [
              styles.floatingRim,
              palette.isDark && styles.floatingRimDark,
            ],
          showRim &&
            variant === 'sheet' && [
              styles.sheetRim,
              palette.isDark && styles.sheetRimDark,
            ],
          radiusStyle,
        ]}
      />
    </View>
  );
}

interface LiquidGlassSurfaceProps {
  variant?: LiquidGlassVariant;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  pointerEvents?: ViewProps['pointerEvents'];
  onLayout?: (e: LayoutChangeEvent) => void;
  children?: React.ReactNode;
}

export function LiquidGlassSurface({
  variant = 'sheet',
  borderRadius,
  style,
  contentStyle,
  pointerEvents,
  onLayout,
  children,
}: LiquidGlassSurfaceProps) {
  const resolvedRadius =
    borderRadius ??
    (variant === 'floating'
      ? LIQUID_GLASS_CONFIG.radius.pill
      : variant === 'sheet'
        ? LIQUID_GLASS_CONFIG.radius.sheet
        : 0);

  return (
    <View style={style} pointerEvents={pointerEvents} onLayout={onLayout}>
      <LiquidGlassBackdrop variant={variant} borderRadius={resolvedRadius} />
      {contentStyle ? <View style={contentStyle}>{children}</View> : children}
    </View>
  );
}

const styles = StyleSheet.create({
  clipFill: {
    overflow: 'hidden',
  },
  floatingRim: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.85)',
  },
  floatingRimDark: {
    borderColor: 'rgba(255, 255, 255, 0.14)',
  },
  sheetRim: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255, 255, 255, 0.90)',
  },
  sheetRimDark: {
    borderTopColor: 'rgba(255, 255, 255, 0.12)',
  },
});
