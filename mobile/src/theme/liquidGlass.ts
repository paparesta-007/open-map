import { Platform, StyleSheet } from 'react-native';

/**
 * ============================================================================
 * GLOBAL MOBILE LIQUID GLASS STYLESHEET (Apple iOS 26 / Web index.css Parity)
 * ============================================================================
 * Modifica i valori qui sotto per cambiare istantaneamente trasparenze, blur,
 * bordi, raggi e ombre di TUTTI i componenti mobile dell'app.
 */
export const LIQUID_FONT = Platform.select({ ios: 'System', android: 'sans-serif' });

export const LIQUID_GLASS_CONFIG = {
  /** Intensita' del BlurView nativo (0 - 100) per ogni superficie */
  blur: {
    sheet: 45,
    fullPage: 55,
    floating: 38,
  },
  /** Colore / opacita' del velo satinato sopra il BlurView */
  overlay: {
    sheet: 'rgba(255, 255, 255, 0.92)',
    fullPage: 'rgba(248, 250, 252, 0.92)',
    floating: 'rgba(255, 255, 255, 0.84)',
  },
  /** Raggi standard */
  radius: {
    sheet: 28,
    modal: 28,
    card: 18,
    optionCard: 20,
    well: 16,
    activeSeg: 12,
    pill: 999,
  },
} as const;

export const LIQUID_COLORS = {
  sheetBg: LIQUID_GLASS_CONFIG.overlay.sheet,
  sheetHeaderBg: 'rgba(255,255,255,0.0)',
  fullPageBg: LIQUID_GLASS_CONFIG.overlay.fullPage,
  fullPageHeaderBg: 'rgba(255,255,255,0.90)',
  floatingBg: LIQUID_GLASS_CONFIG.overlay.floating,
  surface: '#FFFFFF',
  surfaceStrong: 'rgba(255,255,255,0.96)',
  card: 'rgba(255,255,255,0.86)',
  cardGlass: 'rgba(255,255,255,0.84)',
  cardActive: 'rgba(255,255,255,0.97)',
  activeSegBg: 'rgba(255,255,255,0.95)',
  well: 'rgba(15,23,42,0.055)',
  pill: 'rgba(255,255,255,0.88)',
  pillActive: '#1D1D1F',
  borderLight: 'rgba(15,23,42,0.08)',
  borderSubtle: 'rgba(15,23,42,0.06)',
  borderGlass: 'rgba(255,255,255,0.90)',
  inkPrimary: '#1D1D1F',
  inkSecondary: '#3A3A3C',
  inkMuted: '#636366',
  inkSubtle: '#8E8E93',
  accent: '#007AFF',
  brandBlue: '#1959EE',
  accentSoft: 'rgba(0,122,255,0.08)',
  accentBorder: 'rgba(0,122,255,0.22)',
  danger: '#B91C1C',
  dangerBright: '#DC2626',
  dangerSoft: 'rgba(220,38,38,0.08)',
  success: '#15803D',
  successBright: '#16A34A',
  successSoft: 'rgba(22,163,74,0.10)',
  warn: '#B45309',
  warnSoft: 'rgba(245,158,11,0.12)',
};

export const liquidStyles = StyleSheet.create({
  sheet: {
    backgroundColor: LIQUID_COLORS.sheetBg,
    borderTopLeftRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopRightRadius: LIQUID_GLASS_CONFIG.radius.sheet,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: 'rgba(255,255,255,0.85)',
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 28,
    shadowOffset: { width: 0, height: -8 },
    elevation: 16,
  },
  sheetHeader: {
    backgroundColor: 'transparent',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: LIQUID_COLORS.borderLight,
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
    borderBottomColor: LIQUID_COLORS.borderLight,
    backgroundColor: LIQUID_COLORS.fullPageHeaderBg,
  },
  floatingIsland: {
    backgroundColor: LIQUID_COLORS.floatingBg,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.92)',
    shadowColor: '#0C1220',
    shadowOpacity: 0.14,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 7,
  },
  glassPill: {
    backgroundColor: LIQUID_COLORS.pill,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderGlass,
    shadowColor: '#0F172A',
    shadowOpacity: 0.10,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 5,
  },
  glassWell: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.well,
    padding: 4,
    flexDirection: 'row',
    alignItems: 'center',
  },
  activeSeg: {
    backgroundColor: LIQUID_COLORS.activeSegBg,
    borderRadius: LIQUID_GLASS_CONFIG.radius.activeSeg,
    shadowColor: '#0F172A',
    shadowOpacity: 0.10,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  glassCard: {
    backgroundColor: LIQUID_COLORS.cardGlass,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    shadowColor: '#0F172A',
    shadowOpacity: 0.05,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  glassCardActive: {
    backgroundColor: LIQUID_COLORS.cardActive,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1.5,
    borderColor: LIQUID_COLORS.inkPrimary,
  },
  glassGroupCard: {
    backgroundColor: LIQUID_COLORS.card,
    borderRadius: LIQUID_GLASS_CONFIG.radius.card,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.07)',
    overflow: 'hidden',
  },
  glassGroupRowBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(15,23,42,0.07)',
  },
  glassSearchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: LIQUID_COLORS.pill,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: LIQUID_COLORS.borderLight,
    paddingHorizontal: 12,
    height: 40,
  },
  glassIconBtn: {
    backgroundColor: LIQUID_COLORS.well,
    borderRadius: LIQUID_GLASS_CONFIG.radius.pill,
  },
  title: {
    fontFamily: LIQUID_FONT,
    fontSize: 18,
    fontWeight: '700',
    color: LIQUID_COLORS.inkPrimary,
    letterSpacing: -0.3,
  },
  sectionLabel: {
    fontFamily: LIQUID_FONT,
    fontSize: 11,
    fontWeight: '700',
    color: LIQUID_COLORS.inkMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.45,
  },
  body: {
    fontFamily: LIQUID_FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: LIQUID_COLORS.inkPrimary,
  },
  caption: {
    fontFamily: LIQUID_FONT,
    fontSize: 12,
    fontWeight: '500',
    color: LIQUID_COLORS.inkMuted,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
});
