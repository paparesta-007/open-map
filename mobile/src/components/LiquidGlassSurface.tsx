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

export type LiquidGlassVariant = 'sheet' | 'fullPage' | 'floating';

function resolveAndroidFrostedGlass(variant: LiquidGlassVariant): string {
  if (variant === 'floating') return 'rgba(255, 255, 255, 0.86)';
  if (variant === 'fullPage') return 'rgba(255, 255, 255, 0.80)';
  return 'rgba(255, 255, 255, 0.84)';
}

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
  const radiusStyle = {
    borderRadius,
    ...(borderTopLeftRadius !== undefined ? { borderTopLeftRadius } : null),
    ...(borderTopRightRadius !== undefined ? { borderTopRightRadius } : null),
  };

  if (Platform.OS === 'ios') {
    return (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clipFill, radiusStyle]}>
          <BlurView tint="light" intensity={intensity} style={StyleSheet.absoluteFill} />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: overlayBg }]} />
        </View>
    );
  }

  return (
      <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.clipFill,
            radiusStyle,
          ]}
      >
        <BlurView
            tint="light"
            intensity={intensity}
            experimentalBlurMethod="dimezisBlurView"
            style={StyleSheet.absoluteFill}
        />
        <View style={[StyleSheet.absoluteFill, { backgroundColor: resolveAndroidFrostedGlass(variant) }]} />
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
      <View style={style} pointerEvents={pointerEvents} onLayout={onLayout}>
        {Platform.OS === 'ios' ? (
            <View
                pointerEvents="none"
                style={[StyleSheet.absoluteFill, styles.clipFill, { borderRadius: resolvedRadius }]}
            >
              <BlurView tint="light" intensity={intensity} style={StyleSheet.absoluteFill} />
              <View style={[StyleSheet.absoluteFill, { backgroundColor: overlayBg }]} />
            </View>
        ) : (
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
                  experimentalBlurMethod="dimezisBlurView"
                  style={StyleSheet.absoluteFill}
              />
              <View
                  style={[
                    StyleSheet.absoluteFill,
                    { backgroundColor: resolveAndroidFrostedGlass(variant) },
                  ]}
              />
            </View>
        )}
        {contentStyle ? <View style={contentStyle}>{children}</View> : children}
      </View>
  );
}

const styles = StyleSheet.create({
  clipFill: {
    overflow: 'hidden',
  },
});
