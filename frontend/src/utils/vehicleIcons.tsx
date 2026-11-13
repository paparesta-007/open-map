import React from 'react';
import * as Cesium from 'cesium';
import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleRecord, VehicleType } from '../types';

export type IconVariant = VehicleType | 'helicopter';

const ICON_SIZE = 80;

function createHiDpiCanvas(draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(1.25, 1.25); // Matched 1.25x scaling over 64x64 space to avoid WebGL minification aliasing
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    draw(ctx);
  }
  return canvas;
}

function drawJetIcon(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const airframe = new Path2D(
      'M32 6 C34.1 6 35.4 9.2 35.6 14 L35.8 23.2 L55.5 34.4 L55.5 38.6 L35.8 32.6 L35.4 46.2 L43.5 51.8 L43.5 55.2 L32 52.2 L20.5 55.2 L20.5 51.8 L28.6 46.2 L28.2 32.6 L8.5 38.6 L8.5 34.4 L28.2 23.2 L28.4 14 C28.6 9.2 29.9 6 32 6 Z',
    );
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(airframe);

    ctx.fillStyle = hex;
    ctx.fill(airframe);

    ctx.lineWidth = 1.25;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(airframe);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.moveTo(30, 12.2);
    ctx.quadraticCurveTo(32, 10, 34, 12.2);
    ctx.lineTo(33.5, 14.2);
    ctx.quadraticCurveTo(32, 13.1, 30.5, 14.2);
    ctx.closePath();
    ctx.fill();
  });
}

function drawHelicopterIcon(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 11 C36.2 11 38.6 15.6 38.6 22 C38.6 27.6 35.8 32 34 34 L33.8 48.5 L39 51.8 L39 55 L32 53.5 L25 55 L25 51.8 L30.2 48.5 L30 34 C28.2 32 25.4 27.6 25.4 22 C25.4 15.6 27.8 11 32 11 Z',
    );
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(body);
    ctx.fillStyle = hex;
    ctx.fill(body);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(body);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.6;
    ctx.beginPath();
    ctx.moveTo(14, 14);
    ctx.lineTo(50, 34);
    ctx.moveTo(50, 14);
    ctx.lineTo(14, 34);
    ctx.stroke();

    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(14, 14);
    ctx.lineTo(50, 34);
    ctx.moveTo(50, 14);
    ctx.lineTo(14, 34);
    ctx.stroke();
  });
}

/**
 * Draws a sleek, modern Google/Apple-Maps-style circular directional badge
 * with a sharp white transit pictogram inside and a clean directional pointer at 0° North.
 */
function drawDirectionalBadge(
  type: VehicleType,
  drawGlyph: (ctx: CanvasRenderingContext2D) => void,
): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES[type];
  return createHiDpiCanvas((ctx) => {
    // Directional pointer + circular badge combined silhouette
    const badge = new Path2D();
    badge.moveTo(32, 6);
    badge.lineTo(39.5, 16.5);
    badge.arc(32, 34, 19.5, -1.16, Math.PI + 1.16, false);
    badge.closePath();

    // Crisp white outer halo
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(badge);

    // Saturated muted category fill
    ctx.fillStyle = hex;
    ctx.fill(badge);

    // Subtle dark rim
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(badge);

    // Crisp white pictogram inside
    drawGlyph(ctx);
  });
}

function drawTrainIcon(): HTMLCanvasElement {
  return drawDirectionalBadge('train', (ctx) => {
    ctx.fillStyle = '#ffffff';
    const body = new Path2D(
      'M26.5 23.5 C25 23.5 24 24.6 24 26.2 V38.5 C24 40 25 41.2 26.5 41.2 L24.5 44.5 H27.2 L28.8 41.8 H35.2 L36.8 44.5 H39.5 L37.5 41.2 C39 41.2 40 40 40 38.5 V26.2 C40 24.6 39 23.5 37.5 23.5 Z',
    );
    ctx.fill(body);
    ctx.fillStyle = CATEGORY_THEMES.train.hex;
    ctx.beginPath();
    ctx.roundRect(26, 26, 12, 6.2, 1.4);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(27.5, 36.8, 1.4, 0, Math.PI * 2);
    ctx.arc(36.5, 36.8, 1.4, 0, Math.PI * 2);
    ctx.fill();
  });
}

function drawTramIcon(): HTMLCanvasElement {
  return drawDirectionalBadge('tram', (ctx) => {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(28, 22);
    ctx.lineTo(36, 22);
    ctx.moveTo(32, 22);
    ctx.lineTo(32, 25);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(24.5, 25, 15, 16, 3);
    ctx.fill();

    ctx.fillStyle = CATEGORY_THEMES.tram.hex;
    ctx.beginPath();
    ctx.roundRect(26.5, 27.2, 11, 5.8, 1.2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(28, 37.2, 1.35, 0, Math.PI * 2);
    ctx.arc(36, 37.2, 1.35, 0, Math.PI * 2);
    ctx.fill();
  });
}

function drawMetroIcon(): HTMLCanvasElement {
  return drawDirectionalBadge('metro', (ctx) => {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(24.5, 42);
    ctx.lineTo(24.5, 26);
    ctx.lineTo(32, 35);
    ctx.lineTo(39.5, 26);
    ctx.lineTo(39.5, 42);
    ctx.stroke();
  });
}

function drawBusIcon(): HTMLCanvasElement {
  return drawDirectionalBadge('bus', (ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(24, 24.5, 16, 17, 3);
    ctx.fill();

    ctx.fillStyle = CATEGORY_THEMES.bus.hex;
    ctx.beginPath();
    ctx.roundRect(26, 26.8, 12, 6, 1.2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(27.5, 37.5, 1.35, 0, Math.PI * 2);
    ctx.arc(36.5, 37.5, 1.35, 0, Math.PI * 2);
    ctx.fill();
  });
}

function drawShipIcon(): HTMLCanvasElement {
  return drawDirectionalBadge('ship', (ctx) => {
    ctx.fillStyle = '#ffffff';
    const ship = new Path2D('M32 23 L38.5 32.5 L36.8 42.5 H27.2 L25.5 32.5 Z');
    ctx.fill(ship);
    ctx.fillStyle = CATEGORY_THEMES.ship.hex;
    ctx.beginPath();
    ctx.roundRect(29, 32, 6, 5.2, 1);
    ctx.fill();
  });
}

let cachedIconUrls: Record<IconVariant, string> | null = null;

export function getVehicleIconMap(): Record<IconVariant, string> {
  if (!cachedIconUrls) {
    cachedIconUrls = {
      aircraft: drawJetIcon().toDataURL('image/png'),
      helicopter: drawHelicopterIcon().toDataURL('image/png'),
      train: drawTrainIcon().toDataURL('image/png'),
      tram: drawTramIcon().toDataURL('image/png'),
      metro: drawMetroIcon().toDataURL('image/png'),
      bus: drawBusIcon().toDataURL('image/png'),
      ship: drawShipIcon().toDataURL('image/png'),
    };
  }
  return cachedIconUrls;
}

let cachedStopPinUrls: Record<VehicleType, string> | null = null;

/**
 * Crisp Google-Maps-style transit stop pins for interactive map stop markers.
 */
export function getStopPinIconMap(): Record<VehicleType, string> {
  if (!cachedStopPinUrls) {
    const types: VehicleType[] = ['aircraft', 'train', 'tram', 'metro', 'bus', 'ship'];
    const map = {} as Record<VehicleType, string>;
    for (const t of types) {
      const { hex, strokeHex } = CATEGORY_THEMES[t];
      const canvas = createHiDpiCanvas((ctx) => {
        // Rounded square stop sign
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = strokeHex;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.roundRect(14, 14, 36, 36, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = hex;
        ctx.beginPath();
        ctx.roundRect(18, 18, 28, 28, 7);
        ctx.fill();

        // Crisp white stop symbol inside
        ctx.fillStyle = '#ffffff';
        if (t === 'metro') {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2.8;
          ctx.beginPath();
          ctx.moveTo(25.5, 39);
          ctx.lineTo(25.5, 25.5);
          ctx.lineTo(32, 33);
          ctx.lineTo(38.5, 25.5);
          ctx.lineTo(38.5, 39);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.roundRect(24.5, 23.5, 15, 16, 2.5);
          ctx.fill();
          ctx.fillStyle = hex;
          ctx.beginPath();
          ctx.roundRect(26.5, 25.5, 11, 5.5, 1);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(28, 35.5, 1.3, 0, Math.PI * 2);
          ctx.arc(36, 35.5, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      map[t] = canvas.toDataURL('image/png');
    }
    cachedStopPinUrls = map;
  }
  return cachedStopPinUrls;
}

export function resolveIconVariant(record: VehicleRecord): IconVariant {
  if (record.type === 'aircraft' && record.meta?.isHelicopter) {
    return 'helicopter';
  }
  return record.type;
}

/**
 * Extracts a concise, human-readable line or callsign label to display on/with the vehicle icon.
 */
export function extractVehicleBadgeLabel(record: VehicleRecord): string {
  if (
    record.type === 'bus' ||
    record.type === 'tram' ||
    record.type === 'metro' ||
    record.type === 'train'
  ) {
    const rawLine = (record.meta?.routeId || record.callsign || '').trim();
    const cleaned = rawLine.replace(/^(GTT|ATM|ATAC|TRENITALIA)\s+/i, '').trim();
    if (cleaned) {
      return cleaned.length > 8 ? cleaned.slice(0, 8) : cleaned;
    }
  }
  const cs = (record.callsign || record.id).trim();
  return cs.length > 10 ? cs.slice(0, 10) : cs;
}

export const CESIUM_VEHICLE_COLORS: Record<VehicleType, Cesium.Color> = {
  aircraft: Cesium.Color.fromCssColorString(CATEGORY_THEMES.aircraft.hex),
  train: Cesium.Color.fromCssColorString(CATEGORY_THEMES.train.hex),
  tram: Cesium.Color.fromCssColorString(CATEGORY_THEMES.tram.hex),
  metro: Cesium.Color.fromCssColorString(CATEGORY_THEMES.metro.hex),
  bus: Cesium.Color.fromCssColorString(CATEGORY_THEMES.bus.hex),
  ship: Cesium.Color.fromCssColorString(CATEGORY_THEMES.ship.hex),
};

export const CESIUM_STROKE_COLORS: Record<VehicleType, Cesium.Color> = {
  aircraft: Cesium.Color.fromCssColorString('#ffffff'),
  train: Cesium.Color.fromCssColorString('#ffffff'),
  tram: Cesium.Color.fromCssColorString('#ffffff'),
  metro: Cesium.Color.fromCssColorString('#ffffff'),
  bus: Cesium.Color.fromCssColorString('#ffffff'),
  ship: Cesium.Color.fromCssColorString('#ffffff'),
};

/**
 * Crisp inline SVG glyph matching each vehicle category for HUD buttons, tooltips, and cards.
 */
export function VehicleGlyph({
  type,
  isHelicopter,
  className = 'w-4 h-4',
}: {
  type: VehicleType;
  isHelicopter?: boolean;
  className?: string;
}) {
  const color = CATEGORY_THEMES[type].hex;

  if (type === 'aircraft' && isHelicopter) {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
        <path
          d="M12 4c2 0 3 2.2 3 5.2 0 2.5-1.2 4.3-2 5.2V20l2 1v1l-3-.6-3 .6v-1l2-1v-5.6c-.8-.9-2-2.7-2-5.2C9 6.2 10 4 12 4Z"
          fill={color}
        />
        <circle cx="12" cy="7.5" r="1.5" fill="#ffffff" fillOpacity="0.9" />
        <path d="M4.5 5.5l15 8.5M19.5 5.5L4.5 14" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    );
  }

  switch (type) {
    case 'aircraft':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path
            d="M12 2.2c.95 0 1.55 1.35 1.65 3.3V9.4l8.1 4.6v1.9l-8.1-2.4v5.3l3.3 2.2v1.5L12 21.2l-4.9 1.3V21l3.3-2.2v-5.3L2.3 15.9V14l8.1-4.6V5.5c.1-1.95.7-3.3 1.6-3.3Z"
            fill={color}
          />
        </svg>
      );
    case 'train':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <rect x="6" y="3" width="12" height="14.5" rx="3.2" fill={color} />
          <rect x="8" y="5.5" width="8" height="4.8" rx="1.2" fill="#ffffff" />
          <circle cx="9.2" cy="13.8" r="1.15" fill="#ffffff" />
          <circle cx="14.8" cy="13.8" r="1.15" fill="#ffffff" />
          <path d="M8.5 17.8L6.5 21.2M15.5 17.8L17.5 21.2" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
    case 'tram':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path d="M9 2.8h6M12 2.8v2.4" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          <rect x="6.5" y="5.2" width="11" height="14.2" rx="3" fill={color} />
          <rect x="8.3" y="7.4" width="7.4" height="4.6" rx="1" fill="#ffffff" />
          <circle cx="9.4" cy="15.4" r="1.15" fill="#ffffff" />
          <circle cx="14.6" cy="15.4" r="1.15" fill="#ffffff" />
          <path d="M9 19.6l-1.5 2M15 19.6l1.5 2" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      );
    case 'metro':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <circle cx="12" cy="12" r="9.5" fill={color} />
          <path
            d="M8.2 16.2V8.2L12 12.8L15.8 8.2V16.2"
            stroke="#ffffff"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'bus':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <rect x="5.5" y="3.5" width="13" height="15.5" rx="3" fill={color} />
          <rect x="7.5" y="6" width="9" height="5" rx="1.1" fill="#ffffff" />
          <circle cx="8.8" cy="14.8" r="1.15" fill="#ffffff" />
          <circle cx="15.2" cy="14.8" r="1.15" fill="#ffffff" />
          <path d="M7.5 19.2v1.6M16.5 19.2v1.6" stroke={color} strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case 'ship':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path
            d="M12 2.5L17.2 9.5L16.2 19.6C16.1 21 15 22 13.6 22H10.4C9 22 7.9 21 7.8 19.6L6.8 9.5L12 2.5Z"
            fill={color}
          />
          <rect x="9.5" y="10.8" width="5" height="5.5" rx="1" fill="#ffffff" />
        </svg>
      );
  }
}
