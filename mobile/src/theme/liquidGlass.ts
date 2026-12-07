import { StyleSheet } from 'react-native';

/**
 * Clean Solid White Material System for Android & iOS.
 * Crisp white surfaces, hairline borders, zero heavy shadows/elevation.
 */
export const LIQUID_COLORS = {
  sheetBg: '#FFFFFF',
  sheetHeaderBg: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceStrong: '#FFFFFF',
  card: '#FFFFFF',
  cardActive: '#F8FAFC',
  well: '#F1F5F9',
  pill: '#FFFFFF',
  pillActive: '#1D1D1F',
  borderLight: '#E2E8F0',
  borderSubtle: '#E2E8F0',
  inkPrimary: '#1D1D1F',
  inkSecondary: '#3A3A3C',
  inkMuted: '#636366',
  accent: '#007AFF',
  accentSoft: '#EFF6FF',
  accentBorder: '#BFDBFE',
};

export const liquidStyles = StyleSheet.create({
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
    shadowOpacity: 0,
    elevation: 0,
  },
  sheetHeader: {
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E2E8F0',
  },
  glassPill: {
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowOpacity: 0,
    elevation: 0,
  },
  glassCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowOpacity: 0,
    elevation: 0,
  },
  glassCardActive: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowOpacity: 0,
    elevation: 0,
  },
  glassIconBtn: {
    backgroundColor: '#F1F5F9',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E2E8F0',
  },
});
