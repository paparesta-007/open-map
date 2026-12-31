import { Platform, StyleSheet } from 'react-native';

/**
 * ============================================================================
 * GLOBAL MOBILE LIQUID GLASS STYLESHEET (Apple iOS 26 / Maps Aesthetic)
 * ============================================================================
 * Real translucent blur is applied via `LiquidGlassBackdrop` (`expo-blur`).
 * Surfaces avoid harsh opaque white boxes and heavy gray borders, using
 * hairline specular rims, soft shadows, and iOS system grouped neutrals.
 */
export const LIQUID_FONT = Platform.select({
  ios: 'Roboto',
  android: 'sans-serif',
  default: 'sans-serif',
});

const IS_ANDROID = Platform.OS === 'android';

export const LIQUID_GLASS_CONFIG = {
  /** BlurView intensity (0 - 100) */
  blur: {
    sheet: IS_ANDROID ? 28 : 54,
    fullPage: IS_ANDROID ? 24 : 44,
    floating: IS_ANDROID ? 30 : 62,
    nav: IS_ANDROID ? 30 : 64,
    pill: IS_ANDROID ? 26 : 52,
    search: IS_ANDROID ? 30 : 60,
    panel: IS_ANDROID ? 32 : 68,
  },
  /** Translucent veil tints over native blur (light mode) */
  overlay: {
    sheet: IS_ANDROID ? 'rgba(255, 255, 255, 0.88)' : 'rgba(255, 255, 255, 0.72)',
    fullPage: IS_ANDROID ? 'rgba(255, 255, 255, 0.96)' : 'rgba(255, 255, 255, 0.92)',
    floating: IS_ANDROID ? 'rgba(255, 255, 255, 0.82)' : 'rgba(255, 255, 255, 0.48)',
    nav: IS_ANDROID ? 'rgba(255, 255, 255, 0.84)' : 'rgba(250, 250, 255, 0.46)',
    pill: IS_ANDROID ? 'rgba(255, 255, 255, 0.82)' : 'rgba(255, 255, 255, 0.44)',
    search: IS_ANDROID ? 'rgba(255, 255, 255, 0.86)' : 'rgba(250, 250, 255, 0.52)',
    panel: IS_ANDROID ? 'rgba(255, 255, 255, 0.90)' : 'rgba(252, 252, 255, 0.68)',
  },
  /** True Apple theme blur & translucent veil (used whenever theme === 'ios', EVEN on Android devices) */
  appleBlur: {
    sheet: 14,
    fullPage: 16,
    floating: 6,
    nav: 6,
    pill: 5,
    search: 6,
    panel: 14,
  },
  appleOverlayLight: {
    sheet: 'rgba(255, 255, 255, 0.30)',
    fullPage: 'rgba(255, 255, 255, 0.90)',
    floating: 'rgba(255, 255, 255, 0.04)',
    nav: 'rgba(255, 255, 255, 0.04)',
    pill: 'rgba(255, 255, 255, 0.04)',
    search: 'rgba(255, 255, 255, 0.06)',
    panel: 'rgba(255, 255, 255, 0.24)',
  },
  /** Translucent veil tints over native blur (dark mode — matches standalone demo) */
  overlayDark: {
    sheet: 'rgba(18, 18, 24, 0.84)',
    fullPage: 'rgba(11, 11, 13, 0.94)',
    floating: 'rgba(20, 20, 28, 0.26)',
    nav: 'rgba(18, 18, 24, 0.28)',
    pill: 'rgba(24, 24, 32, 0.24)',
    search: 'rgba(22, 22, 30, 0.30)',
    panel: 'rgba(16, 16, 22, 0.68)',
  },
  /** Web SVG Snell refraction veil tints (lower opacity so bends shine through) */
  overlaySvgDark: {
    nav: 'rgba(14, 14, 20, 0.34)',
    pill: 'rgba(18, 18, 26, 0.28)',
    search: 'rgba(20, 20, 28, 0.36)',
    panel: 'rgba(12, 12, 18, 0.62)',
  },
  overlaySvgLight: {
    nav: 'rgba(255, 255, 255, 0.30)',
    pill: 'rgba(255, 255, 255, 0.26)',
    search: 'rgba(255, 255, 255, 0.34)',
    panel: 'rgba(255, 255, 255, 0.58)',
  },
  /** Optical parameters */
  optics: {
    refraction: IS_ANDROID ? 0.22 : 0.38,
    thickness: IS_ANDROID ? 10 : 18,
    rimHighlight: true,
    spring: {
      pressScale: 0.95,
      tension: 260,
      friction: 16,
    },
  },
  /** Standard Apple corner radii */
  radius: {
    sheet: 28,
    modal: 28,
    card: 16,
    optionCard: 18,
    well: 14,
    activeSeg: 11,
    pill: 999,
  },
} as const;

export const LIQUID_COLORS = {
  pageCanvas: '#FFFFFF',
  sheetBg: '#FFFFFF',
  sheetHeaderBg: 'transparent',
  fullPageBg: '#FFFFFF',
  fullPageHeaderBg: 'rgba(255, 255, 255, 0.94)',
  floatingBg: 'transparent',

  surface: '#FFFFFF',
  surfaceStrong: '#FFFFFF',
  card: '#FFFFFF',
  cardGlass: '#FFFFFF',
  cardActive: '#FFFFFF',
  activeSegBg: '#FFFFFF',
  well: 'rgba(118, 118, 128, 0.12)',
  pill: 'rgba(118, 118, 128, 0.12)',
  pillActive: '#1C1C1E',

  borderLight: 'rgba(60, 60, 67, 0.10)',
  borderSubtle: 'rgba(60, 60, 67, 0.08)',
  borderGlass: 'rgba(255, 255, 255, 0.72)',
  borderRimBottom: 'rgba(60, 60, 67, 0.12)',

  inkPrimary: '#1C1C1E',
  inkSecondary: '#3A3A3C',
  inkMuted: '#6E6E73',
  inkSubtle: '#8E8E93',

  accent: '#007AFF',
  brandBlue: '#007AFF',
  accentSoft: 'rgba(0, 122, 255, 0.12)',
  accentBorder: 'rgba(0, 122, 255, 0.30)',

  danger: '#FF3B30',
  dangerBright: '#FF3B30',
  dangerSoft: 'rgba(255, 59, 48, 0.10)',
  success: '#34C759',
  successBright: '#34C759',
  successSoft: 'rgba(52, 199, 89, 0.12)',
  warn: '#FF9500',
  warnSoft: 'rgba(255, 149, 0, 0.12)',
};

export const liquidStyles = StyleSheet.create({
  sheet: {
    backgroundColor: 'transparent',
    borderTopLeftRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopRightRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255, 255, 255, 0.85)',
    shadowColor: '#000000',
    shadowOpacity: 0.14,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -8 },
    elevation: IS_ANDROID ? 10 : 14,
  },
  sheetHeader: {
    backgroundColor: 'transparent',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(60, 60, 67, 0.10)',
  },
  fullPage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 35,
    backgroundColor: LIQUID_COLORS.pageCanvas,
  },
  fullPageHeader: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(60, 60, 67, 0.10)',
    backgroundColor: 'rgba(255, 255, 255, 0.86)',
  },
  floatingIsland: {
    backgroundColor: 'transparent',
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: IS_ANDROID ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.80)',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: IS_ANDROID ? 0 : 6,
  },
  glassPill: {
    backgroundColor: 'transparent',
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: IS_ANDROID ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.80)',
    shadowColor: '#000000',
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: IS_ANDROID ? 0 : 6,
  },
  glassWell: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.well,
    padding: 3,
    flexDirection: 'row',
    alignItems: 'center',
  },
  activeSeg: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.activeSeg,
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
    elevation: IS_ANDROID ? 1 : 2,
  },
  glassCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  glassCardActive: {
    backgroundColor: LIQUID_COLORS.cardActive,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1.5,
    borderColor: LIQUID_COLORS.accentBorder,
  },
  glassGroupCard: {
    backgroundColor: LIQUID_COLORS.card,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    overflow: 'hidden',
  },
  glassGroupRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(60, 60, 67, 0.08)',
  },
  glassSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 40,
  },
  glassIconBtn: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
  },
  title: {
    fontFamily: LIQUID_FONT,
    fontSize: 20,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.4,
  },
  largeTitle: {
    fontFamily: LIQUID_FONT,
    fontSize: 28,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.6,
  },
  sectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    fontWeight: '600',
    color: LIQUID_COLORS.inkMuted,
    letterSpacing: -0.1,
  },
  body: {
    fontFamily: LIQUID_FONT,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '500',
    color: LIQUID_COLORS.inkPrimary,
  },
  caption: {
    fontFamily: LIQUID_FONT,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
