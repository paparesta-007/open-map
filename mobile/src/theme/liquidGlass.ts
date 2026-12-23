import { Platform, StyleSheet } from 'react-native';

/**
 * ============================================================================
 * GLOBAL MOBILE LIQUID GLASS STYLESHEET (iOS 26 + Android Backdrop-Aware)
 * ============================================================================
 * Nota: il solo StyleSheet non fa refraction/blur reale su Android.
 * Abbina questi stili a:
 *  - iOS 26+: UIGlassEffect / expo-glass-effect / @sbaiahmed1/react-native-blur
 *  - Android 12/13+: @sbaiahmed1/react-native-blur o shader AGSL (API 33+)
 *    e assicurati che dietro ci sia sfondo/gradiente/media (non bianco pieno).
 */
export const LIQUID_FONT = Platform.select({
  ios: 'System',
  android: 'sans-serif',
  default: 'System',
});

const IS_ANDROID = Platform.OS === 'android';

export const LIQUID_GLASS_CONFIG = {
  /** Intensita' consigliata per BlurView / shader (0 - 100) */
  blur: {
    sheet: IS_ANDROID ? 28 : 45,
    fullPage: IS_ANDROID ? 32 : 55,
    floating: IS_ANDROID ? 24 : 38,
  },
  /**
   * Veli molto piu' leggeri rispetto a 0.84-0.97 per evitare l'effetto "muro bianco".
   * Su Android teniamo un leggero tint in piu' solo dove serve leggibilita'.
   */
  overlay: {
    sheet: IS_ANDROID ? 'rgba(255, 255, 255, 0.84)' : 'rgba(255, 255, 255, 0.56)',
    fullPage: IS_ANDROID ? 'rgba(255, 255, 255, 0.80)' : 'rgba(255, 255, 255, 0.52)',
    floating: IS_ANDROID ? 'rgba(255, 255, 255, 0.86)' : 'rgba(255, 255, 255, 0.58)',
  },
  /** Parametri ottici per shader / librerie che supportano refraction & rim */
  optics: {
    refraction: IS_ANDROID ? 0.22 : 0.35,
    thickness: IS_ANDROID ? 10 : 14,
    rimHighlight: true,
  },
  /** Raggi standard */
  radius: {
    sheet: 30,
    modal: 30,
    card: 20,
    optionCard: 22,
    well: 18,
    activeSeg: 14,
    pill: 999,
  },
} as const;

export const LIQUID_COLORS = {
  sheetBg: '#FFFFFF',
  sheetHeaderBg: '#FFFFFF',
  fullPageBg: '#FFFFFF',
  fullPageHeaderBg: '#FFFFFF',
  floatingBg: '#FFFFFF',

  surface: '#FFFFFF',
  surfaceStrong: '#FFFFFF',
  card: '#FFFFFF',
  cardGlass: '#FFFFFF',
  cardActive: '#FFFFFF',
  activeSegBg: '#FFFFFF',
  well: '#E8ECF2',
  pill: '#FFFFFF',
  pillActive: '#14161A',

  borderLight: '#CBD5E1',
  borderSubtle: '#E2E8F0',
  borderGlass: '#CBD5E1',
  borderRimBottom: '#CBD5E1',

  inkPrimary: '#111318',
  inkSecondary: '#262B34',
  inkMuted: '#3E4552',
  inkSubtle: '#525866',

  accent: '#0066CC',
  brandBlue: '#1959EE',
  accentSoft: 'rgba(0, 102, 204, 0.12)',
  accentBorder: 'rgba(0, 102, 204, 0.36)',

  danger: '#B91C1C',
  dangerBright: '#B91C1C',
  dangerSoft: 'rgba(185, 28, 28, 0.12)',
  success: '#15803D',
  successBright: '#16A34A',
  successSoft: 'rgba(21, 128, 61, 0.14)',
  warn: '#B45309',
  warnSoft: 'rgba(180, 83, 9, 0.14)',
};

export const liquidStyles = StyleSheet.create({
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopRightRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderTopColor: '#CBD5E1',
    borderLeftColor: '#E2E8F0',
    borderRightColor: '#E2E8F0',
    shadowColor: '#090D16',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: -8 },
    elevation: IS_ANDROID ? 8 : 14,
  },
  sheetHeader: {
    backgroundColor: LIQUID_COLORS.sheetHeaderBg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderRimBottom,
  },
  fullPage: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 35,
  },
  fullPageHeader: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderRimBottom,
    backgroundColor: LIQUID_COLORS.fullPageHeaderBg,
  },
  floatingIsland: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#070B14',
    shadowOpacity: 0.14,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  glassPill: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#090D16',
    shadowOpacity: 0.10,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: IS_ANDROID ? 2 : 5,
  },
  glassWell: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.well,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    padding: 4,
    flexDirection: 'row',
    alignItems: 'center',
  },
  activeSeg: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.activeSeg,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#090D16',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: IS_ANDROID ? 0 : 3,
  },
  glassCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#090D16',
    shadowOpacity: 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: IS_ANDROID ? 0 : 2,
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
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    overflow: 'hidden',
  },
  glassGroupRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderRimBottom,
  },
  glassSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: LIQUID_COLORS.pill,
    borderRadius: 16,
    borderWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.80)',
    borderColor: LIQUID_COLORS.borderLight,
    paddingHorizontal: 12,
    height: 40,
  },
  glassIconBtn: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderSubtle,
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
    fontSize: 24,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.5,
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
