import React from 'react';
import {
  Platform,
  UIManager,
  requireNativeComponent,
  type ColorValue,
  type ProcessedColorValue,
  type ViewProps,
} from 'react-native';

export interface NativeLiquidGlassViewProps extends ViewProps {
  targetTag: number;
  cornerRadius: number;
  bezelWidth: number;
  thickness: number;
  baseThickness: number;
  ior: number;
  blur: number;
  saturation: number;
  scale: number;
  tintColor?: ProcessedColorValue | ColorValue | number | null;
}

const VIEW_NAME = 'LiquidGlassRefractionView';

const NATIVE_LIQUID_GLASS_AVAILABLE = (() => {
  if (Platform.OS !== 'android') return false;
  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version);
  if (!Number.isFinite(apiLevel) || apiLevel < 33) return false;
  try {
    return Boolean(UIManager.getViewManagerConfig?.(VIEW_NAME));
  } catch {
    return false;
  }
})();

const NativeComponent: React.ComponentType<NativeLiquidGlassViewProps> | null =
  NATIVE_LIQUID_GLASS_AVAILABLE
    ? requireNativeComponent<NativeLiquidGlassViewProps>(VIEW_NAME)
    : null;

/**
 * Returns true when running on Android 13+ (API 33+) with the custom native
 * AGSL `LiquidGlassRefractionView` compiled into the APK.
 */
export function isNativeAndroidLiquidGlassAvailable(): boolean {
  return NATIVE_LIQUID_GLASS_AVAILABLE;
}

export function NativeLiquidGlassView(props: NativeLiquidGlassViewProps) {
  if (!NativeComponent) return null;
  return <NativeComponent {...props} />;
}
