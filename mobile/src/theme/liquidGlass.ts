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
    sheet: IS_ANDROID ? 'rgba(244, 247, 252, 0.56)' : 'rgba(255, 255, 255, 0.34)',
    fullPage: IS_ANDROID ? 'rgba(240, 244, 250, 0.52)' : 'rgba(244, 248, 255, 0.28)',
    floating: IS_ANDROID ? 'rgba(255, 255, 255, 0.36)' : 'rgba(255, 255, 255, 0.22)',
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
  sheetBg: IS_ANDROID ? 'rgba(248, 251, 255, 0.82)' : LIQUID_GLASS_CONFIG.overlay.sheet,
  sheetHeaderBg: 'rgba(255, 255, 255, 0.0)',
  fullPageBg: IS_ANDROID ? 'rgba(244, 248, 255, 0.78)' : LIQUID_GLASS_CONFIG.overlay.fullPage,
  fullPageHeaderBg: 'transparent',
  floatingBg: IS_ANDROID ? 'rgba(255, 255, 255, 0.84)' : LIQUID_GLASS_CONFIG.overlay.floating,

  surface: IS_ANDROID ? 'rgba(255, 255, 255, 0.62)' : 'rgba(255, 255, 255, 0.48)',
  surfaceStrong: IS_ANDROID ? 'rgba(255, 255, 255, 0.76)' : 'rgba(255, 255, 255, 0.68)',
  card: IS_ANDROID ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255, 255, 255, 0.22)',
  cardGlass: IS_ANDROID ? 'rgba(235, 242, 255, 0.28)' : 'rgba(255, 255, 255, 0.18)',
  cardActive: IS_ANDROID ? 'rgba(255, 255, 255, 0.58)' : 'rgba(255, 255, 255, 0.44)',
  activeSegBg: IS_ANDROID ? '#FFFFFF' : 'rgba(255, 255, 255, 0.58)',
  well: IS_ANDROID ? 'rgba(15, 23, 42, 0.08)' : 'rgba(15, 23, 42, 0.06)',
  pill: IS_ANDROID ? '#F8FAFC' : 'rgba(255, 255, 255, 0.24)',
  pillActive: '#14161A',

  // Bordi specular/rim per dare "spessore" anche senza shader
  borderLight: IS_ANDROID ? 'rgba(255, 255, 255, 0.52)' : 'rgba(255, 255, 255, 0.42)',
  borderSubtle: IS_ANDROID ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.24)',
  borderGlass: 'rgba(255, 255, 255, 0.72)',
  borderRimBottom: IS_ANDROID ? 'rgba(148, 163, 184, 0.35)' : 'rgba(255, 255, 255, 0.28)',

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
    backgroundColor: IS_ANDROID ? 'transparent' : LIQUID_COLORS.sheetBg,
    borderTopLeftRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopRightRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopWidth: 1.5,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.85)',
    borderLeftColor: LIQUID_COLORS.borderLight,
    borderRightColor: LIQUID_COLORS.borderLight,
    shadowColor: '#090D16',
    shadowOpacity: 0.22,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: -10 },
    elevation: IS_ANDROID ? 0 : 14,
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
    backgroundColor: IS_ANDROID ? '#F8FAFC' : LIQUID_COLORS.floatingBg,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.92)',
    borderLeftColor: LIQUID_COLORS.borderLight,
    borderRightColor: LIQUID_COLORS.borderLight,
    borderBottomColor: LIQUID_COLORS.borderRimBottom,
    shadowColor: '#070B14',
    shadowOpacity: 0.20,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  glassPill: {
    backgroundColor: LIQUID_COLORS.pill,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.86)',
    borderColor: LIQUID_COLORS.borderGlass,
    shadowColor: '#090D16',
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: IS_ANDROID ? 2 : 5,
  },
  glassWell: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.well,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderSubtle,
    padding: 4,
    flexDirection: 'row',
    alignItems: 'center',
  },
  activeSeg: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    borderRadius: LIQUID_GLASS_CONFIG.radius.activeSeg,
    borderWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.95)',
    borderColor: IS_ANDROID ? 'rgba(15, 23, 42, 0.08)' : LIQUID_COLORS.borderLight,
    shadowColor: '#090D16',
    shadowOpacity: 0.10,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: IS_ANDROID ? 0 : 3,
  },
  glassCard: {
    backgroundColor: IS_ANDROID ? '#FFFFFF' : LIQUID_COLORS.cardGlass,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderTopColor: 'rgba(255, 255, 255, 0.72)',
    borderLeftColor: LIQUID_COLORS.borderSubtle,
    borderRightColor: LIQUID_COLORS.borderSubtle,
    borderBottomColor: LIQUID_COLORS.borderRimBottom,
    shadowColor: '#090D16',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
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
