import React, { createContext, useContext, useMemo, useState } from 'react';
import { Platform } from 'react-native';

export type PlatformThemeMode = 'ios' | 'android';
export type ColorMode = 'light' | 'dark';
export type SurfaceStyle = 'clean' | 'tonal';
export type PaletteId = 'default' | 'ocean' | 'sunset' | 'violet' | 'rose' | 'oled' | 'custom';

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const lig = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0, g = 0, b = 0;
  if (hue < 60) { r = c; g = x; }
  else if (hue < 120) { r = x; g = c; }
  else if (hue < 180) { g = c; b = x; }
  else if (hue < 240) { g = x; b = c; }
  else if (hue < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const toHex = (n: number) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export interface PalettePreset {
  id: PaletteId;
  label: string;
  swatchHex: string;
}

export const PALETTE_PRESETS: PalettePreset[] = [
  { id: 'default', label: 'Salvia', swatchHex: '#2E523F' },
  { id: 'ocean', label: 'Oceano', swatchHex: '#0284C7' },
  { id: 'sunset', label: 'Ambra', swatchHex: '#D97706' },
  { id: 'violet', label: 'Viola', swatchHex: '#7C3AED' },
  { id: 'rose', label: 'Rosa', swatchHex: '#E11D48' },
  { id: 'oled', label: 'OLED', swatchHex: '#0F172A' },
];

export interface AppPalette {
  bg: string;
  surface: string;
  surfaceAlt: string;
  well: string;
  text: string;
  textMuted: string;
  textTertiary: string;
  border: string;
  sep: string;
  accent: string;
  accentFg: string;
  accentSoft: string;
  accentSoftFg: string;
  success: string;
  successBg: string;
  danger: string;
  dangerBg: string;
  isDark: boolean;
  isAndroid: boolean;
}

function buildPalette(
  theme: PlatformThemeMode,
  colorMode: ColorMode,
  paletteId: PaletteId,
  surfaceStyle: SurfaceStyle = 'clean',
  customHue = 210,
): AppPalette {
  const isAndroid = theme === 'android';
  const isDark = colorMode === 'dark' || paletteId === 'oled';

  // Resolve accent tones + Material 3 tonal surface hues per palette
  // Default Android Material You theme: warm cream/ivory + sage green + sand chips
  let accent = isAndroid ? '#3E6146' : '#007AFF';
  let accentSoftLight = isAndroid ? '#C6D5C3' : 'rgba(0, 122, 255, 0.12)';
  let accentSoftDark = isAndroid ? 'rgba(134, 178, 146, 0.28)' : 'rgba(0, 122, 255, 0.28)';
  let accentSoftFgLight = isAndroid ? '#1D2F21' : '#007AFF';
  let accentSoftFgDark = isAndroid ? '#C9E2CE' : '#74B9FF';
  let m3BgLight = '#FAF7F2';
  let m3SurfaceAltLight = '#F3EFE7';
  let m3WellLight = '#EAE3D5';
  let m3BgDark = '#141715';
  let m3SurfaceDark = '#1C211E';
  let m3SurfaceAltDark = '#252B27';

  // Tonal M3 uses 3 clearly distinct intermediate steps (bg → surface → surfaceAlt → well)
  const useTonal = isAndroid && !isDark && surfaceStyle === 'tonal';
  let tonalBgLight = '#F3EFE7';
  let tonalSurfaceLight = '#FFFFFF';
  let tonalSurfaceAltLight = '#EDE7DC';
  let tonalWellLight = '#E2DAC9';

  if (paletteId === 'ocean') {
    accent = '#0284C7';
    accentSoftLight = '#CBE7F8';
    accentSoftDark = 'rgba(2, 132, 199, 0.32)';
    accentSoftFgLight = '#034B72';
    accentSoftFgDark = '#7DD3FC';
    m3BgLight = '#F0F6FA';
    m3SurfaceAltLight = '#E4EFF7';
    m3WellLight = '#D9E7F2';
    tonalBgLight = '#DCE8F2';
    tonalSurfaceLight = '#EDF4F9';
    tonalSurfaceAltLight = '#CEDFEA';
    tonalWellLight = '#BCD2E2';
    m3BgDark = '#0C141C';
    m3SurfaceDark = '#131E29';
    m3SurfaceAltDark = '#1C2B3A';
  } else if (paletteId === 'sunset') {
    accent = '#D97706';
    accentSoftLight = '#FCE3B6';
    accentSoftDark = 'rgba(217, 119, 6, 0.32)';
    accentSoftFgLight = '#713F12';
    accentSoftFgDark = '#FCD34D';
    m3BgLight = '#FBF6EE';
    m3SurfaceAltLight = '#F4ECDD';
    m3WellLight = '#ECE2CE';
    tonalBgLight = '#F2E5CF';
    tonalSurfaceLight = '#FAF3E7';
    tonalSurfaceAltLight = '#E8D5B5';
    tonalWellLight = '#DEC59B';
    m3BgDark = '#18130E';
    m3SurfaceDark = '#231C14';
    m3SurfaceAltDark = '#2E251B';
  } else if (paletteId === 'violet') {
    accent = '#7C3AED';
    accentSoftLight = '#E6DAFC';
    accentSoftDark = 'rgba(124, 58, 237, 0.32)';
    accentSoftFgLight = '#4C1D95';
    accentSoftFgDark = '#C4B5FD';
    m3BgLight = '#F5F2FB';
    m3SurfaceAltLight = '#ECE7F7';
    m3WellLight = '#E2DBF2';
    tonalBgLight = '#E5DCF4';
    tonalSurfaceLight = '#F3EEF9';
    tonalSurfaceAltLight = '#D8CBEF';
    tonalWellLight = '#C8B6E8';
    m3BgDark = '#14101C';
    m3SurfaceDark = '#1E1829';
    m3SurfaceAltDark = '#282038';
  } else if (paletteId === 'rose') {
    accent = '#E11D48';
    accentSoftLight = '#FCD6E0';
    accentSoftDark = 'rgba(225, 29, 72, 0.32)';
    accentSoftFgLight = '#881337';
    accentSoftFgDark = '#FDA4AF';
    m3BgLight = '#FBF2F4';
    m3SurfaceAltLight = '#F4E5E9';
    m3WellLight = '#EDD9DE';
    tonalBgLight = '#F2DCE2';
    tonalSurfaceLight = '#FBF0F3';
    tonalSurfaceAltLight = '#E9C9D2';
    tonalWellLight = '#DFB3C0';
    m3BgDark = '#1A1014';
    m3SurfaceDark = '#25171D';
    m3SurfaceAltDark = '#311F27';
  } else if (paletteId === 'oled') {
    accent = isAndroid ? '#34D399' : '#0A84FF';
    accentSoftLight = isAndroid ? 'rgba(52, 211, 153, 0.22)' : 'rgba(10, 132, 255, 0.22)';
    accentSoftDark = isAndroid ? 'rgba(52, 211, 153, 0.22)' : 'rgba(10, 132, 255, 0.24)';
    accentSoftFgLight = isAndroid ? '#6EE7B7' : '#64D2FF';
    accentSoftFgDark = isAndroid ? '#6EE7B7' : '#64D2FF';
    m3BgDark = '#000000';
    m3SurfaceDark = '#121214';
    m3SurfaceAltDark = '#1B1B1F';
  } else if (paletteId === 'custom') {
    // Automatically derive every light, tonal M3, and dark surface token from ONE hue slider (0-360)
    // Tuned for WCAG AA contrast (dark readable ink on soft light pills, bright ink on dark pills).
    accent = hslToHex(customHue, 74, isDark ? 64 : 38);
    accentSoftLight = hslToHex(customHue, 62, 87);
    accentSoftDark = hslToHex(customHue, 48, 23);
    accentSoftFgLight = hslToHex(customHue, 78, 18);
    accentSoftFgDark = hslToHex(customHue, 82, 84);
    m3BgLight = hslToHex(customHue, 24, 96);
    m3SurfaceAltLight = hslToHex(customHue, 28, 90);
    m3WellLight = hslToHex(customHue, 28, 84);
    tonalBgLight = hslToHex(customHue, 30, 88);
    tonalSurfaceLight = hslToHex(customHue, 26, 95);
    tonalSurfaceAltLight = hslToHex(customHue, 32, 81);
    tonalWellLight = hslToHex(customHue, 34, 74);
    m3BgDark = hslToHex(customHue, 22, 8);
    m3SurfaceDark = hslToHex(customHue, 20, 13);
    m3SurfaceAltDark = hslToHex(customHue, 20, 20);
  }

  if (isDark) {
    const isOled = paletteId === 'oled';
    return {
      bg: isOled ? '#000000' : isAndroid ? m3BgDark : '#0B0B0D',
      surface: isOled ? '#121214' : isAndroid ? m3SurfaceDark : '#1C1C1E',
      surfaceAlt: isOled ? '#1B1B1F' : isAndroid ? m3SurfaceAltDark : '#2C2C2E',
      well: isOled ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.09)',
      text: '#F5F5F7',
      textMuted: 'rgba(235, 235, 245, 0.65)',
      textTertiary: 'rgba(235, 235, 245, 0.36)',
      border: 'rgba(255, 255, 255, 0.08)',
      sep: 'rgba(255, 255, 255, 0.10)',
      accent,
      accentFg: isOled && isAndroid ? '#052E16' : '#FFFFFF',
      accentSoft: accentSoftDark,
      accentSoftFg: accentSoftFgDark,
      success: '#34D399',
      successBg: 'rgba(52, 211, 153, 0.18)',
      danger: '#F87171',
      dangerBg: 'rgba(248, 113, 113, 0.18)',
      isDark: true,
      isAndroid,
    };
  }

  return {
    bg: useTonal ? tonalBgLight : isAndroid ? m3BgLight : '#F2F2F7',
    surface: useTonal ? tonalSurfaceLight : '#FFFFFF',
    surfaceAlt: useTonal ? tonalSurfaceAltLight : isAndroid ? m3SurfaceAltLight : '#F2F2F7',
    well: useTonal ? tonalWellLight : isAndroid ? m3WellLight : 'rgba(118, 118, 128, 0.12)',
    text: isAndroid ? '#1F2421' : '#000000',
    textMuted: isAndroid ? '#5A615B' : 'rgba(60, 60, 67, 0.62)',
    textTertiary: isAndroid ? '#8B9089' : 'rgba(60, 60, 67, 0.34)',
    border: isAndroid ? 'rgba(31, 36, 33, 0.08)' : 'rgba(0, 0, 0, 0.07)',
    sep: isAndroid ? 'rgba(31, 36, 33, 0.10)' : 'rgba(60, 60, 67, 0.14)',
    accent,
    accentFg: '#FFFFFF',
    accentSoft: accentSoftLight,
    accentSoftFg: accentSoftFgLight,
    success: isAndroid ? '#1F4A33' : '#1E7E34',
    successBg: isAndroid ? '#D2E0D4' : '#E5F5EC',
    danger: isAndroid ? '#8C2D1B' : '#D70015',
    dangerBg: isAndroid ? '#F2CEC4' : 'rgba(255, 59, 48, 0.12)',
    isDark: false,
    isAndroid,
  };
}

interface PlatformThemeContextValue {
  /** Active visual theme (defaults to device OS on every app launch; volatile in memory). */
  theme: PlatformThemeMode;
  isAndroid: boolean;
  colorMode: ColorMode;
  surfaceStyle: SurfaceStyle;
  paletteId: PaletteId;
  customHue: number;
  mapThemed: boolean;
  palette: AppPalette;
  setTheme: (next: PlatformThemeMode) => void;
  setColorMode: (next: ColorMode) => void;
  setSurfaceStyle: (next: SurfaceStyle) => void;
  setPaletteId: (next: PaletteId) => void;
  setCustomHue: (hue: number) => void;
  setMapThemed: (next: boolean) => void;
}

const DEFAULT_MODE: PlatformThemeMode = Platform.OS === 'android' ? 'android' : 'ios';
const DEFAULT_PALETTE = buildPalette(DEFAULT_MODE, 'light', 'default', 'clean', 210);

const PlatformThemeContext = createContext<PlatformThemeContextValue>({
  theme: DEFAULT_MODE,
  isAndroid: DEFAULT_MODE === 'android',
  colorMode: 'light',
  surfaceStyle: 'clean',
  paletteId: 'default',
  customHue: 210,
  mapThemed: false,
  palette: DEFAULT_PALETTE,
  setTheme: () => {},
  setColorMode: () => {},
  setSurfaceStyle: () => {},
  setPaletteId: () => {},
  setCustomHue: () => {},
  setMapThemed: () => {},
});

export function PlatformThemeProvider({ children }: { children: React.ReactNode }) {
  // Intentionally volatile (not persisted): resets to device Platform.OS & light mode on relaunch.
  const [theme, setTheme] = useState<PlatformThemeMode>(DEFAULT_MODE);
  const [colorMode, setColorMode] = useState<ColorMode>('light');
  const [surfaceStyle, setSurfaceStyle] = useState<SurfaceStyle>('clean');
  const [paletteId, setPaletteId] = useState<PaletteId>('default');
  const [customHue, setCustomHue] = useState<number>(210);
  const [mapThemed, setMapThemed] = useState<boolean>(false);

  const value = useMemo<PlatformThemeContextValue>(() => {
    const palette = buildPalette(theme, colorMode, paletteId, surfaceStyle, customHue);
    return {
      theme,
      isAndroid: theme === 'android',
      colorMode,
      surfaceStyle,
      paletteId,
      customHue,
      mapThemed,
      palette,
      setTheme,
      setColorMode,
      setSurfaceStyle,
      setPaletteId,
      setCustomHue,
      setMapThemed,
    };
  }, [theme, colorMode, paletteId, surfaceStyle, customHue, mapThemed]);

  return (
    <PlatformThemeContext.Provider value={value}>
      {children}
    </PlatformThemeContext.Provider>
  );
}

export function usePlatformTheme(): PlatformThemeContextValue {
  return useContext(PlatformThemeContext);
}
