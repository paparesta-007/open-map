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

export type LiquidGlassVariant = 'sheet' | 'fullPage' | 'floating';

const VARIANT_CONFIG: Record<
  LiquidGlassVariant,
  { intensity: number; overlayBg: string }
> = {
  sheet: {
    intensity: 45,
    overlayBg: 'rgba(255,255,255,0.92)',
  },
  fullPage: {
    intensity: 55,
    overlayBg: 'rgba(248,250,252,0.92)',
  },
  floating: {
    intensity: 38,
    overlayBg: 'rgba(255,255,255,0.84)',
  },
};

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
  const cfg = VARIANT_CONFIG[variant];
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
        intensity={cfg.intensity}
        blurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: cfg.overlayBg },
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
  const cfg = VARIANT_CONFIG[variant];
  const resolvedRadius =
    borderRadius ??
    (variant === 'floating' ? 999 : variant === 'sheet' ? 28 : 0);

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
          intensity={cfg.intensity}
          blurMethod="dimezisBlurView"
          style={StyleSheet.absoluteFill}
        />
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: cfg.overlayBg },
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
