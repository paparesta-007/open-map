import React from 'react';
import * as Cesium from 'cesium';
import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleRecord, VehicleType } from '../types';

export type IconVariant = VehicleType | 'helicopter';

const ICON_SIZE = 256;

function createHiDpiCanvas(draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(4, 4); // 4x supersampling over 64x64 logical space for razor-sharp WebGL billboards
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    draw(ctx);
  }
  return canvas;
}

function strokeWithHalo(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  fillHex: string,
  strokeHex: string,
) {
  // Crisp solid white outer halo (no shadowBlur to avoid muddy/scratched edges)
  ctx.lineWidth = 4.8;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke(path);

  ctx.fillStyle = fillHex;
  ctx.fill(path);

  ctx.lineWidth = 1.4;
  ctx.strokeStyle = strokeHex;
  ctx.stroke(path);
}

// All directional icons point UP (0° = North) inside a 64x64 logical space
function drawAircraftCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    // Sleek commercial jet with swept wings & tailplane
    const airframe = new Path2D(
      'M32 5.5 C34.3 5.5 35.8 9.2 36 14 L36.2 22.5 L57 34 L57 38.6 L36.2 32.8 L35.8 46.2 L44.5 52 L44.5 55.8 L32 52.8 L19.5 55.8 L19.5 52 L28.2 46.2 L27.8 32.8 L7 38.6 L7 34 L27.8 22.5 L28 14 C28.2 9.2 29.7 5.5 32 5.5 Z',
    );
    strokeWithHalo(ctx, airframe, hex, strokeHex);

    // Subtle cockpit windshield & fuselage spine highlight
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.beginPath();
    ctx.moveTo(29.8, 12.2);
    ctx.quadraticCurveTo(32, 9.8, 34.2, 12.2);
    ctx.lineTo(33.7, 14.3);
    ctx.quadraticCurveTo(32, 13.1, 30.3, 14.3);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255,255,255,0.42)';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(32, 18);
    ctx.lineTo(32, 46);
    ctx.stroke();
  });
}

function drawHelicopterCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 10 C36.6 10 39.2 15 39.2 22 C39.2 28 36 33 34.2 35 L34 49.5 L39.5 52.8 L39.5 56 L32 54.4 L24.5 56 L24.5 52.8 L30 49.5 L29.8 35 C28 33 24.8 28 24.8 22 C24.8 15 27.4 10 32 10 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Cockpit canopy
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.ellipse(32, 18.5, 4.2, 4.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Main rotor blades
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(13, 13);
    ctx.lineTo(51, 35);
    ctx.moveTo(51, 13);
    ctx.lineTo(13, 35);
    ctx.stroke();

    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(13, 13);
    ctx.lineTo(51, 35);
    ctx.moveTo(51, 13);
    ctx.lineTo(13, 35);
    ctx.stroke();
  });
}

function drawTrainCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.train;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 5.5 L42.5 17 L43.5 50.5 C43.5 54 41 56.5 37.5 56.5 L26.5 56.5 C23 56.5 20.5 54 20.5 50.5 L21.5 17 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Panoramic bullet windshield
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(24.5, 21.5);
    ctx.lineTo(32, 14.5);
    ctx.lineTo(39.5, 21.5);
    ctx.lineTo(38.5, 26);
    ctx.lineTo(25.5, 26);
    ctx.closePath();
    ctx.fill();

    // Roof rib & twin headlights
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(27.5, 31);
    ctx.lineTo(27.5, 50);
    ctx.moveTo(36.5, 31);
    ctx.lineTo(36.5, 50);
    ctx.stroke();
  });
}

function drawTramCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.tram;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 6.5 L41.5 14.5 L41.5 51.5 C41.5 54.5 39.2 56.5 36.2 56.5 L27.8 56.5 C24.8 56.5 22.5 54.5 22.5 51.5 L22.5 14.5 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Front cab windshield
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.roundRect(25.5, 14.5, 13, 6, 1.5);
    ctx.fill();

    // Pantograph diamond on roof
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(32, 25.5);
    ctx.lineTo(37.5, 32);
    ctx.lineTo(32, 38.5);
    ctx.lineTo(26.5, 32);
    ctx.closePath();
    ctx.stroke();

    // Articulation bellows line
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.beginPath();
    ctx.moveTo(24, 45);
    ctx.lineTo(40, 45);
    ctx.stroke();
  });
}

function drawMetroCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.metro;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 5.5 L43.5 17.5 C45.5 20 46.5 23.5 46.5 27.5 L46.5 47.5 C46.5 52.5 42.5 56.5 37.5 56.5 L26.5 56.5 C21.5 56.5 17.5 52.5 17.5 47.5 L17.5 27.5 C17.5 23.5 18.5 20 20.5 17.5 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Front visor
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.beginPath();
    ctx.roundRect(24, 15.5, 16, 5.2, 2);
    ctx.fill();

    // Crisp 'M' badge
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(24.5, 46.5);
    ctx.lineTo(24.5, 29.5);
    ctx.lineTo(32, 38.5);
    ctx.lineTo(39.5, 29.5);
    ctx.lineTo(39.5, 46.5);
    ctx.stroke();
  });
}

function drawBusCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.bus;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 7 L41.5 12.2 C43.2 13.3 44 15.5 44 18 L44 50.5 C44 53.8 41.5 56 38.2 56 L25.8 56 C22.5 56 20 53.8 20 50.5 L20 18 C20 15.5 20.8 13.3 22.5 12.2 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Wide panoramic bus windshield
    ctx.fillStyle = '#fffbeb';
    ctx.beginPath();
    ctx.roundRect(23, 14.8, 18, 6.8, 2.2);
    ctx.fill();

    // Roof AC pods & skylight
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.beginPath();
    ctx.roundRect(26.5, 27.5, 11, 8.5, 2);
    ctx.roundRect(27.5, 40, 9, 9, 2);
    ctx.fill();
  });
}

function drawShipCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.ship;
  return createHiDpiCanvas((ctx) => {
    const hull = new Path2D(
      'M32 5.5 L44 22 L42.2 51.5 C41.9 54.5 39.4 56.5 36.2 56.5 L27.8 56.5 C24.6 56.5 22.1 54.5 21.8 51.5 L20 22 Z',
    );
    strokeWithHalo(ctx, hull, hex, strokeHex);

    // Bridge & deck superstructure
    ctx.fillStyle = '#f0fdfa';
    ctx.beginPath();
    ctx.roundRect(25.5, 27, 13, 15, 2.5);
    ctx.fill();

    // Funnel accent
    ctx.fillStyle = strokeHex;
    ctx.beginPath();
    ctx.roundRect(29, 36, 6, 4.5, 1.2);
    ctx.fill();
  });
}

let cachedIconUrls: Record<IconVariant, string> | null = null;

export function getVehicleIconMap(): Record<IconVariant, string> {
  if (!cachedIconUrls) {
    cachedIconUrls = {
      aircraft: drawAircraftCanvas().toDataURL('image/png'),
      helicopter: drawHelicopterCanvas().toDataURL('image/png'),
      train: drawTrainCanvas().toDataURL('image/png'),
      tram: drawTramCanvas().toDataURL('image/png'),
      metro: drawMetroCanvas().toDataURL('image/png'),
      bus: drawBusCanvas().toDataURL('image/png'),
      ship: drawShipCanvas().toDataURL('image/png'),
    };
  }
  return cachedIconUrls;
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
 * Clean inline SVG glyph matching each vehicle category for HUD buttons, tooltips, and cards.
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
      <svg viewBox="0 0 24 24" className={className} fill="none">
        <path
          d="M12 4c2 0 3 2.2 3 5.2 0 2.5-1.2 4.3-2 5.2V20l2 1v1l-3-.6-3 .6v-1l2-1v-5.6c-.8-.9-2-2.7-2-5.2C9 6.2 10 4 12 4Z"
          fill={color}
        />
        <circle cx="12" cy="7.5" r="1.5" fill="#ffffff" fillOpacity="0.85" />
        <path d="M4.5 5.5l15 8.5M19.5 5.5L4.5 14" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
      </svg>
    );
  }

  switch (type) {
    case 'aircraft':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.2c.95 0 1.55 1.35 1.65 3.3V9.4l8.1 4.6v1.9l-8.1-2.4v5.3l3.3 2.2v1.5L12 21.2l-4.9 1.3V21l3.3-2.2v-5.3L2.3 15.9V14l8.1-4.6V5.5c.1-1.95.7-3.3 1.6-3.3Z"
            fill={color}
          />
          <path d="M12 5.5v11.5" stroke="#ffffff" strokeOpacity="0.45" strokeWidth="1" strokeLinecap="round" />
        </svg>
      );
    case 'train':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.2L16.7 7.4L17.2 19.5C17.2 21 16 22.2 14.5 22.2H9.5C8 22.2 6.8 21 6.8 19.5L7.3 7.4L12 2.2Z"
            fill={color}
          />
          <path d="M9.1 9.5L12 6.7L14.9 9.5V11.2H9.1V9.5Z" fill="#ffffff" />
          <path d="M10.3 13.5V19.2M13.7 13.5V19.2" stroke="#ffffff" strokeOpacity="0.75" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );
    case 'tram':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.6L16.2 6.3V19.6C16.2 21 15 22.2 13.6 22.2H10.4C9 22.2 7.8 21 7.8 19.6V6.3L12 2.6Z"
            fill={color}
          />
          <rect x="9.4" y="6.3" width="5.2" height="2.6" rx="0.7" fill="#ffffff" />
          <path
            d="M12 10.8L14.4 13.4L12 16L9.6 13.4L12 10.8Z"
            stroke="#ffffff"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path d="M9 18.2H15" stroke="#ffffff" strokeOpacity="0.65" strokeWidth="1.1" strokeLinecap="round" />
        </svg>
      );
    case 'metro':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.2L16.9 7.4C17.7 8.4 18.1 9.7 18.1 11.2V18.3C18.1 20.4 16.4 22.2 14.3 22.2H9.7C7.6 22.2 5.9 20.4 5.9 18.3V11.2C5.9 9.7 6.3 8.4 7.1 7.4L12 2.2Z"
            fill={color}
          />
          <rect x="9" y="6.3" width="6" height="2" rx="0.8" fill="#ffffff" fillOpacity="0.9" />
          <path
            d="M8.8 18V11.2L12 14.8L15.2 11.2V18"
            stroke="#ffffff"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'bus':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.8L16 5C16.8 5.4 17.2 6.3 17.2 7.3V19.6C17.2 21 16 22.2 14.6 22.2H9.4C8 22.2 6.8 21 6.8 19.6V7.3C6.8 6.3 7.2 5.4 8 5L12 2.8Z"
            fill={color}
          />
          <rect x="8.3" y="6.1" width="7.4" height="2.8" rx="0.9" fill="#ffffff" />
          <rect x="10" y="11" width="4" height="3.5" rx="0.8" fill="#ffffff" fillOpacity="0.55" />
          <rect x="10.4" y="16" width="3.2" height="3.4" rx="0.8" fill="#ffffff" fillOpacity="0.45" />
        </svg>
      );
    case 'ship':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.2L17 9.2L16.3 19.7C16.2 21.1 15 22.2 13.6 22.2H10.4C9 22.2 7.8 21.1 7.7 19.7L7 9.2L12 2.2Z"
            fill={color}
          />
          <rect x="9.5" y="10.8" width="5" height="5.8" rx="1" fill="#ffffff" />
          <rect x="10.8" y="14.2" width="2.4" height="1.8" rx="0.4" fill={color} />
        </svg>
      );
  }
}
