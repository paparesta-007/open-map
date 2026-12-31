import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  View,
  findNodeHandle,
  processColor,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PressableProps,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from 'react-native';
import { BlurTargetView, BlurView } from 'expo-blur';
import { makeImageFromView, type SkImage } from '@shopify/react-native-skia';
import Svg, { Defs, Line, LinearGradient, Rect, Stop } from 'react-native-svg';
import { LIQUID_GLASS_CONFIG } from '../theme/liquidGlass';
import {
  LIQUID_GLASS_PRESET_CONFIGS,
  computeNativeSnellLensProfile,
  ensureWebLiquidGlassFilter,
  supportsWebSvgLiquidGlass,
  type LiquidGlassPreset,
} from '../theme/liquidGlassEngine';
import { LIQUID_GLASS_EFFECT } from '../theme/liquidGlassShader';
import { usePlatformTheme } from '../theme/PlatformThemeContext';
import {
  NativeLiquidGlassView,
  isNativeAndroidLiquidGlassAvailable,
} from './NativeLiquidGlassView';
import {
  SkiaLiquidGlassBackdrop,
  type WindowBounds,
} from './SkiaLiquidGlassBackdrop';

type BlurTargetRef = RefObject<ComponentRef<typeof View> | null>;
interface SharedBackdropSnapshot {
  image: SkImage;
  bounds: WindowBounds;
  version: number;
}
interface LiquidGlassBlurTargetContextValue {
  targetRef: BlurTargetRef;
  targetVersion: number;
  sharedSnapshot: SharedBackdropSnapshot | null;
}
const LiquidGlassBlurTargetContext = createContext<LiquidGlassBlurTargetContextValue | null>(null);

const SKIA_SNAPSHOT_INTERVAL_MS = 180;

export function LiquidGlassBlurTargetProvider({
  targetRef,
  targetVersion = 0,
  children,
}: {
  targetRef: BlurTargetRef;
  targetVersion?: number;
  children: React.ReactNode;
}) {
  const { isAndroid } = usePlatformTheme();
  const [sharedSnapshot, setSharedSnapshot] = useState<SharedBackdropSnapshot | null>(null);
  const capturingRef = useRef(false);
  const lastImageRef = useRef<SkImage | null>(null);
  const versionRef = useRef(0);

  const shouldCaptureSkia =
    !isAndroid && Platform.OS !== 'web' && LIQUID_GLASS_EFFECT !== null;

  useEffect(() => {
    if (!shouldCaptureSkia) {
      if (lastImageRef.current) {
        try {
          lastImageRef.current.dispose();
        } catch {}
        lastImageRef.current = null;
      }
      const raf = requestAnimationFrame(() => setSharedSnapshot(null));
      return () => cancelAnimationFrame(raf);
    }

    let cancelled = false;

    const capture = () => {
      if (cancelled || capturingRef.current) return;
      const node = targetRef.current;
      if (!node || typeof node.measureInWindow !== 'function') return;

      capturingRef.current = true;
      node.measureInWindow((x, y, w, h) => {
        if (cancelled || w <= 4 || h <= 4) {
          capturingRef.current = false;
          return;
        }
        makeImageFromView(targetRef as unknown as Parameters<typeof makeImageFromView>[0])
          .then((img) => {
            if (cancelled) {
              try {
                img?.dispose();
              } catch {}
              return;
            }
            if (!img) return;
            const prev = lastImageRef.current;
            lastImageRef.current = img;
            versionRef.current += 1;
            setSharedSnapshot({
              image: img,
              bounds: { x, y, w, h },
              version: versionRef.current,
            });
            if (prev && prev !== img) {
              // Dispose previous GPU texture after committing the new one
              setTimeout(() => {
                try {
                  prev.dispose();
                } catch {}
              }, 80);
            }
          })
          .catch(() => {
            // Silently ignore transient capture failures during transitions
          })
          .finally(() => {
            capturingRef.current = false;
          });
      });
    };

    const initialTimer = setTimeout(capture, 120);
    const interval = setInterval(capture, SKIA_SNAPSHOT_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [shouldCaptureSkia, targetRef, targetVersion]);

  useEffect(() => {
    return () => {
      if (lastImageRef.current) {
        try {
          lastImageRef.current.dispose();
        } catch {}
        lastImageRef.current = null;
      }
    };
  }, []);

  const value = useMemo(
    () => ({ targetRef, targetVersion, sharedSnapshot }),
    [targetRef, targetVersion, sharedSnapshot],
  );
  return (
    <LiquidGlassBlurTargetContext.Provider value={value}>
      {children}
    </LiquidGlassBlurTargetContext.Provider>
  );
}

export { BlurTargetView };

export type LiquidGlassVariant =
  | 'sheet'
  | 'fullPage'
  | 'floating'
  | 'nav'
  | 'pill'
  | 'search'
  | 'panel';

function resolvePreset(variant: LiquidGlassVariant): LiquidGlassPreset | null {
  switch (variant) {
    case 'nav':
    case 'floating':
      return 'nav';
    case 'pill':
      return 'pill';
    case 'search':
      return 'search';
    case 'panel':
    case 'sheet':
      return 'panel';
    case 'fullPage':
    default:
      return null;
  }
}

function isFloatingLike(variant: LiquidGlassVariant): boolean {
  return (
    variant === 'floating' ||
    variant === 'nav' ||
    variant === 'pill' ||
    variant === 'search'
  );
}

function sanitizeSvgId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Mathematical SDF + C² Squircle + 3D Snell-Descartes Fresnel lens overlay
 * with chromatic dispersion bias along the perimeter (cross-platform: Android, iOS & Web fallback).
 */
function SpecularRimOverlay({
  width,
  height,
  borderRadius,
  isDark,
  variant,
}: {
  width: number;
  height: number;
  borderRadius: number;
  isDark: boolean;
  variant: LiquidGlassVariant;
}) {
  const uid = useId();
  const safeId = useMemo(() => sanitizeSvgId(uid), [uid]);
  const sheenId = `lg-sheen-${safeId}`;
  const preset = resolvePreset(variant) ?? 'pill';
  const isSheetOnly = variant === 'sheet';

  const profile = useMemo(
    () =>
      computeNativeSnellLensProfile(
        preset,
        width,
        height,
        borderRadius < 500 ? borderRadius : undefined,
        isDark,
      ),
    [borderRadius, height, isDark, preset, width],
  );

  const r = profile.cornerRadius;

  return (
    <Svg
      pointerEvents="none"
      width={width}
      height={height}
      style={StyleSheet.absoluteFill}
    >
      <Defs>
        {/* Crystal-clear glass: ultra-subtle top specular gleam fading to transparent center + fine bottom bounce */}
        <LinearGradient id={sheenId} x1="0%" y1="0%" x2="0%" y2="100%">
          <Stop
            offset="0%"
            stopColor="#FFFFFF"
            stopOpacity={isDark ? 0.12 : 0.14}
          />
          <Stop
            offset="14%"
            stopColor="#FFFFFF"
            stopOpacity={0}
          />
          <Stop
            offset="92%"
            stopColor="#FFFFFF"
            stopOpacity={0}
          />
          <Stop
            offset="100%"
            stopColor="#FFFFFF"
            stopOpacity={isDark ? 0.05 : 0.06}
          />
        </LinearGradient>
      </Defs>

      {/* Subtle edge-only glass sheen (center stays crystal clear) */}
      <Rect
        x={0}
        y={0}
        width={width}
        height={height}
        rx={r}
        ry={r}
        fill={`url(#${sheenId})`}
      />

      {/* Concentric C² squircle bevel refraction bands */}
      {!isSheetOnly &&
        profile.bevelRings.map((ring, idx) => (
          <Rect
            key={`br-${idx}`}
            x={ring.inset}
            y={ring.inset}
            width={Math.max(0, width - ring.inset * 2)}
            height={Math.max(0, height - ring.inset * 2)}
            rx={Math.max(0, r - ring.inset)}
            ry={Math.max(0, r - ring.inset)}
            fill="none"
            stroke={ring.color}
            strokeOpacity={Math.min(0.45, ring.opacity * 1.35)}
            strokeWidth={ring.strokeWidth + (idx === 0 ? 0.35 : 0.15)}
          />
        ))}

      {/* Mathematically sampled Snell + Fresnel + chromatic dispersion perimeter segments */}
      {!isSheetOnly &&
        profile.rimSegments.map((seg, idx) => (
          <Line
            key={`rs-${idx}`}
            x1={seg.x1}
            y1={seg.y1}
            x2={seg.x2}
            y2={seg.y2}
            stroke={seg.color}
            strokeOpacity={Math.min(1, seg.opacity * 1.12)}
            strokeWidth={seg.width + 0.25}
            strokeLinecap="round"
          />
        ))}
    </Svg>
  );
}

/**
 * Luminous active pill visual layer mirroring `.liquid-active-pill` from the demo.
 * Drop inside any `position: 'relative'` or `Animated.View` container with `overflow: 'hidden'`.
 */
export function LiquidActivePill({
  borderRadius = 999,
  isDark,
}: {
  borderRadius?: number;
  isDark?: boolean;
}) {
  const { palette } = usePlatformTheme();
  const dark = isDark ?? palette.isDark;
  const uid = useId();
  const safeId = useMemo(() => sanitizeSvgId(uid), [uid]);
  const fillId = `lg-ap-fill-${safeId}`;
  const rimId = `lg-ap-rim-${safeId}`;
  const [size, setSize] = useState({ w: 0, h: 0 });

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const w = Math.round(e.nativeEvent.layout.width);
    const h = Math.round(e.nativeEvent.layout.height);
    setSize((prev) => (Math.abs(prev.w - w) > 1 || Math.abs(prev.h - h) > 1 ? { w, h } : prev));
  }, []);

  const r = size.w > 0 && size.h > 0
    ? Math.min(borderRadius, Math.min(size.w, size.h) / 2)
    : borderRadius;
  const strokeW = dark ? 1.15 : 1;
  const half = strokeW / 2;

  return (
    <View
      pointerEvents="none"
      onLayout={onLayout}
      style={[
        StyleSheet.absoluteFill,
        styles.clipFill,
        { borderRadius },
      ]}
    >
      {size.w > 0 && size.h > 0 ? (
        <Svg width={size.w} height={size.h} style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id={fillId} x1="0%" y1="0%" x2="0%" y2="100%">
              <Stop
                offset="0%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.34 : 0.36}
              />
              <Stop
                offset="52%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.14 : 0.10}
              />
              <Stop
                offset="100%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.22 : 0.22}
              />
            </LinearGradient>
            <LinearGradient id={rimId} x1="0%" y1="0%" x2="100%" y2="100%">
              <Stop
                offset="0%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.92 : 0.98}
              />
              <Stop
                offset="32%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.22 : 0.28}
              />
              <Stop
                offset="64%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.08 : 0.10}
              />
              <Stop
                offset="100%"
                stopColor="#FFFFFF"
                stopOpacity={dark ? 0.78 : 0.85}
              />
            </LinearGradient>
          </Defs>
          <Rect
            x={0}
            y={0}
            width={size.w}
            height={size.h}
            rx={r}
            ry={r}
            fill={`url(#${fillId})`}
          />
          {!dark && (
            <Rect
              x={0.5}
              y={0.5}
              width={Math.max(0, size.w - 1)}
              height={Math.max(0, size.h - 1)}
              rx={Math.max(0, r - 0.5)}
              ry={Math.max(0, r - 0.5)}
              fill="none"
              stroke="rgba(0, 0, 0, 0.06)"
              strokeWidth={0.75}
            />
          )}
          <Rect
            x={half}
            y={half}
            width={Math.max(0, size.w - strokeW)}
            height={Math.max(0, size.h - strokeW)}
            rx={Math.max(0, r - half)}
            ry={Math.max(0, r - half)}
            fill="none"
            stroke={`url(#${rimId})`}
            strokeWidth={strokeW}
          />
        </Svg>
      ) : (
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              borderRadius,
              backgroundColor: dark
                ? 'rgba(255, 255, 255, 0.20)'
                : 'rgba(255, 255, 255, 0.36)',
            },
          ]}
        />
      )}
    </View>
  );
}

/**
 * Spring-bounce pressable button matching the demo's Apple tactile feel
 * (`scale: 0.95`, spring return).
 */
export function LiquidGlassPressable({
  style,
  children,
  onPressIn,
  onPressOut,
  scaleTo = LIQUID_GLASS_CONFIG.optics.spring.pressScale,
  ...rest
}: Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  scaleTo?: number;
  children?: React.ReactNode;
}) {
  const [scale] = useState(() => new Animated.Value(1));

  const handlePressIn = useCallback(
    (e: GestureResponderEvent) => {
      Animated.spring(scale, {
        toValue: scaleTo,
        useNativeDriver: true,
        tension: 320,
        friction: 18,
      }).start();
      onPressIn?.(e);
    },
    [onPressIn, scale, scaleTo],
  );

  const handlePressOut = useCallback(
    (e: GestureResponderEvent) => {
      Animated.spring(scale, {
        toValue: 1,
        useNativeDriver: true,
        tension: LIQUID_GLASS_CONFIG.optics.spring.tension,
        friction: LIQUID_GLASS_CONFIG.optics.spring.friction,
      }).start();
      onPressOut?.(e);
    },
    [onPressOut, scale],
  );

  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Pressable
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        style={style}
        {...rest}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

const NATIVE_SHADER_TINTS_DARK: Record<LiquidGlassPreset, string> = {
  nav: 'rgba(14, 14, 20, 0.34)',
  pill: 'rgba(18, 18, 26, 0.28)',
  search: 'rgba(20, 20, 28, 0.36)',
  panel: 'rgba(12, 12, 18, 0.62)',
};

const NATIVE_SHADER_TINTS_LIGHT: Record<LiquidGlassPreset, string> = {
  nav: 'rgba(255, 255, 255, 0.16)',
  pill: 'rgba(255, 255, 255, 0.14)',
  search: 'rgba(255, 255, 255, 0.18)',
  panel: 'rgba(255, 255, 255, 0.44)',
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
  const { palette, isAndroid } = usePlatformTheme();
  const blurTargetCtx = useContext(LiquidGlassBlurTargetContext);
  const blurTargetRef = blurTargetCtx?.targetRef ?? null;
  const blurTargetVersion = blurTargetCtx?.targetVersion ?? 0;
  const sharedSnapshot = blurTargetCtx?.sharedSnapshot ?? null;
  const containerRef = useRef<ComponentRef<typeof View> | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [selfBounds, setSelfBounds] = useState<WindowBounds | null>(null);
  const [svgFilterId, setSvgFilterId] = useState<string | null>(null);
  const [nativeTargetTag, setNativeTargetTag] = useState<number | null>(null);

  const preset = resolvePreset(variant);
  const useAppleOptics = !isAndroid;
  const skiaShaderReady =
    useAppleOptics &&
    Platform.OS !== 'web' &&
    preset !== null &&
    LIQUID_GLASS_EFFECT !== null &&
    sharedSnapshot !== null;
  const nativeShaderAvailable =
    useAppleOptics && preset !== null && isNativeAndroidLiquidGlassAvailable();
  const webSvgSupported =
    Platform.OS === 'web' && useAppleOptics && preset !== null && supportsWebSvgLiquidGlass();

  const measureSelf = useCallback(() => {
    const node = containerRef.current;
    if (!node || typeof node.measureInWindow !== 'function') return;
    node.measureInWindow((x, y, w, h) => {
      if (w <= 0 || h <= 0) return;
      setSelfBounds((prev) => {
        if (
          prev &&
          Math.abs(prev.x - x) < 1 &&
          Math.abs(prev.y - y) < 1 &&
          Math.abs(prev.w - w) < 1 &&
          Math.abs(prev.h - h) < 1
        ) {
          return prev;
        }
        return { x, y, w, h };
      });
    });
  }, []);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const w = Math.round(e.nativeEvent.layout.width);
      const h = Math.round(e.nativeEvent.layout.height);
      setSize((prev) => (Math.abs(prev.w - w) > 2 || Math.abs(prev.h - h) > 2 ? { w, h } : prev));
      if (useAppleOptics && Platform.OS !== 'web' && LIQUID_GLASS_EFFECT !== null) {
        measureSelf();
      }
    },
    [measureSelf, useAppleOptics],
  );

  useEffect(() => {
    if (!skiaShaderReady) return;
    const raf = requestAnimationFrame(measureSelf);
    return () => cancelAnimationFrame(raf);
  }, [measureSelf, sharedSnapshot?.version, skiaShaderReady]);

  useEffect(() => {
    if (!nativeShaderAvailable) return;
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const node = blurTargetRef?.current ?? null;
      const tag = node ? findNodeHandle(node) : null;
      setNativeTargetTag(tag && tag > 0 ? tag : null);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [blurTargetRef, blurTargetVersion, nativeShaderAvailable]);

  useEffect(() => {
    let cancelled = false;
    const raf = requestAnimationFrame(() => {
      if (cancelled) return;
      if (!webSvgSupported || !preset || size.w < 16 || size.h < 16) {
        setSvgFilterId(null);
        return;
      }
      const id = ensureWebLiquidGlassFilter(
        preset,
        size.w,
        size.h,
        borderRadius < 500 ? borderRadius : undefined,
      );
      setSvgFilterId(id);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [borderRadius, preset, size.h, size.w, webSvgSupported]);

  const radiusStyle = {
    borderRadius,
    ...(borderTopLeftRadius !== undefined ? { borderTopLeftRadius } : null),
    ...(borderTopRightRadius !== undefined ? { borderTopRightRadius } : null),
  };

  if (skiaShaderReady && preset && sharedSnapshot && size.w >= 4 && size.h >= 4) {
    return (
      <View
        ref={containerRef}
        pointerEvents="none"
        onLayout={onLayout}
        style={[StyleSheet.absoluteFill, styles.clipFill, radiusStyle]}
      >
        <SkiaLiquidGlassBackdrop
          width={size.w}
          height={size.h}
          borderRadius={borderRadius}
          preset={preset}
          isDark={palette.isDark}
          snapshot={sharedSnapshot.image}
          targetBounds={sharedSnapshot.bounds}
          selfBounds={selfBounds}
        />
      </View>
    );
  }

  if (nativeShaderAvailable && preset && nativeTargetTag !== null) {
    const cfg = LIQUID_GLASS_PRESET_CONFIGS[preset];
    const resolvedRadius =
      borderRadius < 500
        ? borderRadius
        : preset === 'panel'
          ? cfg.cornerRadius
          : Math.max(cfg.cornerRadius, size.h > 0 ? size.h / 2 : cfg.cornerRadius);
    const tintStr = palette.isDark
      ? NATIVE_SHADER_TINTS_DARK[preset]
      : NATIVE_SHADER_TINTS_LIGHT[preset];

    return (
      <View
        ref={containerRef}
        pointerEvents="none"
        onLayout={onLayout}
        style={[StyleSheet.absoluteFill, styles.clipFill, radiusStyle]}
      >
        <NativeLiquidGlassView
          style={StyleSheet.absoluteFill}
          targetTag={nativeTargetTag}
          cornerRadius={resolvedRadius}
          bezelWidth={cfg.bezelWidth}
          thickness={cfg.thickness}
          baseThickness={cfg.baseThickness}
          ior={cfg.ior}
          blur={cfg.blur}
          saturation={cfg.saturation}
          scale={cfg.scale}
          tintColor={processColor(tintStr)}
        />
      </View>
    );
  }

  // When Apple theme is selected (!isAndroid), ALWAYS use true translucent Apple blur values
  // even when running on an Android device.
  const intensity = useAppleOptics
    ? LIQUID_GLASS_CONFIG.appleBlur[variant]
    : LIQUID_GLASS_CONFIG.blur[variant];

  const overlayColor =
    webSvgSupported && svgFilterId && preset
      ? palette.isDark
        ? LIQUID_GLASS_CONFIG.overlaySvgDark[preset]
        : LIQUID_GLASS_CONFIG.overlaySvgLight[preset]
      : palette.isDark
        ? LIQUID_GLASS_CONFIG.overlayDark[variant]
        : useAppleOptics
          ? LIQUID_GLASS_CONFIG.appleOverlayLight[variant]
          : LIQUID_GLASS_CONFIG.overlay[variant];

  const floatingLike = isFloatingLike(variant);
  const showRim = floatingLike || variant === 'sheet' || variant === 'panel';
  const useNativeBlur =
    !svgFilterId && (Platform.OS === 'ios' || floatingLike || variant === 'panel');

  const webBackdropStyle =
    webSvgSupported && svgFilterId
      ? ({
          backdropFilter: `url(#${svgFilterId})`,
          WebkitBackdropFilter: `url(#${svgFilterId})`,
        } as unknown as ViewStyle)
      : Platform.OS === 'web' && useAppleOptics && variant !== 'fullPage'
        ? ({
            backdropFilter: 'blur(22px) saturate(170%) brightness(1.06)',
            WebkitBackdropFilter: 'blur(22px) saturate(170%) brightness(1.06)',
          } as unknown as ViewStyle)
        : null;

  const showSvgSpecular =
    useAppleOptics &&
    !svgFilterId &&
    showRim &&
    size.w > 0 &&
    size.h > 0;

  return (
    <View
      ref={containerRef}
      pointerEvents="none"
      onLayout={onLayout}
      style={[StyleSheet.absoluteFill, styles.clipFill, radiusStyle]}
    >
      {useNativeBlur && Platform.OS !== 'web' && (
        <BlurView
          key={Platform.OS === 'android' ? `blur-${blurTargetVersion}` : undefined}
          intensity={intensity}
          tint={
            Platform.OS === 'android' && useAppleOptics
              ? palette.isDark
                ? 'dark'
                : undefined
              : palette.isDark
                ? 'dark'
                : 'light'
          }
          blurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
          blurReductionFactor={Platform.OS === 'android' ? (useAppleOptics ? 2 : 4) : undefined}
          blurTarget={Platform.OS === 'android' && blurTargetRef ? blurTargetRef : undefined}
          style={[StyleSheet.absoluteFill, radiusStyle]}
        />
      )}

      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: overlayColor },
          webBackdropStyle,
          !useAppleOptics &&
            floatingLike && [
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

      {showSvgSpecular && (
        <SpecularRimOverlay
          width={size.w}
          height={size.h}
          borderRadius={borderRadius}
          isDark={palette.isDark}
          variant={variant}
        />
      )}

      {webSvgSupported && svgFilterId && (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            radiusStyle,
            {
              borderWidth: 1,
              borderColor: palette.isDark
                ? 'rgba(255, 255, 255, 0.22)'
                : 'rgba(255, 255, 255, 0.72)',
            },
          ]}
        />
      )}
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
    (isFloatingLike(variant)
      ? LIQUID_GLASS_CONFIG.radius.pill
      : variant === 'sheet' || variant === 'panel'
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
    borderTopColor: 'rgba(255, 255, 255, 0.18)',
  },
});
