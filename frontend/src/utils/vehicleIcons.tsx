import React from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type {
  EverydayPoiCategory,
  GbfsBrandKey,
  MicromobilityVehicleCategory,
  VehicleRecord,
  VehicleType,
} from '../types';
import { OPERATOR_LOGOS, type OperatorLogoKey } from './operatorLogos';

export type IconVariant =
  | 'aircraft'
  | 'aircraft_heavy'
  | 'aircraft_medium'
  | 'aircraft_regional'
  | 'aircraft_light'
  | 'helicopter'
  | 'train'
  | 'tram'
  | 'metro'
  | 'bus'
  | 'ship';

const ICON_SIZE = 128;

function createHiDpiCanvas(draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(2, 2); // 2x supersampling over 64x64 space (128x128 @ pixelRatio 3/4 = razor sharp HiDPI without non-mipmap shimmer)
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    draw(ctx);
  }
  return canvas;
}

/**
 * Widebody heavy jet silhouette (B777 / A350 / A380 / B747) — FR24 style
 */
function drawHeavyJetIcon(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const airframe = new Path2D(
      'M32 4 C34.8 4 36.2 7.8 36.5 13 L36.7 21.5 L58.5 34.5 L58.5 39.2 L36.6 32.8 L36.1 47.2 L45.5 53.5 L45.5 57.2 L32 53.8 L18.5 57.2 L18.5 53.5 L27.9 47.2 L27.4 32.8 L5.5 39.2 L5.5 34.5 L27.3 21.5 L27.5 13 C27.8 7.8 29.2 4 32 4 Z',
    );
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(airframe);
    ctx.fillStyle = hex;
    ctx.fill(airframe);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(airframe);

    // Subtle 4 under-wing engine nacelle ticks for widebody distinction
    ctx.fillStyle = strokeHex;
    ctx.fillRect(19.5, 25.5, 2.2, 4.5);
    ctx.fillRect(42.3, 25.5, 2.2, 4.5);

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.moveTo(29.8, 10.6);
    ctx.quadraticCurveTo(32, 8.2, 34.2, 10.6);
    ctx.lineTo(33.7, 12.8);
    ctx.quadraticCurveTo(32, 11.7, 30.3, 12.8);
    ctx.closePath();
    ctx.fill();
  });
}

/**
 * Standard commercial single-aisle jet (A320 / B737 / A220) — FR24 style
 */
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

/**
 * Regional turboprop / commuter jet (ATR72 / Dash-8 / CRJ / E175) — FR24 style
 */
function drawRegionalAircraftIcon(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const airframe = new Path2D(
      'M32 8 C33.8 8 34.8 11 35 15 L35.1 25.5 L54.5 29.2 L54.5 33.4 L35.1 32 L34.7 46.5 L41.8 51.2 L41.8 54.4 L32 51.8 L22.2 54.4 L22.2 51.2 L29.3 46.5 L28.9 32 L9.5 33.4 L9.5 29.2 L28.9 25.5 L29 15 C29.2 11 30.2 8 32 8 Z',
    );
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(airframe);
    ctx.fillStyle = hex;
    ctx.fill(airframe);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(airframe);
  });
}

/**
 * Light propeller aircraft (Cessna / Piper / ultralight) — FR24 style
 */
function drawLightAircraftIcon(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const airframe = new Path2D(
      'M32 10 C33.5 10 34.4 13 34.5 17 L34.5 25 L52 26.2 L52 31.2 L34.4 31 L33.8 46.8 L40.5 50.8 L40.5 53.6 L32 51.4 L23.5 53.6 L23.5 50.8 L30.2 46.8 L29.6 31 L12 31.2 L12 26.2 L29.5 25 L29.5 17 C29.6 13 30.5 10 32 10 Z',
    );
    // Propeller arc at nose
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.moveTo(25, 9.5);
    ctx.lineTo(39, 9.5);
    ctx.stroke();

    ctx.lineWidth = 4.4;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(airframe);
    ctx.fillStyle = hex;
    ctx.fill(airframe);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(airframe);

    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(25.5, 9.5);
    ctx.lineTo(38.5, 9.5);
    ctx.stroke();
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

function drawCleanCircleBadge(
  type: 'bus' | 'tram' | 'metro',
  text: string,
  customHex?: string,
  customFgHex?: string,
): HTMLCanvasElement {
  const { hex: defaultHex, strokeHex } = CATEGORY_THEMES[type];
  const hex = customHex || defaultHex;
  const fgHex = customFgHex || '#ffffff';
  const cleanText = text.trim().slice(0, 5) || (type === 'metro' ? 'M' : type === 'tram' ? 'T' : 'B');

  return createHiDpiCanvas((ctx) => {
    const cx = 32;
    const cy = 32;
    const radius = 21.5;

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = hex;
    ctx.fill();

    ctx.lineWidth = 1.4;
    ctx.strokeStyle = customHex ? 'rgba(0, 0, 0, 0.25)' : strokeHex;
    ctx.stroke();

    const fontSize =
      cleanText.length <= 2 ? 17.5 : cleanText.length === 3 ? 14 : cleanText.length === 4 ? 11.5 : 9.8;

    ctx.fillStyle = fgHex;
    ctx.font = `800 ${fontSize}px Inter, system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(cleanText, cx, cy + 0.8);
  });
}

function drawTramIcon(): HTMLCanvasElement {
  return drawCleanCircleBadge('tram', 'T');
}

function drawMetroIcon(): HTMLCanvasElement {
  return drawCleanCircleBadge('metro', 'M');
}

function drawBusIcon(): HTMLCanvasElement {
  return drawCleanCircleBadge('bus', 'B');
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

/**
 * Top-down articulated 2D sprites rendered when zoomed close in 2D street view,
 * rotating smoothly with heading along streets and railway tracks.
 */
function draw2dBusSprite(colorHex?: string): HTMLCanvasElement {
  const hex = colorHex || CATEGORY_THEMES.bus.hex;
  const strokeHex = colorHex ? '#1F2937' : CATEGORY_THEMES.bus.strokeHex;
  return createHiDpiCanvas((ctx) => {
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(22, 10, 20, 44, 6);
    ctx.stroke();

    ctx.fillStyle = hex;
    ctx.beginPath();
    ctx.roundRect(22, 10, 20, 44, 6);
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = strokeHex;
    ctx.stroke();

    // Panoramic front windshield facing North (0 deg)
    ctx.fillStyle = '#292524';
    ctx.beginPath();
    ctx.roundRect(24.2, 12.2, 15.6, 7.2, 3.2);
    ctx.fill();

    // Rooftop HVAC module
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.beginPath();
    ctx.roundRect(26, 26, 12, 13, 2.2);
    ctx.fill();
  });
}

function draw2dTramCarSprite(isFront: boolean): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.tram;
  return createHiDpiCanvas((ctx) => {
    const hull = isFront
      ? 'M32 7 C38.5 7 42 12 42 18.5 V55 C42 56.5 40.8 57.5 39.2 57.5 H24.8 C23.2 57.5 22 56.5 22 55 V18.5 C22 12 25.5 7 32 7 Z'
      : 'M24.8 6.5 H39.2 C40.8 6.5 42 7.5 42 9 V45.5 C42 52 38.5 57 32 57 C25.5 57 22 52 22 45.5 V9 C22 7.5 23.2 6.5 24.8 6.5 Z';

    const path = new Path2D(hull);
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(path);

    ctx.fillStyle = hex;
    ctx.fill(path);
    ctx.lineWidth = 1.35;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(path);

    // Driver windshield
    ctx.fillStyle = '#171717';
    if (isFront) {
      ctx.beginPath();
      ctx.moveTo(25, 14.5);
      ctx.quadraticCurveTo(32, 9.5, 39, 14.5);
      ctx.lineTo(38, 19);
      ctx.lineTo(26, 19);
      ctx.closePath();
      ctx.fill();

      // Pantograph diamond on lead roof
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(32, 23.5);
      ctx.lineTo(36.5, 29);
      ctx.lineTo(32, 34.5);
      ctx.lineTo(27.5, 29);
      ctx.closePath();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.roundRect(26, 22, 12, 16, 2);
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.fill();

      ctx.fillStyle = '#171717';
      ctx.beginPath();
      ctx.moveTo(25, 49.5);
      ctx.quadraticCurveTo(32, 54.5, 39, 49.5);
      ctx.lineTo(38, 45);
      ctx.lineTo(26, 45);
      ctx.closePath();
      ctx.fill();
    }
  });
}

function draw2dTramSprite(): HTMLCanvasElement {
  return draw2dTramCarSprite(true);
}

function draw2dTrainCarSprite(
  part: 'front' | 'mid' | 'rear',
  colorHex?: string,
): HTMLCanvasElement {
  const hex = colorHex || CATEGORY_THEMES.train.hex;
  const isWhite = /^#(fff|ffffff|f8fafc)$/i.test(hex.trim());
  const strokeHex = isWhite ? '#475569' : colorHex ? '#1F2937' : CATEGORY_THEMES.train.strokeHex;
  const roofRibColor = isWhite ? '#E30613' : 'rgba(255,255,255,0.72)';
  const outerStroke = isWhite ? '#334155' : '#ffffff';

  return createHiDpiCanvas((ctx) => {
    // Vestibule couplers on adjacent ends
    ctx.fillStyle = '#334155';
    if (part === 'mid' || part === 'rear') {
      ctx.fillRect(27.5, 1.8, 9, 4.2);
    }
    if (part === 'front' || part === 'mid') {
      ctx.fillRect(27.5, 58, 9, 4.2);
    }

    let hull: Path2D;
    if (part === 'front') {
      hull = new Path2D(
        'M32 4 C38.5 4 41.5 10.5 41.5 19.5 V56.5 C41.5 58.2 40.2 59.2 38.6 59.2 H25.4 C23.8 59.2 22.5 58.2 22.5 56.5 V19.5 C22.5 10.5 25.5 4 32 4 Z',
      );
    } else if (part === 'rear') {
      hull = new Path2D(
        'M22.5 7.5 C22.5 5.8 23.8 4.8 25.4 4.8 H38.6 C40.2 4.8 41.5 5.8 41.5 7.5 V44.5 C41.5 53.5 38.5 60 32 60 C25.5 60 22.5 53.5 22.5 44.5 Z',
      );
    } else {
      hull = new Path2D(
        'M25 5.2 H39 C40.5 5.2 41.5 6.2 41.5 7.7 V56.3 C41.5 57.8 40.5 58.8 39 58.8 H25 C23.5 58.8 22.5 57.8 22.5 56.3 V7.7 C22.5 6.2 23.5 5.2 25 5.2 Z',
      );
    }

    ctx.lineWidth = 4.6;
    ctx.strokeStyle = outerStroke;
    ctx.stroke(hull);

    ctx.fillStyle = hex;
    ctx.fill(hull);
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(hull);

    if (part === 'front') {
      // Aerodynamic front cab windshield
      ctx.fillStyle = '#18181B';
      ctx.beginPath();
      ctx.moveTo(25.2, 13.8);
      ctx.quadraticCurveTo(32, 7.8, 38.8, 13.8);
      ctx.lineTo(37.2, 19);
      ctx.lineTo(26.8, 19);
      ctx.closePath();
      ctx.fill();

      // Pantograph + roof HVAC
      ctx.strokeStyle = isWhite ? '#475569' : '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(32, 22.5);
      ctx.lineTo(36.2, 27.5);
      ctx.lineTo(32, 32.5);
      ctx.lineTo(27.8, 27.5);
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = roofRibColor;
      ctx.beginPath();
      ctx.roundRect(28.5, 36.5, 7, 15.5, 2);
      ctx.fill();
    } else if (part === 'rear') {
      ctx.fillStyle = roofRibColor;
      ctx.beginPath();
      ctx.roundRect(28.5, 11.5, 7, 15.5, 2);
      ctx.fill();

      ctx.strokeStyle = isWhite ? '#475569' : '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(32, 31);
      ctx.lineTo(36.2, 36);
      ctx.lineTo(32, 41);
      ctx.lineTo(27.8, 36);
      ctx.closePath();
      ctx.stroke();

      // Rear cab glass + tail lamps
      ctx.fillStyle = '#18181B';
      ctx.beginPath();
      ctx.moveTo(25.2, 50.2);
      ctx.quadraticCurveTo(32, 56.2, 38.8, 50.2);
      ctx.lineTo(37.2, 45);
      ctx.lineTo(26.8, 45);
      ctx.closePath();
      ctx.fill();
    } else {
      // Mid passenger coach dual HVAC pods + roof spine
      ctx.fillStyle = roofRibColor;
      ctx.beginPath();
      ctx.roundRect(28.5, 11, 7, 16, 2);
      ctx.roundRect(28.5, 37, 7, 16, 2);
      ctx.fill();

      ctx.fillStyle = strokeHex;
      ctx.fillRect(26, 31, 12, 2);
    }
  });
}

function draw2dTrainSprite(colorHex?: string): HTMLCanvasElement {
  return draw2dTrainCarSprite('front', colorHex);
}

let cachedIconUrls: Record<IconVariant, string> | null = null;
const numberedCircleCache = new Map<string, string>();
const MAX_CIRCLE_BADGE_CACHE = 350;
let cachedAirportPinUrl: string | null = null;

/**
 * Generates a crisp upright solid circle badge containing only the line number/letter/identifier.
 */
export function getNumberedCircleBadgeUrl(type: 'bus' | 'tram' | 'metro', label: string): string {
  const cleanLabel = label.trim().slice(0, 5) || (type === 'metro' ? 'M' : type === 'tram' ? 'T' : 'B');
  const key = `${type}:${cleanLabel}`;
  const existing = numberedCircleCache.get(key);
  if (existing) {
    numberedCircleCache.delete(key);
    numberedCircleCache.set(key, existing);
    return existing;
  }

  const url = drawCleanCircleBadge(type, cleanLabel).toDataURL('image/png');
  numberedCircleCache.set(key, url);
  if (numberedCircleCache.size > MAX_CIRCLE_BADGE_CACHE) {
    const oldest = numberedCircleCache.keys().next().value;
    if (oldest) numberedCircleCache.delete(oldest);
  }
  return url;
}

/**
 * Crisp airport pin marker (amber/crimson non-blue palette) for interactive map airport pins.
 */
export function getAirportPinUrl(): string {
  if (cachedAirportPinUrl) return cachedAirportPinUrl;
  const canvas = createHiDpiCanvas((ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#9F1239';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(12, 12, 40, 40, 11);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#E11D48';
    ctx.beginPath();
    ctx.roundRect(16, 16, 32, 32, 8);
    ctx.fill();

    // Small crisp takeoff jet silhouette inside pin
    ctx.fillStyle = '#ffffff';
    const plane = new Path2D(
      'M32 21 C33 21 33.7 22.8 33.8 25.2 L33.9 28.8 L42.5 33.6 L42.5 35.8 L33.9 33 L33.6 38.8 L37.2 41.2 L37.2 43 L32 41.6 L26.8 43 L26.8 41.2 L30.4 38.8 L30.1 33 L21.5 35.8 L21.5 33.6 L30.1 28.8 L30.2 25.2 C30.3 22.8 31 21 32 21 Z',
    );
    ctx.fill(plane);
  });
  cachedAirportPinUrl = canvas.toDataURL('image/png');
  return cachedAirportPinUrl;
}

const headingConeCache = new Map<'bus' | 'tram' | 'metro', string>();

/**
 * Draws an Apple-Maps-style directional viewing cone ("apertura a ventaglio") pointing North (0°),
 * designed to sit behind upright circular badges and rotate smoothly with camera + vehicle heading.
 */
export function getHeadingConeUrl(type: 'bus' | 'tram' | 'metro'): string {
  const cached = headingConeCache.get(type);
  if (cached) return cached;

  const { hex } = CATEGORY_THEMES[type];
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);

  const canvas = createHiDpiCanvas((ctx) => {
    const cx = 32;
    const cy = 32;
    const outerRadius = 31;
    // Fan cone pointing straight UP (-Math.PI / 2), spreading +/- 34 degrees
    const startAngle = -Math.PI / 2 - (34 * Math.PI) / 180;
    const endAngle = -Math.PI / 2 + (34 * Math.PI) / 180;

    const grad = ctx.createRadialGradient(cx, cy, 12, cx, cy, outerRadius);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.78)`);
    grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.36)`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerRadius, startAngle, endAngle, false);
    ctx.closePath();
    ctx.fill();
  });

  const url = canvas.toDataURL('image/png');
  headingConeCache.set(type, url);
  return url;
}

export function getVehicleIconMap(): Record<IconVariant, string> {
  if (!cachedIconUrls) {
    const mediumUrl = drawJetIcon().toDataURL('image/png');
    cachedIconUrls = {
      aircraft: mediumUrl,
      aircraft_heavy: drawHeavyJetIcon().toDataURL('image/png'),
      aircraft_medium: mediumUrl,
      aircraft_regional: drawRegionalAircraftIcon().toDataURL('image/png'),
      aircraft_light: drawLightAircraftIcon().toDataURL('image/png'),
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
  if (record.type === 'aircraft') {
    const size = record.meta?.aircraftSize;
    if (size === 'helicopter' || record.meta?.isHelicopter) {
      return 'helicopter';
    }
    if (size === 'heavy') return 'aircraft_heavy';
    if (size === 'regional') return 'aircraft_regional';
    if (size === 'light') return 'aircraft_light';
    return 'aircraft_medium';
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

const staticSpriteImageDataCache = new Map<string, ImageData>();

function registerCanvasSprite(
  map: MapLibreMap,
  spriteId: string,
  buildCanvas: () => HTMLCanvasElement,
  pixelRatio = 3,
): void {
  try {
    if (map.hasImage(spriteId)) return;
    let imgData = staticSpriteImageDataCache.get(spriteId);
    if (!imgData) {
      const canvas = buildCanvas();
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      staticSpriteImageDataCache.set(spriteId, imgData);
    }
    map.addImage(spriteId, imgData, { pixelRatio });
  } catch {
    // Map style may still be initializing; sprite will register on style.load / next tick
  }
}

const CONE_TYPES: Array<'bus' | 'tram' | 'metro' | 'train'> = ['bus', 'tram', 'metro', 'train'];
const STOP_TYPES: VehicleType[] = ['aircraft', 'train', 'tram', 'metro', 'bus', 'ship'];

function buildHeadingConeCanvas(
  type: 'bus' | 'tram' | 'metro' | 'train',
  colorHex?: string,
): HTMLCanvasElement {
  const rawHex = colorHex || CATEGORY_THEMES[type].hex;
  // White liveries (e.g. Trenitalia) use Trenitalia red for directional cone visibility on light maps
  const hex = /^#(fff|ffffff|f8fafc)$/i.test(rawHex.trim()) ? '#E30613' : rawHex;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);

  return createHiDpiCanvas((ctx) => {
    const cx = 32;
    const cy = 32;
    const outerRadius = 31.5;
    const halfAngleRad = (34 * Math.PI) / 180;
    const startAngle = -Math.PI / 2 - halfAngleRad;
    const endAngle = -Math.PI / 2 + halfAngleRad;

    const grad = ctx.createRadialGradient(cx, cy, 10, cx, cy, outerRadius);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.80)`);
    grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.38)`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerRadius, startAngle, endAngle, false);
    ctx.closePath();
    ctx.fill();
  });
}

export function ensureHeadingConeSprite(
  map: MapLibreMap,
  type: 'bus' | 'tram' | 'metro' | 'train',
  colorHex?: string,
): string {
  if (!colorHex || /^#(fff|ffffff|f8fafc)$/i.test(colorHex.trim())) {
    if (!map.hasImage(`cone:${type}`)) {
      registerCanvasSprite(map, `cone:${type}`, () => buildHeadingConeCanvas(type), 3);
    }
    return `cone:${type}`;
  }
  const cleanHex = colorHex.replace('#', '').toLowerCase();
  const spriteId = `cone:${type}:${cleanHex}`;
  if (!map.hasImage(spriteId)) {
    registerCanvasSprite(map, spriteId, () => buildHeadingConeCanvas(type, colorHex), 3);
  }
  return spriteId;
}

function buildAirportPinCanvas(): HTMLCanvasElement {
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#9F1239';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(12, 12, 40, 40, 11);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#E11D48';
    ctx.beginPath();
    ctx.roundRect(16, 16, 32, 32, 8);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    const plane = new Path2D(
      'M32 21 C33 21 33.7 22.8 33.8 25.2 L33.9 28.8 L42.5 33.6 L42.5 35.8 L33.9 33 L33.6 38.8 L37.2 41.2 L37.2 43 L32 41.6 L26.8 43 L26.8 41.2 L30.4 38.8 L30.1 33 L21.5 35.8 L21.5 33.6 L30.1 28.8 L30.2 25.2 C30.3 22.8 31 21 32 21 Z',
    );
    ctx.fill(plane);
  });
}

function buildItalianMetroStopCanvas(): HTMLCanvasElement {
  return createHiDpiCanvas((ctx) => {
    // Crisp white outer border so the red Italian Metro sign pops on dark/satellite map tiles
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(12, 12, 40, 40, 5);
    ctx.fill();

    // Solid official Italian Metro red square
    ctx.fillStyle = '#E31E24';
    ctx.beginPath();
    ctx.roundRect(14, 14, 36, 36, 3.5);
    ctx.fill();

    // Map 0..100 coordinates into (14..50, 14..50) (scale 0.36, offset 14)
    const x = (u: number) => 14 + u * 0.36;
    const y = (v: number) => 14 + v * 0.36;

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x(13), y(81));
    ctx.lineTo(x(20.5), y(20));
    ctx.lineTo(x(38.5), y(20));
    ctx.lineTo(x(50), y(48));
    ctx.lineTo(x(61.5), y(20));
    ctx.lineTo(x(79.5), y(20));
    ctx.lineTo(x(87), y(81));
    ctx.lineTo(x(73), y(81));
    ctx.lineTo(x(66.5), y(36));
    ctx.lineTo(x(50), y(68));
    ctx.lineTo(x(33.5), y(36));
    ctx.lineTo(x(27), y(81));
    ctx.closePath();
    ctx.fill();
  });
}

function buildWebcamPinCanvas(): HTMLCanvasElement {
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0369A1';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(14, 14, 36, 36, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#0284C7';
    ctx.beginPath();
    ctx.roundRect(18, 18, 28, 28, 7);
    ctx.fill();

    // Video camera silhouette
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(22, 26, 14, 12, 2.2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(36, 30);
    ctx.lineTo(42, 26.5);
    ctx.lineTo(42, 37.5);
    ctx.lineTo(36, 34);
    ctx.closePath();
    ctx.fill();

    // Live red recording dot
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.arc(26.5, 30.5, 2.1, 0, Math.PI * 2);
    ctx.fill();
  });
}

function buildFuelPinCanvas(): HTMLCanvasElement {
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#CA8A04';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.roundRect(14, 14, 36, 36, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.roundRect(18, 18, 28, 28, 7);
    ctx.fill();

    // High-contrast dark charcoal gas pump silhouette inside yellow badge
    ctx.fillStyle = '#1C1917';
    ctx.beginPath();
    ctx.roundRect(24, 24, 11, 15.5, 1.8);
    ctx.fill();
    ctx.fillStyle = '#FACC15';
    ctx.beginPath();
    ctx.roundRect(26, 26, 7, 4.5, 0.8);
    ctx.fill();
    ctx.strokeStyle = '#1C1917';
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(35.5, 28);
    ctx.lineTo(39, 30.5);
    ctx.lineTo(39, 37.5);
    ctx.lineTo(36, 37.5);
    ctx.stroke();
  });
}

export type FuelBrandKey = 'eni' | 'agip' | 'q8' | 'ip' | 'esso' | 'tamoil' | 'shell' | 'repsol' | 'total';

const FUEL_BRAND_PNG_PATHS: Partial<Record<FuelBrandKey, string>> = {
  eni: '/fuel-brands/eni.png',
  agip: '/fuel-brands/agip.png',
  q8: '/fuel-brands/q8.png',
  ip: '/fuel-brands/ip.png',
  esso: '/fuel-brands/esso.png',
  tamoil: '/fuel-brands/tamoil.png',
};

const FUEL_BRAND_SPRITE_PIXEL_RATIO = 3;

const FUEL_BRAND_STYLES: Record<
  FuelBrandKey,
  { bg: string; border: string; text: string; textColor: string; accent?: string }
> = {
  eni: { bg: '#FFD100', border: '#111827', text: 'eni', textColor: '#111827', accent: '#E11D48' },
  agip: { bg: '#FFD100', border: '#111827', text: 'Agip', textColor: '#111827', accent: '#E11D48' },
  q8: { bg: '#003B71', border: '#F59E0B', text: 'Q8', textColor: '#FFFFFF', accent: '#EF4444' },
  ip: { bg: '#00529B', border: '#E30613', text: 'IP', textColor: '#FFFFFF', accent: '#E30613' },
  esso: { bg: '#FFFFFF', border: '#E30613', text: 'Esso', textColor: '#003B71', accent: '#E30613' },
  tamoil: { bg: '#FFFFFF', border: '#003399', text: 'TAM', textColor: '#E30613', accent: '#003399' },
  shell: { bg: '#FBCE07', border: '#DD1D21', text: 'Shell', textColor: '#DD1D21' },
  repsol: { bg: '#FFFFFF', border: '#FF6600', text: 'REP', textColor: '#003366', accent: '#FF6600' },
  total: { bg: '#FFFFFF', border: '#E11D48', text: 'TOT', textColor: '#0284C7', accent: '#E11D48' },
};

export function matchFuelBrandKey(brand?: string): FuelBrandKey | null {
  if (!brand) return null;
  const b = brand.toLowerCase();
  if (/\beni\b/.test(b)) return 'eni';
  if (/\bagip\b/.test(b)) return 'agip';
  if (/\b(q8|kuwait)\b/.test(b)) return 'q8';
  if (/\b(ip|api|italiana petroli)\b/.test(b)) return 'ip';
  if (/\besso\b/.test(b)) return 'esso';
  if (/\btamoil\b/.test(b)) return 'tamoil';
  if (/\bshell\b/.test(b)) return 'shell';
  if (/\brepsol\b/.test(b)) return 'repsol';
  if (/\btotal\b|totalenergies/.test(b)) return 'total';
  return null;
}

export function getFuelBrandLogoPath(key: FuelBrandKey): string | null {
  return FUEL_BRAND_PNG_PATHS[key] ?? null;
}

const fuelBrandImageDataCache = new Map<FuelBrandKey, ImageData>();
const fuelBrandImagePromises = new Map<FuelBrandKey, Promise<ImageData | null>>();
const fuelBrandFallbackOnlyByMap = new WeakMap<MapLibreMap, Set<string>>();
const activeEnsureSpritesMaps = new WeakSet<MapLibreMap>();
const activeFuelSwapMaps = new WeakSet<MapLibreMap>();

function getFallbackSet(map: MapLibreMap): Set<string> {
  let set = fuelBrandFallbackOnlyByMap.get(map);
  if (!set) {
    set = new Set();
    fuelBrandFallbackOnlyByMap.set(map, set);
  }
  return set;
}

function loadFuelBrandImageData(key: FuelBrandKey): Promise<ImageData | null> {
  const cached = fuelBrandImageDataCache.get(key);
  if (cached) return Promise.resolve(cached);

  const inFlight = fuelBrandImagePromises.get(key);
  if (inFlight) return inFlight;

  const url = FUEL_BRAND_PNG_PATHS[key];
  if (!url || typeof Image === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }

  const promise = new Promise<ImageData | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(null);
          return;
        }
        const badgeCanvas = createHiDpiCanvas((ctx) => {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(10, 10, 44, 44, 10);
          ctx.clip();

          // Fill clipped badge edge-to-edge without white inner padding
          const target = 44;
          const scale = Math.max(target / w, target / h);
          const dw = w * scale;
          const dh = h * scale;
          const dx = 32 - dw / 2;
          const dy = 32 - dh / 2;
          ctx.drawImage(img, dx, dy, dw, dh);
          ctx.restore();

          // Razor-thin white outer border
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.roundRect(10, 10, 44, 44, 10);
          ctx.stroke();
        });
        const ctx = badgeCanvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        const imageData = ctx.getImageData(0, 0, badgeCanvas.width, badgeCanvas.height);
        fuelBrandImageDataCache.set(key, imageData);
        resolve(imageData);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });

  fuelBrandImagePromises.set(key, promise);
  return promise;
}

function swapFuelBrandPngOnMap(
  map: MapLibreMap,
  spriteId: string,
  imageData: ImageData,
): void {
  const fallbackSet = getFallbackSet(map);
  const needsInstall = !map.hasImage(spriteId) || fallbackSet.has(spriteId);
  if (!needsInstall) return;

  // Clear fallback flag and guard map BEFORE removeImage/addImage because MapLibre
  // synchronously emits 'styledata' inside addImage/_afterImageUpdated().
  fallbackSet.delete(spriteId);
  if (activeFuelSwapMaps.has(map)) return;
  activeFuelSwapMaps.add(map);
  try {
    if (map.hasImage(spriteId)) {
      try {
        map.updateImage(spriteId, imageData);
      } catch {
        map.removeImage(spriteId);
        map.addImage(spriteId, imageData, { pixelRatio: FUEL_BRAND_SPRITE_PIXEL_RATIO });
      }
    } else {
      map.addImage(spriteId, imageData, { pixelRatio: FUEL_BRAND_SPRITE_PIXEL_RATIO });
    }
    map.triggerRepaint();
  } catch {
    // Ignore while style is mid-reload or map is destroyed
  } finally {
    activeFuelSwapMaps.delete(map);
  }
}

function registerFuelBrandSprite(map: MapLibreMap, key: FuelBrandKey): string {
  const spriteId = `fuel:brand:${key}`;
  const fallbackSet = getFallbackSet(map);
  const cachedPng = fuelBrandImageDataCache.get(key);

  if (cachedPng) {
    swapFuelBrandPngOnMap(map, spriteId, cachedPng);
    return spriteId;
  }

  if (!map.hasImage(spriteId)) {
    fallbackSet.add(spriteId);
    registerCanvasSprite(map, spriteId, () => buildFuelBrandCanvas(key), 3);
    if (!map.hasImage(spriteId)) {
      fallbackSet.delete(spriteId);
    }
  }

  if (FUEL_BRAND_PNG_PATHS[key]) {
    void loadFuelBrandImageData(key).then((imageData) => {
      if (!imageData) return;
      try {
        if (!map.getStyle()) return;
        swapFuelBrandPngOnMap(map, spriteId, imageData);
      } catch {
        // Ignore if map has been destroyed
      }
    });
  }

  return spriteId;
}

function buildFuelBrandCanvas(key: FuelBrandKey): HTMLCanvasElement {
  const st = FUEL_BRAND_STYLES[key];
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = st.bg;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(10, 10, 44, 44, 10);
    ctx.fill();
    ctx.stroke();

    if (st.accent) {
      ctx.fillStyle = st.accent;
      ctx.beginPath();
      ctx.roundRect(15, 44, 34, 3.5, 1.5);
      ctx.fill();
    }

    ctx.fillStyle = st.textColor;
    const fontSize = st.text.length >= 4 ? 11.5 : 15;
    ctx.font = `900 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(st.text, 32, st.accent ? 30.5 : 32.5);
  });
}

export function getFuelBrandBadgeStyle(
  brand?: string,
): { key: FuelBrandKey; bg: string; border: string; text: string; textColor: string; accent?: string } | null {
  const key = matchFuelBrandKey(brand);
  if (!key) return null;
  return { key, ...FUEL_BRAND_STYLES[key] };
}

export function resolveFuelBrandSpriteId(brand?: string): string {
  const key = matchFuelBrandKey(brand);
  return key ? `fuel:brand:${key}` : 'fuel:pin';
}

export function ensureFuelPinSprite(map: MapLibreMap): string {
  if (map.getStyle() && !map.hasImage('fuel:pin')) {
    registerCanvasSprite(map, 'fuel:pin', buildFuelPinCanvas, 3);
  }
  return 'fuel:pin';
}

export function ensureWebcamSprite(map: MapLibreMap): string {
  if (map.getStyle() && !map.hasImage('webcam:pin')) {
    registerCanvasSprite(map, 'webcam:pin', buildWebcamPinCanvas, 3);
  }
  return 'webcam:pin';
}

export function ensureFuelBrandSprite(map: MapLibreMap, brand?: string): string {
  const key = matchFuelBrandKey(brand);
  if (!key) return ensureFuelPinSprite(map);
  return map.getStyle() ? registerFuelBrandSprite(map, key) : `fuel:brand:${key}`;
}

function buildParkingPinCanvas(availability: 'ok' | 'low' | 'full'): HTMLCanvasElement {
  const palette =
    availability === 'full'
      ? { bg: '#DC2626', border: '#991B1B', accent: '#FECACA' }
      : availability === 'low'
        ? { bg: '#D97706', border: '#92400E', accent: '#FEF08A' }
        : { bg: '#1D4ED8', border: '#1E3A8A', accent: '#34D399' };

  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(12, 12, 40, 40, 11);
    ctx.fill();

    ctx.fillStyle = palette.bg;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.roundRect(14, 14, 36, 36, 9);
    ctx.fill();
    ctx.stroke();

    // Small bottom status bar indicating live free / low / full occupancy
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.roundRect(19, 43.5, 26, 3.2, 1.6);
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '900 22px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('P', 32, 31.5);
  });
}

const MICROMOBILITY_BRAND_PALETTE: Record<
  GbfsBrandKey,
  { bg: string; border: string; fg: string; badge: string }
> = {
  lime: { bg: '#00DD00', border: '#065F46', fg: '#052E16', badge: 'L' },
  dott: { bg: '#0EA5E9', border: '#0369A1', fg: '#FFFFFF', badge: 'D' },
  bird: { bg: '#0F172A', border: '#14B8A6', fg: '#FFFFFF', badge: 'B' },
  cooltra: { bg: '#0284C7', border: '#E0F2FE', fg: '#FFFFFF', badge: 'C' },
  bikemi: { bg: '#FACC15', border: '#DC2626', fg: '#991B1B', badge: 'BM' },
  nextbike: { bg: '#005BBB', border: '#DBEAFE', fg: '#FFFFFF', badge: 'N' },
  veronabike: { bg: '#16A34A', border: '#DCFCE7', fg: '#FFFFFF', badge: 'VB' },
  zeus: { bg: '#F59E0B', border: '#78350F', fg: '#111827', badge: 'Z' },
  amicar: { bg: '#2563EB', border: '#DBEAFE', fg: '#FFFFFF', badge: 'AC' },
};

function drawMicromobilityGlyph(
  ctx: CanvasRenderingContext2D,
  category: MicromobilityVehicleCategory,
  fg: string,
): void {
  ctx.strokeStyle = fg;
  ctx.fillStyle = fg;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (category === 'station') {
    // Docked station badge ("B" + tiny rack bar)
    ctx.font = '900 17px "Inter", "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('B', 32, 29.5);
    ctx.fillRect(22, 41, 20, 2.5);
    return;
  }

  if (category === 'bike' || category === 'ebike') {
    // Clean minimal bicycle silhouette
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(24, 37, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(40, 37, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 37);
    ctx.lineTo(31, 28);
    ctx.lineTo(38, 28);
    ctx.lineTo(40, 37);
    ctx.moveTo(31, 28);
    ctx.lineTo(31.5, 37);
    ctx.stroke();
    return;
  }

  if (category === 'moped') {
    // Scooter / moped silhouette
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(24, 38, 4.2, 0, Math.PI * 2);
    ctx.arc(40, 38, 4.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(24, 36);
    ctx.lineTo(29, 29);
    ctx.lineTo(36, 29);
    ctx.lineTo(39, 36);
    ctx.moveTo(36, 29);
    ctx.lineTo(38, 23.5);
    ctx.stroke();
    return;
  }

  if (category === 'car') {
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(21, 31, 22, 8, 2.5);
    ctx.moveTo(24.5, 31);
    ctx.lineTo(27.5, 26);
    ctx.lineTo(36.5, 26);
    ctx.lineTo(39.5, 31);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(25.5, 40.5, 2.3, 0, Math.PI * 2);
    ctx.arc(38.5, 40.5, 2.3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  // Kick scooter (monopattino)
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(23.5, 39.5, 3.2, 0, Math.PI * 2);
  ctx.arc(40.5, 39.5, 3.2, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(25, 38);
  ctx.lineTo(38.5, 38);
  ctx.lineTo(35.5, 22.5);
  ctx.lineTo(31.5, 22.5);
  ctx.stroke();
}

function buildMicromobilityPinCanvas(
  brand: GbfsBrandKey,
  category: MicromobilityVehicleCategory,
): HTMLCanvasElement {
  const palette = MICROMOBILITY_BRAND_PALETTE[brand] ?? MICROMOBILITY_BRAND_PALETTE.lime;
  return createHiDpiCanvas((ctx) => {
    const isStation = category === 'station';
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.beginPath();
    if (isStation) {
      ctx.roundRect(12, 13, 40, 40, 12);
    } else {
      ctx.arc(32, 33, 18.5, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.fillStyle = palette.bg;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    if (isStation) {
      ctx.roundRect(14, 14, 36, 36, 10);
    } else {
      ctx.arc(32, 32, 17, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();

    drawMicromobilityGlyph(ctx, category, palette.fg);
  });
}

export function resolveMicromobilitySpriteId(
  brandKey: GbfsBrandKey,
  category: MicromobilityVehicleCategory,
): string {
  const normCategory: MicromobilityVehicleCategory =
    category === 'ebike' ? 'bike' : category;
  return `micro:${brandKey}:${normCategory}`;
}

export function ensureMicromobilitySprite(
  map: MapLibreMap,
  brandKey: GbfsBrandKey,
  category: MicromobilityVehicleCategory,
): string {
  const spriteId = resolveMicromobilitySpriteId(brandKey, category);
  if (map.getStyle() && !map.hasImage(spriteId)) {
    const normCategory: MicromobilityVehicleCategory =
      category === 'ebike' ? 'bike' : category;
    registerCanvasSprite(map, spriteId, () => buildMicromobilityPinCanvas(brandKey, normCategory), 3);
  }
  return spriteId;
}

export function getMicromobilityBrandAccent(brandKey: GbfsBrandKey): {
  bg: string;
  border: string;
  fg: string;
} {
  const p = MICROMOBILITY_BRAND_PALETTE[brandKey] ?? MICROMOBILITY_BRAND_PALETTE.lime;
  return { bg: p.bg, border: p.border, fg: p.fg };
}

export type EverydaySpriteKey =
  | 'poi:ev_ok'
  | 'poi:ev_warn'
  | 'poi:ev_neutral'
  | 'poi:air_ok'
  | 'poi:air_warn'
  | 'poi:air_critical'
  | 'poi:traffic_ok'
  | 'poi:traffic_warn'
  | 'poi:traffic_critical'
  | 'poi:locker'
  | 'poi:alert_warn'
  | 'poi:alert_critical'
  | 'poi:pharmacy'
  | 'poi:aed'
  | 'poi:water';

const EVERYDAY_SPRITE_STYLES: Record<EverydaySpriteKey, { bg: string; glyph: string }> = {
  'poi:ev_ok': { bg: '#059669', glyph: '⚡' },
  'poi:ev_warn': { bg: '#D97706', glyph: '⚡' },
  'poi:ev_neutral': { bg: '#0D9488', glyph: '⚡' },
  'poi:air_ok': { bg: '#0284C7', glyph: 'A' },
  'poi:air_warn': { bg: '#D97706', glyph: 'A' },
  'poi:air_critical': { bg: '#DC2626', glyph: 'A' },
  'poi:traffic_ok': { bg: '#16A34A', glyph: 'T' },
  'poi:traffic_warn': { bg: '#D97706', glyph: 'T' },
  'poi:traffic_critical': { bg: '#DC2626', glyph: 'T' },
  'poi:locker': { bg: '#CA8A04', glyph: 'P' },
  'poi:alert_warn': { bg: '#EA580C', glyph: '!' },
  'poi:alert_critical': { bg: '#B91C1C', glyph: '!' },
  'poi:pharmacy': { bg: '#15803D', glyph: '+' },
  'poi:aed': { bg: '#E11D48', glyph: '♥' },
  'poi:water': { bg: '#0EA5E9', glyph: '💧' },
};

function buildEverydayPoiPinCanvas(key: EverydaySpriteKey): HTMLCanvasElement {
  const cfg = EVERYDAY_SPRITE_STYLES[key];
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
    ctx.beginPath();
    ctx.arc(32, 33.5, 17, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(32, 32, 16.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = cfg.bg;
    ctx.beginPath();
    ctx.arc(32, 32, 13.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (key.startsWith('poi:ev')) {
      ctx.beginPath();
      ctx.moveTo(33.5, 22);
      ctx.lineTo(26.5, 33);
      ctx.lineTo(31.5, 33);
      ctx.lineTo(29.8, 42);
      ctx.lineTo(37.5, 30.5);
      ctx.lineTo(32.5, 30.5);
      ctx.closePath();
      ctx.fill();
    } else if (key === 'poi:pharmacy') {
      ctx.fillRect(29.8, 24.5, 4.4, 15);
      ctx.fillRect(24.5, 29.8, 15, 4.4);
    } else if (key === 'poi:water') {
      ctx.beginPath();
      ctx.moveTo(32, 22.5);
      ctx.bezierCurveTo(38, 29.5, 39, 34, 37.5, 37.5);
      ctx.arc(32, 35.5, 5.8, 0.25, Math.PI - 0.25, false);
      ctx.bezierCurveTo(25, 34, 26, 29.5, 32, 22.5);
      ctx.fill();
    } else if (key === 'poi:aed') {
      ctx.beginPath();
      ctx.moveTo(32, 40.5);
      ctx.bezierCurveTo(22.5, 34, 23, 25.5, 28, 24.8);
      ctx.bezierCurveTo(30.4, 24.5, 32, 26.8, 32, 27.6);
      ctx.bezierCurveTo(32, 26.8, 33.6, 24.5, 36, 24.8);
      ctx.bezierCurveTo(41, 25.5, 41.5, 34, 32, 40.5);
      ctx.fill();
    } else {
      ctx.font = '900 14.5px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.fillText(cfg.glyph, 32, 32.8);
    }
  });
}

export function resolveEverydaySpriteId(
  category: EverydayPoiCategory,
  status?: 'ok' | 'warn' | 'critical' | 'neutral',
): EverydaySpriteKey {
  if (category === 'ev') {
    if (status === 'ok') return 'poi:ev_ok';
    if (status === 'warn' || status === 'critical') return 'poi:ev_warn';
    return 'poi:ev_neutral';
  }
  if (category === 'air') {
    if (status === 'critical') return 'poi:air_critical';
    if (status === 'warn') return 'poi:air_warn';
    return 'poi:air_ok';
  }
  if (category === 'traffic') {
    if (status === 'critical') return 'poi:traffic_critical';
    if (status === 'warn') return 'poi:traffic_warn';
    return 'poi:traffic_ok';
  }
  if (category === 'alert') {
    return status === 'critical' ? 'poi:alert_critical' : 'poi:alert_warn';
  }
  if (category === 'locker') return 'poi:locker';
  if (category === 'pharmacy') return 'poi:pharmacy';
  if (category === 'aed') return 'poi:aed';
  return 'poi:water';
}

export function ensureEverydayPoiSprite(
  map: MapLibreMap,
  category: EverydayPoiCategory,
  status?: 'ok' | 'warn' | 'critical' | 'neutral',
): EverydaySpriteKey {
  const spriteId = resolveEverydaySpriteId(category, status);
  if (map.getStyle() && !map.hasImage(spriteId)) {
    registerCanvasSprite(map, spriteId, () => buildEverydayPoiPinCanvas(spriteId), 3);
  }
  return spriteId;
}

function buildStopPinCanvas(t: VehicleType): HTMLCanvasElement {
  if (t === 'bus') {
    const busHex = CATEGORY_THEMES.bus.hex;
    return createHiDpiCanvas((ctx) => {
      // Circular badge (soft steel-indigo, r=29, white stroke 3)
      ctx.fillStyle = busHex;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(32, 32, 29, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Side mirrors
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(14.5, 24, 2.5, 6.5, 1.25);
      ctx.roundRect(47, 24, 2.5, 6.5, 1.25);
      ctx.fill();

      // Bus body
      ctx.beginPath();
      ctx.roundRect(18, 16, 28, 28, 5);
      ctx.fill();

      // Destination display, windshield, headlights & grille
      ctx.fillStyle = busHex;
      ctx.beginPath();
      ctx.roundRect(25, 19, 14, 2.4, 1.2);
      ctx.roundRect(21, 23.5, 22, 11, 2);
      ctx.roundRect(28, 38.2, 8, 1.6, 0.8);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(23.5, 39, 2.2, 0, Math.PI * 2);
      ctx.arc(40.5, 39, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Wheels
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(20, 43.5, 5, 5, 1.5);
      ctx.roundRect(39, 43.5, 5, 5, 1.5);
      ctx.fill();
    });
  }

  if (t === 'tram') {
    const tramHex = CATEGORY_THEMES.tram.hex;
    return createHiDpiCanvas((ctx) => {
      // Circular badge (soft terracotta, r=29, white stroke 3)
      ctx.fillStyle = tramHex;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(32, 32, 29, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Pantograph
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(24, 11);
      ctx.lineTo(40, 11);
      ctx.moveTo(27, 11);
      ctx.lineTo(32, 17.5);
      ctx.lineTo(37, 11);
      ctx.stroke();

      // Tram body
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(20, 18, 24, 25, 5);
      ctx.fill();

      // Windshield & single center headlight
      ctx.fillStyle = tramHex;
      ctx.beginPath();
      ctx.roundRect(23, 22, 18, 11.5, 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(32, 38, 2.5, 0, Math.PI * 2);
      ctx.fill();

      // Rails
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(24.5, 44.5);
      ctx.lineTo(20, 50.5);
      ctx.moveTo(39.5, 44.5);
      ctx.lineTo(44, 50.5);
      ctx.moveTo(22.5, 48);
      ctx.lineTo(41.5, 48);
      ctx.stroke();
    });
  }

  const { hex } = CATEGORY_THEMES[t];
  return createHiDpiCanvas((ctx) => {
    ctx.fillStyle = hex;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(32, 32, 29, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    if (t === 'metro') {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(23.5, 42);
      ctx.lineTo(23.5, 22);
      ctx.lineTo(32, 32.5);
      ctx.lineTo(40.5, 22);
      ctx.lineTo(40.5, 42);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.roundRect(22, 19, 20, 23, 4);
      ctx.fill();
      ctx.fillStyle = hex;
      ctx.beginPath();
      ctx.roundRect(24.5, 22, 15, 7.5, 1.5);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(27, 36, 1.8, 0, Math.PI * 2);
      ctx.arc(37, 36, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function drawMiniStopGlyph(
  ctx: CanvasRenderingContext2D,
  t: VehicleType,
  bgHex: string,
  cx: number,
  cy: number,
): void {
  ctx.fillStyle = '#ffffff';
  if (t === 'metro') {
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(cx - 4.5, cy + 5);
    ctx.lineTo(cx - 4.5, cy - 5);
    ctx.lineTo(cx, cy + 0.5);
    ctx.lineTo(cx + 4.5, cy - 5);
    ctx.lineTo(cx + 4.5, cy + 5);
    ctx.stroke();
    return;
  }
  if (t === 'tram') {
    // Mini pantograph + tram front
    ctx.fillRect(cx - 2.6, cy - 7.4, 5.2, 1.3);
    ctx.fillRect(cx - 0.6, cy - 6.3, 1.2, 1.6);
    ctx.beginPath();
    ctx.roundRect(cx - 4.6, cy - 4.7, 9.2, 10.2, 1.8);
    ctx.fill();
    ctx.fillStyle = bgHex;
    ctx.beginPath();
    ctx.roundRect(cx - 3.2, cy - 3.3, 6.4, 3.6, 0.8);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx - 2.1, cy + 3.0, 0.9, 0, Math.PI * 2);
    ctx.arc(cx + 2.1, cy + 3.0, 0.9, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // Bus / Train / Ship compact front glyph
  ctx.beginPath();
  ctx.roundRect(cx - 5, cy - 5.2, 10, 10.6, 1.9);
  ctx.fill();
  ctx.fillStyle = bgHex;
  ctx.beginPath();
  ctx.roundRect(cx - 3.5, cy - 3.7, 7, 3.6, 0.8);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx - 2.3, cy + 2.8, 0.95, 0, Math.PI * 2);
  ctx.arc(cx + 2.3, cy + 2.8, 0.95, 0, Math.PI * 2);
  ctx.fill();
}

function buildMultiModeStopCanvas(t1: VehicleType, t2: VehicleType): HTMLCanvasElement {
  const isTramBus =
    (t1 === 'tram' && t2 === 'bus') || (t1 === 'bus' && t2 === 'tram');
  if (isTramBus) {
    const busHex = CATEGORY_THEMES.bus.hex;
    const tramHex = CATEGORY_THEMES.tram.hex;
    return createHiDpiCanvas((ctx) => {
      // Split circle (left Bus, right Tram), white stroke 3
      ctx.save();
      ctx.beginPath();
      ctx.arc(32, 32, 29, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = busHex;
      ctx.fillRect(0, 0, 32, 64);
      ctx.fillStyle = tramHex;
      ctx.fillRect(32, 0, 32, 64);
      ctx.restore();

      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(32, 32, 29, 0, Math.PI * 2);
      ctx.stroke();

      // Pantograph
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(25, 11);
      ctx.lineTo(39, 11);
      ctx.moveTo(28, 11);
      ctx.lineTo(32, 17.5);
      ctx.lineTo(36, 11);
      ctx.stroke();

      // Left mirror + shared body
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(15.5, 24.5, 2.5, 6, 1.25);
      ctx.roundRect(19, 18, 26, 25, 5);
      ctx.fill();

      // Clipped split windshield
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(22, 22.5, 20, 11, 2);
      ctx.clip();
      ctx.fillStyle = busHex;
      ctx.fillRect(22, 22.5, 10, 11);
      ctx.fillStyle = tramHex;
      ctx.fillRect(32, 22.5, 10, 11);
      ctx.restore();

      // Headlights
      ctx.fillStyle = busHex;
      ctx.beginPath();
      ctx.arc(25, 38, 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = tramHex;
      ctx.beginPath();
      ctx.arc(39, 38, 2.1, 0, Math.PI * 2);
      ctx.fill();

      // Left bus wheel
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(21, 42.5, 5, 5, 1.5);
      ctx.fill();

      // Right tram rails
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(36, 44.5);
      ctx.lineTo(38, 49.5);
      ctx.moveTo(41, 44.5);
      ctx.lineTo(44.5, 49.5);
      ctx.moveTo(35.5, 47.5);
      ctx.lineTo(43.5, 47.5);
      ctx.stroke();
    });
  }

  const c1 = CATEGORY_THEMES[t1];
  const c2 = CATEGORY_THEMES[t2];
  return createHiDpiCanvas((ctx) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(32, 32, 29, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = c1.hex;
    ctx.fillRect(0, 0, 32, 64);
    ctx.fillStyle = c2.hex;
    ctx.fillRect(32, 0, 32, 64);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(31.2, 3, 1.6, 58);
    ctx.restore();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(32, 32, 29, 0, Math.PI * 2);
    ctx.stroke();

    drawMiniStopGlyph(ctx, t1, c1.hex, 21, 32);
    drawMiniStopGlyph(ctx, t2, c2.hex, 43, 32);
  });
}

export function ensureMultiModeStopSprite(
  map: MapLibreMap,
  types: VehicleType[],
): string {
  const unique = Array.from(new Set(types));
  if (unique.length < 2) {
    return `stop:${unique[0] ?? 'bus'}`;
  }
  const [t1, t2] = unique;
  const spriteId = `stop:multi:${t1}+${t2}`;
  if (!map.hasImage(spriteId)) {
    registerCanvasSprite(map, spriteId, () => buildMultiModeStopCanvas(t1, t2), 4);
  }
  return spriteId;
}

/**
 * Registers all crisp 3x HiDPI static vehicle, cone, stop, and airport sprites on a MapLibre map.
 * Safe to invoke repeatedly across style reloads.
 */
export function ensureStaticMapSprites(map: MapLibreMap): void {
  if (activeEnsureSpritesMaps.has(map)) return;
  activeEnsureSpritesMaps.add(map);
  try {
    registerCanvasSprite(map, 'veh:aircraft', drawJetIcon, 3);
    registerCanvasSprite(map, 'veh:aircraft_medium', drawJetIcon, 3);
    registerCanvasSprite(map, 'veh:aircraft_heavy', drawHeavyJetIcon, 3);
    registerCanvasSprite(map, 'veh:aircraft_regional', drawRegionalAircraftIcon, 3);
    registerCanvasSprite(map, 'veh:aircraft_light', drawLightAircraftIcon, 3);
    registerCanvasSprite(map, 'veh:helicopter', drawHelicopterIcon, 3);
    registerCanvasSprite(map, 'veh:train', drawTrainIcon, 3);
    registerCanvasSprite(map, 'veh:tram', drawTramIcon, 3);
    registerCanvasSprite(map, 'veh:metro', drawMetroIcon, 3);
    registerCanvasSprite(map, 'veh:bus', drawBusIcon, 3);
    registerCanvasSprite(map, 'veh:ship', drawShipIcon, 3);

    for (const t of CONE_TYPES) {
      registerCanvasSprite(map, `cone:${t}`, () => buildHeadingConeCanvas(t), 3);
    }
    for (const t of STOP_TYPES) {
      registerCanvasSprite(map, `stop:${t}`, () => buildStopPinCanvas(t), 4);
    }
    registerCanvasSprite(map, 'stop:metro_it', buildItalianMetroStopCanvas, 4);
    registerCanvasSprite(map, 'airport:pin', buildAirportPinCanvas, 3);
    registerCanvasSprite(map, 'parking:ok', () => buildParkingPinCanvas('ok'), 3);
    registerCanvasSprite(map, 'parking:low', () => buildParkingPinCanvas('low'), 3);
    registerCanvasSprite(map, 'parking:full', () => buildParkingPinCanvas('full'), 3);
  } finally {
    activeEnsureSpritesMaps.delete(map);
  }
}

/**
 * Lazily registers a razor-sharp 3x HiDPI circular line badge (e.g. "4", "15", "M1") in MapLibre's sprite atlas.
 */
const MAX_DYNAMIC_BADGES_PER_MAP = 900;
const dynamicBadgeLruByMap = new WeakMap<MapLibreMap, Set<string>>();

export function ensureNumberedCircleSprite(
  map: MapLibreMap,
  type: 'bus' | 'tram' | 'metro',
  label: string,
  customHex?: string,
  customFgHex?: string,
): string {
  const cleanLabel = label.trim().slice(0, 5) || (type === 'metro' ? 'M' : type === 'tram' ? 'T' : 'B');
  const hexTag = customHex ? `:${customHex.replace('#', '').toLowerCase()}` : '';
  const spriteId = `badge:${type}:${cleanLabel}${hexTag}`;

  let lru = dynamicBadgeLruByMap.get(map);
  if (!lru) {
    lru = new Set<string>();
    dynamicBadgeLruByMap.set(map, lru);
  }

  if (lru.has(spriteId)) {
    lru.delete(spriteId);
  }
  lru.add(spriteId);

  if (map.hasImage(spriteId)) {
    return spriteId;
  }

  if (lru.size > MAX_DYNAMIC_BADGES_PER_MAP) {
    const oldest = lru.values().next().value as string | undefined;
    if (oldest && oldest !== spriteId) {
      lru.delete(oldest);
      try {
        if (map.hasImage(oldest)) map.removeImage(oldest);
      } catch {
        // Style might be reloading
      }
    }
  }

  registerCanvasSprite(
    map,
    spriteId,
    () => drawCleanCircleBadge(type, cleanLabel, customHex, customFgHex),
    4,
  );
  return spriteId;
}

export function ensureCustom2dSprite(
  map: MapLibreMap,
  type: 'bus' | 'train',
  colorHex?: string,
): string {
  if (!colorHex) return `veh2d:${type}`;
  const cleanHex = colorHex.replace('#', '').toLowerCase();
  const spriteId = `veh2d:${type}:${cleanHex}`;
  if (!map.hasImage(spriteId)) {
    registerCanvasSprite(
      map,
      spriteId,
      () => (type === 'bus' ? draw2dBusSprite(colorHex) : draw2dTrainSprite(colorHex)),
      3,
    );
  }
  return spriteId;
}

export function ensureCustom2dTrainCarSprite(
  map: MapLibreMap,
  part: 'front' | 'mid' | 'rear',
  colorHex?: string,
): string {
  if (!colorHex) return `veh2d:train_${part}`;
  const cleanHex = colorHex.replace('#', '').toLowerCase();
  const spriteId = `veh2d:train_${part}:${cleanHex}`;
  if (!map.hasImage(spriteId)) {
    registerCanvasSprite(map, spriteId, () => draw2dTrainCarSprite(part, colorHex), 3);
  }
  return spriteId;
}

let cachedMetroImg: HTMLImageElement | null = null;
let loadingMetroImg = false;
const metroImgListeners = new Set<MapLibreMap>();

/**
 * Registers the pasted Italian Metro "M" icon sprite (`veh:metro_it`) on MapLibre.
 */
export function ensureMetroIconSprite(map: MapLibreMap): string {
  const spriteId = 'veh:metro_it';
  const drawMetroCanvas = (img?: HTMLImageElement) =>
    createHiDpiCanvas((ctx) => {
      const cx = 32;
      const cy = 32;
      const r = 15.5;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(cx, cy, r + 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#E31E24';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r - 1.5, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(img, cx - 14, cy - 14, 28, 28);
        ctx.restore();
      } else {
        ctx.fillStyle = '#E31E24';
        ctx.beginPath();
        ctx.arc(cx, cy, r - 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 14px "Inter", "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('M', cx, cy + 0.6);
      }
    });

  if (!map.hasImage(spriteId)) {
    registerCanvasSprite(map, spriteId, () => drawMetroCanvas(cachedMetroImg ?? undefined), 3);
  }
  if (cachedMetroImg) return spriteId;

  metroImgListeners.add(map);
  if (!loadingMetroImg && typeof Image !== 'undefined') {
    loadingMetroImg = true;
    const img = new Image();
    img.onload = () => {
      cachedMetroImg = img;
      loadingMetroImg = false;
      const canvas = drawMetroCanvas(img);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      staticSpriteImageDataCache.set(spriteId, imgData);
      for (const m of metroImgListeners) {
        try {
          if (m.hasImage(spriteId)) m.updateImage(spriteId, imgData);
          else m.addImage(spriteId, imgData, { pixelRatio: 3 });
          m.triggerRepaint();
        } catch {
          // Ignore map unmount
        }
      }
      metroImgListeners.clear();
    };
    img.onerror = () => {
      loadingMetroImg = false;
      metroImgListeners.clear();
    };
    img.src = '/icons/operators/metro_it.png';
  }
  return spriteId;
}

const loadedOperatorImages = new Map<OperatorLogoKey, HTMLImageElement>();
const loadingOperatorImages = new Set<OperatorLogoKey>();
const listenersByOperatorKey = new Map<OperatorLogoKey, Set<MapLibreMap>>();

/**
 * Detaches a disposed MapLibre instance from pending sprite load listeners so
 * unmounted maps and their WebGL contexts can be garbage-collected immediately.
 */
export function cleanupMapSpriteListeners(map: MapLibreMap): void {
  metroImgListeners.delete(map);
  for (const [key, set] of listenersByOperatorKey) {
    set.delete(map);
    if (set.size === 0) listenersByOperatorKey.delete(key);
  }
}

function drawOperatorMedallionCanvas(
  key: OperatorLogoKey,
  loadedImage?: HTMLImageElement,
): HTMLCanvasElement {
  const info = OPERATOR_LOGOS[key];
  return createHiDpiCanvas((ctx) => {
    const cx = 32;
    const cy = 32;
    const outerRadius = 16.5;

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius + 1.8, 0, Math.PI * 2);
    ctx.fill();

    if (loadedImage && loadedImage.naturalWidth > 0 && loadedImage.naturalHeight > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
      ctx.clip();
      const targetDia = outerRadius * 2;
      const aspect = loadedImage.naturalWidth / loadedImage.naturalHeight;
      const ratio =
        aspect >= 0.85 && aspect <= 1.18
          ? Math.max(targetDia / loadedImage.naturalWidth, targetDia / loadedImage.naturalHeight)
          : Math.min(
              (targetDia * 0.86) / loadedImage.naturalWidth,
              (targetDia * 0.86) / loadedImage.naturalHeight,
            );
      const drawW = loadedImage.naturalWidth * ratio;
      const drawH = loadedImage.naturalHeight * ratio;
      ctx.drawImage(loadedImage, cx - drawW / 2, cy - drawH / 2, drawW, drawH);
      ctx.restore();
    } else {
      ctx.fillStyle = info.ringColor;
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 9.5px "Inter", "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(info.shortCode, cx, cy + 0.5);
    }
  });
}

/**
 * Registers an upright official operator medallion sprite (`op:<key>`) in MapLibre,
 * showing a crisp fallback code immediately and hot-swapping in the PNG logo once decoded.
 */
export function ensureOperatorSprite(map: MapLibreMap, key: OperatorLogoKey): string {
  const spriteId = `op:${key}`;
  const cachedImg = loadedOperatorImages.get(key);

  if (!map.hasImage(spriteId)) {
    if (cachedImg) {
      const canvas = drawOperatorMedallionCanvas(key, cachedImg);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        staticSpriteImageDataCache.set(spriteId, imgData);
        try {
          map.addImage(spriteId, imgData, { pixelRatio: 3 });
        } catch {
          // style may still be initializing
        }
      }
    } else {
      registerCanvasSprite(map, spriteId, () => drawOperatorMedallionCanvas(key), 3);
    }
  }

  if (cachedImg) return spriteId;

  let mapSet = listenersByOperatorKey.get(key);
  if (!mapSet) {
    mapSet = new Set<MapLibreMap>();
    listenersByOperatorKey.set(key, mapSet);
  }
  mapSet.add(map);

  if (!loadingOperatorImages.has(key) && typeof Image !== 'undefined') {
    loadingOperatorImages.add(key);
    const info = OPERATOR_LOGOS[key];
    const img = new Image();
    if (/^https?:\/\//i.test(info.iconUrl)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      loadedOperatorImages.set(key, img);
      loadingOperatorImages.delete(key);
      const canvas = drawOperatorMedallionCanvas(key, img);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      staticSpriteImageDataCache.set(spriteId, imgData);
      const targets = listenersByOperatorKey.get(key);
      if (!targets) return;
      for (const m of targets) {
        try {
          if (m.hasImage(spriteId)) {
            m.updateImage(spriteId, imgData);
          } else {
            m.addImage(spriteId, imgData, { pixelRatio: 3 });
          }
          m.triggerRepaint();
        } catch {
          // Ignore unmounted/reloading map instances
        }
      }
      listenersByOperatorKey.delete(key);
    };
    img.onerror = () => {
      loadingOperatorImages.delete(key);
      listenersByOperatorKey.delete(key);
    };
    img.src = info.iconUrl;
  }

  return spriteId;
}

export function ItalianMetroBadge({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} fill="none" shapeRendering="geometricPrecision">
      <rect x="2" y="2" width="96" height="96" rx="10" fill="#E31E24" />
      <path
        d="M13 81 L20.5 20 H38.5 L50 48 L61.5 20 H79.5 L87 81 H73 L66.5 36 L50 68 L33.5 36 L27 81 Z"
        fill="#ffffff"
      />
    </svg>
  );
}

/**
 * Crisp inline SVG glyph matching each vehicle category for HUD buttons, tooltips, and cards.
 */
export function VehicleGlyph({
  type,
  isHelicopter,
  inverted = false,
  monochrome = false,
  className = 'w-4 h-4',
}: {
  type: VehicleType;
  isHelicopter?: boolean;
  inverted?: boolean;
  monochrome?: boolean;
  className?: string;
}) {
  const color = monochrome ? '#1D1D1F' : inverted ? '#ffffff' : CATEGORY_THEMES[type].hex;
  const inner = monochrome ? '#ffffff' : inverted ? CATEGORY_THEMES[type].hex : '#ffffff';

  if (type === 'aircraft' && isHelicopter) {
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
        <path
          d="M12 4c2 0 3 2.2 3 5.2 0 2.5-1.2 4.3-2 5.2V20l2 1v1l-3-.6-3 .6v-1l2-1v-5.6c-.8-.9-2-2.7-2-5.2C9 6.2 10 4 12 4Z"
          fill={color}
        />
        <circle cx="12" cy="7.5" r="1.5" fill={inner} fillOpacity="0.92" />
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
          <rect x="8" y="5.5" width="8" height="4.8" rx="1.2" fill={inner} />
          <circle cx="9.2" cy="13.8" r="1.15" fill={inner} />
          <circle cx="14.8" cy="13.8" r="1.15" fill={inner} />
          <path d="M8.5 17.8L6.5 21.2M15.5 17.8L17.5 21.2" stroke={color} strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );
    case 'tram':
      // 2 coupled tram carriages with roof pantograph
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path d="M5.2 5.2L7.2 7.4M9.2 5.2L7.2 7.4M4.8 5.2h4.8" stroke={color} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M2 16.5v-5.8c0-1.7 1.1-3 2.7-3h6.4v8.8H2Z" fill={color} />
          <rect x="11.1" y="9" width="1.8" height="6.8" fill={color} opacity="0.7" />
          <path d="M12.9 7.7h6.4c1.6 0 2.7 1.3 2.7 3v5.8h-9.1V7.7Z" fill={color} />
          <rect x="3.5" y="9.5" width="2.4" height="2.7" rx="0.6" fill={inner} />
          <rect x="6.9" y="9.5" width="2.9" height="2.7" rx="0.6" fill={inner} />
          <rect x="14.1" y="9.5" width="2.9" height="2.7" rx="0.6" fill={inner} />
          <rect x="18" y="9.5" width="2.5" height="2.7" rx="0.6" fill={inner} />
          <circle cx="5.2" cy="18.1" r="1.3" fill={color} />
          <circle cx="8.8" cy="18.1" r="1.3" fill={color} />
          <circle cx="15.2" cy="18.1" r="1.3" fill={color} />
          <circle cx="18.8" cy="18.1" r="1.3" fill={color} />
        </svg>
      );
    case 'metro':
      // Classic Italian "M" square Metro emblem
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.2" fill={color} />
          <path
            d="M7.2 16.8V7.2L12 13.1L16.8 7.2V16.8"
            stroke={inner}
            strokeWidth="2.5"
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
        </svg>
      );
    case 'bus':
      // 1 single bus carriage
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path d="M2.5 9c0-1.6 1.2-2.8 2.8-2.8h13.1c1.9 0 3.1 1.4 3.1 3.3v6.8h-19V9Z" fill={color} />
          <rect x="4.3" y="8.2" width="3.4" height="3.3" rx="0.7" fill={inner} />
          <rect x="8.7" y="8.2" width="3.4" height="3.3" rx="0.7" fill={inner} />
          <rect x="13.1" y="8.2" width="3.1" height="3.3" rx="0.7" fill={inner} />
          <path d="M17.2 8.2h2.2c.6 0 1 .5 1 1.2v2.1h-3.2V8.2Z" fill={inner} />
          <circle cx="7.2" cy="17.5" r="2" fill={color} />
          <circle cx="7.2" cy="17.5" r="0.8" fill={inner} />
          <circle cx="17" cy="17.5" r="2" fill={color} />
          <circle cx="17" cy="17.5" r="0.8" fill={inner} />
        </svg>
      );
    case 'ship':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" shapeRendering="geometricPrecision">
          <path
            d="M12 2.5L17.2 9.5L16.2 19.6C16.1 21 15 22 13.6 22H10.4C9 22 7.9 21 7.8 19.6L6.8 9.5L12 2.5Z"
            fill={color}
          />
          <rect x="9.5" y="10.8" width="5" height="5.5" rx="1" fill={inner} />
        </svg>
      );
  }
}
