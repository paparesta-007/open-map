import type { ImageSourcePropType } from 'react-native';

export type FuelBrandKey = 'eni' | 'agip' | 'q8' | 'ip' | 'esso' | 'tamoil';

const BUNDLED_FUEL_BRAND_ICONS: Record<FuelBrandKey, ImageSourcePropType> = {
  eni: require('../../assets/fuel-brands/eni.png'),
  agip: require('../../assets/fuel-brands/agip.png'),
  q8: require('../../assets/fuel-brands/q8.png'),
  ip: require('../../assets/fuel-brands/ip.png'),
  esso: require('../../assets/fuel-brands/esso.png'),
  tamoil: require('../../assets/fuel-brands/tamoil.png'),
};

export function matchFuelBrandKey(brand?: string): FuelBrandKey | null {
  if (!brand) return null;
  const b = brand.toLowerCase();
  if (/\beni\b|enilive/.test(b)) return 'eni';
  if (/\bagip\b/.test(b)) return 'agip';
  if (/\b(q8|kuwait)\b/.test(b)) return 'q8';
  if (/\b(ip|api|italiana petroli)\b/.test(b)) return 'ip';
  if (/\besso\b/.test(b)) return 'esso';
  if (/\btamoil\b/.test(b)) return 'tamoil';
  return null;
}

export function getBundledFuelBrandIcon(brand?: string): ImageSourcePropType | null {
  const key = matchFuelBrandKey(brand);
  if (!key) return null;
  return BUNDLED_FUEL_BRAND_ICONS[key] ?? null;
}
