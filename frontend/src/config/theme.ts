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
    pillActiveClass: 'bg-rose-50 text-rose-900 border-rose-300',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    dotClass: 'bg-[#E11D48]',
  },
  train: {
    type: 'train',
    label: 'Treni',
    singularLabel: 'Treno Ferroviario',
    hex: '#9333EA',
    strokeHex: '#581C87',
    pillActiveClass: 'bg-purple-50 text-purple-900 border-purple-300',
    badgeClass: 'bg-purple-50 text-purple-800 border-purple-200',
    dotClass: 'bg-[#9333EA]',
  },
  tram: {
    type: 'tram',
    label: 'Tram',
    singularLabel: 'Tram Urbano',
    hex: '#16A34A',
    strokeHex: '#14532D',
    pillActiveClass: 'bg-emerald-50 text-emerald-900 border-emerald-300',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dotClass: 'bg-[#16A34A]',
  },
  metro: {
    type: 'metro',
    label: 'Metro',
    singularLabel: 'Metropolitana',
    hex: '#DB2777',
    strokeHex: '#831843',
    pillActiveClass: 'bg-pink-50 text-pink-900 border-pink-300',
    badgeClass: 'bg-pink-50 text-pink-800 border-pink-200',
    dotClass: 'bg-[#DB2777]',
  },
  bus: {
    type: 'bus',
    label: 'Pullman / Bus',
    singularLabel: 'Autobus / Pullman',
    hex: '#EA580C',
    strokeHex: '#7C2D12',
    pillActiveClass: 'bg-orange-50 text-orange-900 border-orange-300',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-200',
    dotClass: 'bg-[#EA580C]',
  },
  ship: {
    type: 'ship',
    label: 'Navi / Vaporetti',
    singularLabel: 'Unita Navale',
    hex: '#CA8A04',
    strokeHex: '#713F12',
    pillActiveClass: 'bg-amber-50 text-amber-900 border-amber-300',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-[#CA8A04]',
  },
};

export const REGION_PRESETS: RegionPreset[] = [
  { label: 'Torino', lat: 45.0703, lon: 7.6869, altitude: 18_000 },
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
