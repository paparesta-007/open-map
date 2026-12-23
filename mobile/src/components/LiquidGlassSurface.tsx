import React from 'react';
import {
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { LIQUID_GLASS_CONFIG } from '../theme/liquidGlass';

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
  const intensity = LIQUID_GLASS_CONFIG.blur[variant];
  const overlayBg = LIQUID_GLASS_CONFIG.overlay[variant];
  return (
    <View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          overflow: 'hidden',
          borderRadius,
          ...(borderTopLeftRadius !== undefined ? { borderTopLeftRadius } : null),
          ...(borderTopRightRadius !== undefined ? { borderTopRightRadius } : null),
        },
      ]}
    >
      <BlurView
        tint="light"
        intensity={intensity}
        blurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: overlayBg },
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
  const intensity = LIQUID_GLASS_CONFIG.blur[variant];
  const overlayBg = LIQUID_GLASS_CONFIG.overlay[variant];
  const resolvedRadius =
    borderRadius ??
    (variant === 'floating'
      ? LIQUID_GLASS_CONFIG.radius.pill
      : variant === 'sheet'
        ? LIQUID_GLASS_CONFIG.radius.sheet
        : 0);

  return (
    <View style={[style]} pointerEvents={pointerEvents} onLayout={onLayout}>
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          styles.clipFill,
          { borderRadius: resolvedRadius },
        ]}
      >
        <BlurView
          tint="light"
          intensity={intensity}
          blurMethod="dimezisBlurView"
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: overlayBg },
          ]}
        />
      </View>
      {contentStyle ? <View style={contentStyle}>{children}</View> : children}
    </View>
  );
}

const styles = StyleSheet.create({
  clipFill: {
    overflow: 'hidden',
  },
});
