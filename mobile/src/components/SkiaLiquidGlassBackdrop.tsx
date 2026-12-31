import React, { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import {
  BackdropFilter,
  Blur,
  Canvas,
  Group,
  Image as SkiaImage,
  RoundedRect,
  RuntimeShader,
  Shadow,
  rect,
  rrect,
  type SkImage,
} from '@shopify/react-native-skia';
import {
  LIQUID_GLASS_EFFECT,
  LIQUID_GLASS_PRESETS,
  LIQUID_GLASS_PRESETS_LIGHT,
  type LiquidGlassPreset,
  type LiquidGlassPresetName,
} from '../theme/liquidGlassShader';

export interface WindowBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SkiaLiquidGlassBackdropProps {
  width: number;
  height: number;
  borderRadius?: number;
  preset?: LiquidGlassPresetName;
  isDark?: boolean;
  overrides?: Partial<LiquidGlassPreset>;
  snapshot: SkImage | null;
  targetBounds: WindowBounds | null;
  selfBounds: WindowBounds | null;
  /** Se false usa il fallback opaco a costo GPU 0 */
  enabled?: boolean;
}

export const SkiaLiquidGlassBackdrop: React.FC<SkiaLiquidGlassBackdropProps> = ({
  width,
  height,
  borderRadius,
  preset = 'pill',
  isDark = false,
  overrides,
  snapshot,
  targetBounds,
  selfBounds,
  enabled = true,
}) => {
  const cfg = useMemo(() => {
    const base = isDark ? LIQUID_GLASS_PRESETS[preset] : LIQUID_GLASS_PRESETS_LIGHT[preset];
    return overrides ? { ...base, ...overrides } : base;
  }, [isDark, overrides, preset]);

  const radius = useMemo(() => {
    const maxR = Math.min(width, height) / 2;
    if (borderRadius !== undefined && borderRadius < 500) {
      return Math.min(borderRadius, maxR);
    }
    return preset === 'panel' ? Math.min(cfg.cornerRadius, maxR) : maxR;
  }, [borderRadius, cfg.cornerRadius, height, preset, width]);

  const clipShape = useMemo(
    () => rrect(rect(0, 0, width, height), radius, radius),
    [width, height, radius],
  );

  const uniforms = useMemo(
    () => ({
      uRect: [0, 0, width, height],
      uGlassParams: [radius, cfg.bezelWidth, cfg.thickness, cfg.baseThickness],
      uOpticalParams: [cfg.ior, cfg.refractionGain, cfg.saturation, cfg.dispersion],
      uTintColor: cfg.tintColor,
    }),
    [width, height, radius, cfg],
  );

  if (width < 4 || height < 4 || !LIQUID_GLASS_EFFECT) return null;

  if (!enabled) {
    return (
      <Canvas pointerEvents="none" style={[StyleSheet.absoluteFill, { width, height }]}>
        <RoundedRect x={0} y={0} width={width} height={height} r={radius} color={cfg.fallbackBg}>
          <Shadow dx={0} dy={12} blur={24} color="rgba(0,0,0,0.45)" />
        </RoundedRect>
      </Canvas>
    );
  }

  if (!snapshot || !targetBounds || !selfBounds || targetBounds.w <= 0 || targetBounds.h <= 0) {
    return null;
  }

  const imgX = targetBounds.x - selfBounds.x;
  const imgY = targetBounds.y - selfBounds.y;

  return (
    <Canvas pointerEvents="none" style={[StyleSheet.absoluteFill, { width, height }]}>
      {/* Sfondo catturato dal target view, allineato alla posizione reale dello schermo */}
      <Group clip={clipShape}>
        <SkiaImage
          image={snapshot}
          x={imgX}
          y={imgY}
          width={targetBounds.w}
          height={targetBounds.h}
          fit="fill"
        />

        {/* Rifrazione ottica Snell + Blur + Saturazione + Fresnel */}
        <BackdropFilter
          clip={clipShape}
          filter={
            <RuntimeShader source={LIQUID_GLASS_EFFECT} uniforms={uniforms}>
              <Blur blur={cfg.blur} mode="clamp" />
            </RuntimeShader>
          }
        />
      </Group>
    </Canvas>
  );
};
