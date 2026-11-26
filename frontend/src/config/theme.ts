import type { RegionPreset, VehicleType } from '../types';

export interface CategoryTheme {
  type: VehicleType;
  label: string;
  singularLabel: string;
  /** Muted, non-saturated fill hex for canvas icons & dots */
  hex: string;
  strokeHex: string;
  pillActiveClass: string;
  badgeClass: string;
  dotClass: string;
}

export const ALL_VEHICLE_TYPES: VehicleType[] = [
  'aircraft',
  'train',
  'tram',
  'metro',
  'bus',
  'ship',
];

export const CATEGORY_THEMES: Record<VehicleType, CategoryTheme> = {
  aircraft: {
    type: 'aircraft',
    label: 'Aerei',
    singularLabel: 'Aeromobile',
    hex: '#E11D48',
    strokeHex: '#881337',
    pillActiveClass: 'bg-[#E11D48] text-white border-[#9F1239]',
    badgeClass: 'bg-[#E11D48] text-white border-[#9F1239]',
    dotClass: 'bg-[#E11D48]',
  },
  train: {
    type: 'train',
    label: 'Treni',
    singularLabel: 'Treno Ferroviario',
    hex: '#DC2626',
    strokeHex: '#7F1D1D',
    pillActiveClass: 'bg-[#DC2626] text-white border-[#991B1B]',
    badgeClass: 'bg-[#DC2626] text-white border-[#991B1B]',
    dotClass: 'bg-[#DC2626]',
  },
  tram: {
    type: 'tram',
    label: 'Tram',
    singularLabel: 'Tram Urbano',
    hex: '#15803D',
    strokeHex: '#14532D',
    pillActiveClass: 'bg-[#15803D] text-white border-[#14532D]',
    badgeClass: 'bg-[#15803D] text-white border-[#14532D]',
    dotClass: 'bg-[#15803D]',
  },
  metro: {
    type: 'metro',
    label: 'Metro',
    singularLabel: 'Metropolitana',
    hex: '#DB2777',
    strokeHex: '#831843',
    pillActiveClass: 'bg-[#DB2777] text-white border-[#9D174D]',
    badgeClass: 'bg-[#DB2777] text-white border-[#9D174D]',
    dotClass: 'bg-[#DB2777]',
  },
  bus: {
    type: 'bus',
    label: 'Pullman / Bus',
    singularLabel: 'Autobus / Pullman',
    hex: '#2563EB',
    strokeHex: '#1E40AF',
    pillActiveClass: 'bg-[#2563EB] text-white border-[#1E40AF]',
    badgeClass: 'bg-[#2563EB] text-white border-[#1E40AF]',
    dotClass: 'bg-[#2563EB]',
  },
  ship: {
    type: 'ship',
    label: 'Navi / Vaporetti',
    singularLabel: 'Unita Navale',
    hex: '#B45309',
    strokeHex: '#78350F',
    pillActiveClass: 'bg-[#B45309] text-white border-[#78350F]',
    badgeClass: 'bg-[#B45309] text-white border-[#78350F]',
    dotClass: 'bg-[#B45309]',
  },
};

export const REGION_PRESETS: RegionPreset[] = [
  { label: 'Torino', lat: 45.0703, lon: 7.6869, altitude: 18_000 },
  { label: 'Genova', lat: 44.4056, lon: 8.9463, altitude: 18_000 },
  { label: 'Milano', lat: 45.4642, lon: 9.19, altitude: 32_000 },
  { label: 'Roma', lat: 41.8967, lon: 12.4822, altitude: 22_000 },
  { label: 'Napoli', lat: 40.8518, lon: 14.2681, altitude: 22_000 },
  { label: 'Venezia', lat: 45.4384, lon: 12.3271, altitude: 15_000 },
  { label: 'Firenze', lat: 43.7731, lon: 11.256, altitude: 18_000 },
  { label: 'Bologna', lat: 44.4949, lon: 11.3426, altitude: 20_000 },
  { label: 'Italia', lat: 42.5, lon: 12.5, altitude: 1_450_000 },
  { label: 'Helsinki', lat: 60.1699, lon: 24.9384, altitude: 20_000 },
  { label: 'Boston', lat: 42.3601, lon: -71.0589, altitude: 22_000 },
  { label: 'Globo', lat: 41.0, lon: 11.0, altitude: 9_500_000 },
];
