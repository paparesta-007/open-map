import React, { useEffect, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { LIQUID_FONT } from '../theme/liquidGlass';
import { LiquidActivePill } from './LiquidGlassSurface';

export interface SegmentedOption {
  id: string;
  label: string;
}

interface AnimatedSegmentedControlProps {
  options: SegmentedOption[];
  value: string;
  onChange: (id: string) => void;
  isAndroid: boolean;
  trackBg?: string;
  activeBg?: string;
  activeTextColor?: string;
  inactiveTextColor?: string;
  height?: number;
  radius?: number;
  /** Optional normalized 0..N-1 animated progress driven by an external swipe carousel. */
  progress?: Animated.AnimatedInterpolation<number>;
}

export function AnimatedSegmentedControl({
  options,
  value,
  onChange,
  isAndroid,
  trackBg,
  activeBg,
  activeTextColor,
  inactiveTextColor,
  height,
  radius,
  progress,
}: AnimatedSegmentedControlProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const pad = isAndroid ? 4 : 2;
  const segWidth = trackWidth > pad * 2 && options.length > 0
    ? (trackWidth - pad * 2) / options.length
    : 0;

  const [slideAnim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (segWidth <= 0) return;
    Animated.spring(slideAnim, {
      toValue: activeIdx * segWidth,
      useNativeDriver: true,
      tension: 210,
      friction: 24,
    }).start();
  }, [activeIdx, segWidth, slideAnim]);

  const resolvedTrackBg =
    trackBg ?? (isAndroid ? '#E3EBE6' : 'rgba(118, 118, 128, 0.12)');
  const resolvedActiveBg = activeBg ?? (isAndroid ? '#C6E7D4' : '#FFFFFF');
  const resolvedActiveText =
    activeTextColor ?? (isAndroid ? '#0C3824' : '#000000');
  const resolvedInactiveText =
    inactiveTextColor ?? (isAndroid ? '#4B5751' : '#000000');
  const resolvedHeight = height ?? (isAndroid ? 40 : 34);
  const resolvedRadius = radius ?? (isAndroid ? 999 : 9);
  const innerRadius = isAndroid ? 999 : Math.max(6, resolvedRadius - 2);

  return (
    <View
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0 && w !== trackWidth) {
          setTrackWidth(w);
          const sw = (w - pad * 2) / Math.max(1, options.length);
          slideAnim.setValue(activeIdx * sw);
        }
      }}
      style={[
        styles.track,
        {
          backgroundColor: resolvedTrackBg,
          borderRadius: resolvedRadius,
          padding: pad,
          height: resolvedHeight,
        },
      ]}
      accessibilityRole="tablist"
    >
      {segWidth > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              top: pad,
              bottom: pad,
              left: pad,
              width: segWidth,
              borderRadius: innerRadius,
              overflow: 'hidden',
              backgroundColor: isAndroid ? resolvedActiveBg : 'transparent',
              transform: [
                {
                  translateX:
                    progress && options.length > 1
                      ? progress.interpolate({
                          inputRange: [0, options.length - 1],
                          outputRange: [0, segWidth * (options.length - 1)],
                          extrapolate: 'clamp',
                        })
                      : slideAnim,
                },
              ],
            },
            !isAndroid && styles.iosThumbShadow,
          ]}
        >
          {!isAndroid && <LiquidActivePill borderRadius={innerRadius} />}
        </Animated.View>
      )}

      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <Pressable
            key={opt.id}
            onPress={() => onChange(opt.id)}
            style={styles.segBtn}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.segLabel,
                {
                  color: active ? resolvedActiveText : resolvedInactiveText,
                  fontWeight: active ? '700' : isAndroid ? '600' : '500',
                },
              ]}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
  },
  thumb: {
    position: 'absolute',
  },
  iosThumbShadow: {
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: Platform.OS === 'android' ? 0 : 2,
  },
  segBtn: {
    flex: 1,
    height: '100%',
    zIndex: 2,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  segLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
  },
});
