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
    hex: '#3b7197',
    strokeHex: '#1e3a52',
    pillActiveClass: 'bg-sky-50/95 text-sky-900 border-sky-300/90',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
    dotClass: 'bg-[#3b7197]',
  },
  train: {
    type: 'train',
    label: 'Treni',
    singularLabel: 'Treno Ferroviario',
    hex: '#5762a8',
    strokeHex: '#2d3463',
    pillActiveClass: 'bg-indigo-50/95 text-indigo-900 border-indigo-300/90',
    badgeClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    dotClass: 'bg-[#5762a8]',
  },
  tram: {
    type: 'tram',
    label: 'Tram',
    singularLabel: 'Tram Urbano',
    hex: '#467d5e',
    strokeHex: '#214732',
    pillActiveClass: 'bg-emerald-50/95 text-emerald-900 border-emerald-300/90',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    dotClass: 'bg-[#467d5e]',
  },
  metro: {
    type: 'metro',
    label: 'Metro',
    singularLabel: 'Metropolitana',
    hex: '#ab5465',
    strokeHex: '#5c2330',
    pillActiveClass: 'bg-rose-50/95 text-rose-900 border-rose-300/90',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    dotClass: 'bg-[#ab5465]',
  },
  bus: {
    type: 'bus',
    label: 'Pullman / Bus',
    singularLabel: 'Autobus / Pullman',
    hex: '#b5783a',
    strokeHex: '#5e3a14',
    pillActiveClass: 'bg-amber-50/95 text-amber-900 border-amber-300/90',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-[#b5783a]',
  },
  ship: {
    type: 'ship',
    label: 'Navi / Vaporetti',
    singularLabel: 'Unita Navale',
    hex: '#368077',
    strokeHex: '#18453f',
    pillActiveClass: 'bg-teal-50/95 text-teal-900 border-teal-300/90',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200',
    dotClass: 'bg-[#368077]',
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
