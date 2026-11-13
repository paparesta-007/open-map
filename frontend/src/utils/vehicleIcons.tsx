import React from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleRecord, VehicleType } from '../types';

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
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(2, 2); // 2x supersampling over 64x64 space (128x128 @ pixelRatio 3 = razor sharp HiDPI)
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
): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES[type];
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
    ctx.strokeStyle = strokeHex;
    ctx.stroke();

    const cleanText = text.trim().slice(0, 5) || (type === 'metro' ? 'M' : type === 'tram' ? 'T' : 'B');
    const fontSize =
      cleanText.length <= 2 ? 17.5 : cleanText.length === 3 ? 14 : cleanText.length === 4 ? 11.5 : 9.8;

    ctx.fillStyle = '#ffffff';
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
function draw2dBusSprite(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.bus;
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

function draw2dTrainSprite(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.train;
  return createHiDpiCanvas((ctx) => {
    // Tapered streamlined lead locomotive + coach body facing North (0 deg)
    const hull = new Path2D(
      'M32 5 C37 5 40 9.5 40 15.5 V56 C40 57.5 38.8 58.5 37.2 58.5 H26.8 C25.2 58.5 24 57.5 24 56 V15.5 C24 9.5 27 5 32 5 Z',
    );
    ctx.lineWidth = 4.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke(hull);

    ctx.fillStyle = hex;
    ctx.fill(hull);
    ctx.lineWidth = 1.35;
    ctx.strokeStyle = strokeHex;
    ctx.stroke(hull);

    // Cab windshield
    ctx.fillStyle = '#1E1B4B';
    ctx.beginPath();
    ctx.moveTo(26.2, 13.5);
    ctx.quadraticCurveTo(32, 8.5, 37.8, 13.5);
    ctx.lineTo(36.5, 17.8);
    ctx.lineTo(27.5, 17.8);
    ctx.closePath();
    ctx.fill();

    // Coach divider seam + center roof rib
    ctx.fillStyle = '#4C1D95';
    ctx.fillRect(24.5, 33.5, 15, 2.4);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.beginPath();
    ctx.roundRect(29, 21.5, 6, 9, 1.5);
    ctx.roundRect(29, 39, 6, 13, 1.5);
    ctx.fill();
  });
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

function registerCanvasSprite(
  map: MapLibreMap,
  spriteId: string,
  canvas: HTMLCanvasElement,
  pixelRatio = 3,
): void {
  try {
    if (map.hasImage(spriteId)) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    map.addImage(spriteId, imgData, { pixelRatio });
  } catch {
    // Map style may still be initializing; sprite will register on style.load / next tick
  }
}

const CONE_TYPES: Array<'bus' | 'tram' | 'metro'> = ['bus', 'tram', 'metro'];
const STOP_TYPES: VehicleType[] = ['aircraft', 'train', 'tram', 'metro', 'bus', 'ship'];

function buildHeadingConeCanvas(type: 'bus' | 'tram' | 'metro'): HTMLCanvasElement {
  const { hex } = CATEGORY_THEMES[type];
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);

  return createHiDpiCanvas((ctx) => {
    const cx = 32;
    const cy = 32;
    const outerRadius = 31;
    const startAngle = -Math.PI / 2 - (34 * Math.PI) / 180;
    const endAngle = -Math.PI / 2 + (34 * Math.PI) / 180;

    const grad = ctx.createRadialGradient(cx, cy, 12, cx, cy, outerRadius);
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

function buildStopPinCanvas(t: VehicleType): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES[t];
  return createHiDpiCanvas((ctx) => {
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
}

/**
 * Registers all crisp 3x HiDPI static vehicle, cone, stop, and airport sprites on a MapLibre map.
 * Safe to invoke repeatedly across style reloads.
 */
export function ensureStaticMapSprites(map: MapLibreMap): void {
  const jetCanvas = drawJetIcon();
  registerCanvasSprite(map, 'veh:aircraft', jetCanvas);
  registerCanvasSprite(map, 'veh:aircraft_medium', jetCanvas);
  registerCanvasSprite(map, 'veh:aircraft_heavy', drawHeavyJetIcon());
  registerCanvasSprite(map, 'veh:aircraft_regional', drawRegionalAircraftIcon());
  registerCanvasSprite(map, 'veh:aircraft_light', drawLightAircraftIcon());
  registerCanvasSprite(map, 'veh:helicopter', drawHelicopterIcon());
  registerCanvasSprite(map, 'veh:train', drawTrainIcon());
  registerCanvasSprite(map, 'veh:tram', drawTramIcon());
  registerCanvasSprite(map, 'veh:metro', drawMetroIcon());
  registerCanvasSprite(map, 'veh:bus', drawBusIcon());
  registerCanvasSprite(map, 'veh:ship', drawShipIcon());
  registerCanvasSprite(map, 'veh2d:train', draw2dTrainSprite());
  registerCanvasSprite(map, 'veh2d:tram', draw2dTramSprite());
  registerCanvasSprite(map, 'veh2d:tram_front', draw2dTramCarSprite(true));
  registerCanvasSprite(map, 'veh2d:tram_rear', draw2dTramCarSprite(false));
  registerCanvasSprite(map, 'veh2d:bus', draw2dBusSprite());

  for (const t of CONE_TYPES) {
    registerCanvasSprite(map, `cone:${t}`, buildHeadingConeCanvas(t));
  }
  for (const t of STOP_TYPES) {
    registerCanvasSprite(map, `stop:${t}`, buildStopPinCanvas(t));
  }
  registerCanvasSprite(map, 'airport:pin', buildAirportPinCanvas());
}

/**
 * Lazily registers a razor-sharp 3x HiDPI circular line badge (e.g. "4", "15", "M1") in MapLibre's sprite atlas.
 */
export function ensureNumberedCircleSprite(
  map: MapLibreMap,
  type: 'bus' | 'tram' | 'metro',
  label: string,
): string {
  const cleanLabel = label.trim().slice(0, 5) || (type === 'metro' ? 'M' : type === 'tram' ? 'T' : 'B');
  const spriteId = `badge:${type}:${cleanLabel}`;
  registerCanvasSprite(map, spriteId, drawCleanCircleBadge(type, cleanLabel), 3);
  return spriteId;
}

/**
 * Crisp inline SVG glyph matching each vehicle category for HUD buttons, tooltips, and cards.
 */
export function VehicleGlyph({
  type,
  isHelicopter,
  inverted = false,
  className = 'w-4 h-4',
}: {
  type: VehicleType;
  isHelicopter?: boolean;
  inverted?: boolean;
  className?: string;
}) {
  const color = inverted ? '#ffffff' : CATEGORY_THEMES[type].hex;
  const inner = inverted ? CATEGORY_THEMES[type].hex : '#ffffff';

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
