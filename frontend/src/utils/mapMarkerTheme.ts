import type { Map as MapLibreMap } from 'maplibre-gl';
import type { VehicleType } from '../types';
import { ensureMultiModeStopSprite } from './vehicleIcons';

/**
 * Single source of truth for map marker styling across /map, /orari, and /itinerario.
 * Modifying values here updates all map views consistently.
 */
export const STOP_PIN_STYLE = {
  minZoomIcons: 10.2,
  minZoomLabels: 12.2,
  /** Interactive stops viewport load threshold for /orari */
  minZoomViewportStops: 13.5,
  iconSizeStops: {
    z10_5: 0.625,
    z13_5: 0.6875,
    z15_5: 0.75,
  },
  selectedScale: 1.15,
  defaultScale: 1.0,
  labelFont: ['Noto Sans Bold'] as string[],
  labelSize: 10.5,
  labelOffset: [0, 1.45] as [number, number],
  labelMaxWidth: 9.5,
  labelColor: '#171717',
  labelHaloColor: 'rgba(255,255,255,0.95)',
  labelHaloWidth: 2.0,
  labelHaloBlur: 0.3,
};

export const VEHICLE_BADGE_STYLE = {
  circleRadiusDefault: 10.2,
  circleRadiusSelected: 12.8,
  circleStrokeColor: '#18181B',
  circleStrokeWidth: 1.35,
  circleSelectedStrokeColor: '#FFFFFF',
  circleSelectedStrokeWidth: 2.4,
  textFont: ['Noto Sans Bold'] as string[],
  textSizeShort: 8.8,
  textSizeLong: 7.5,
  textSizeSelectedShort: 10.0,
  textSizeSelectedLong: 8.5,
  opIconScaleDefault: 0.72,
  opIconScaleSelected: 0.92,
  coneScaleDefault: 0.72,
  coneScaleSelected: 0.92,
  extrusionOpacity: 0.94,
  labelColor: '#111111',
  labelHaloColor: 'rgba(255,255,255,0.96)',
  labelHaloWidth: 2.0,
  fallbackColors: {
    bus: '#2563EB',
    tram: '#D97706',
    metro: '#E30613',
    train: '#008065',
    ship: '#0284C7',
    aircraft: '#0EA5E9',
  } as Record<string, string>,
};

export function getContrastTextColor(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 155 ? '#111111' : '#FFFFFF';
}

export function resolveStopMarkerIconId(
  map: MapLibreMap,
  vehicleType: VehicleType | undefined,
  vehicleTypes: VehicleType[] | undefined,
  lat: number,
  lon: number,
): string {
  const validMulti = (vehicleTypes || []).filter(
    (t) => t in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 },
  );
  if (validMulti.length >= 2) {
    return ensureMultiModeStopSprite(map, validMulti);
  }
  const valid =
    vehicleType && vehicleType in { aircraft: 1, train: 1, tram: 1, metro: 1, bus: 1, ship: 1 };
  const isItalianMetro =
    vehicleType === 'metro' && lat >= 36.4 && lat <= 47.2 && lon >= 6.5 && lon <= 18.8;
  if (isItalianMetro) return 'stop:metro_it';
  return `stop:${valid ? vehicleType : 'bus'}`;
}

export function cleanVehicleBadgeText(
  raw?: string,
  vType?: VehicleType,
  source?: string,
): string {
  const base = (raw || '').trim().split(/[·•|]/)[0].trim();
  if (vType === 'metro') {
    if (!base || /^metro$/i.test(base)) {
      const s = (source || '').toLowerCase();
      if (s.includes('torino') || s.includes('gtt')) return 'M1';
      return 'M';
    }
    const mMatch = base.match(/\b(M\d+[A-Z]?)\b/i);
    if (mMatch) return mMatch[1].toUpperCase();
  }
  if (!base) {
    if (vType === 'tram') return 'T';
    if (vType === 'train') return 'R';
    return 'B';
  }
  const stripped = base.replace(/^(gtt|atm|atac|trenitalia|linea|line|bus|tram)\s+/i, '').trim();
  return (stripped || base).slice(0, 5);
}

export function formatStopMapLabel(rawName: string): string {
  const trimmed = rawName.trim();
  const fermataPrefix = trimmed.match(/^fermata\s+(?:\d+\s*[-–:]\s*)?(.+)$/i);
  if (fermataPrefix?.[1]) return fermataPrefix[1].trim();
  const bareIdPrefix = trimmed.match(/^\d{2,6}\s*[-–:]\s*(.+)$/);
  if (bareIdPrefix?.[1]) return bareIdPrefix[1].trim();
  return trimmed;
}
