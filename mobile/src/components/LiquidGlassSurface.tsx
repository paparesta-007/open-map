import React from 'react';
import {
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { LIQUID_GLASS_CONFIG } from '../theme/liquidGlass';

export type LiquidGlassVariant = 'sheet' | 'fullPage' | 'floating';

function resolveCleanSurfaceColor(variant: LiquidGlassVariant): string {
  if (variant === 'fullPage') return '#F2F4F7';
  return '#FFFFFF';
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
  const radiusStyle = {
    borderRadius,
    ...(borderTopLeftRadius !== undefined ? { borderTopLeftRadius } : null),
    ...(borderTopRightRadius !== undefined ? { borderTopRightRadius } : null),
  };

  return (
      <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.clipFill,
            radiusStyle,
            { backgroundColor: resolveCleanSurfaceColor(variant) },
          ]}
      />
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
        <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              styles.clipFill,
              {
                borderRadius: resolvedRadius,
                backgroundColor: resolveCleanSurfaceColor(variant),
              },
            ]}
        />
        {contentStyle ? <View style={contentStyle}>{children}</View> : children}
      </View>
  );
}

const styles = StyleSheet.create({
  clipFill: {
    overflow: 'hidden',
  },
});
