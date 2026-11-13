import React from 'react';
import * as Cesium from 'cesium';
import { CATEGORY_THEMES } from '../config/theme';
import type { VehicleRecord, VehicleType } from '../types';

export type IconVariant = VehicleType | 'helicopter';

const ICON_SIZE = 64;

function createHiDpiCanvas(draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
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
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.22)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  ctx.lineWidth = 5.5;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke(path);
  ctx.restore();

  ctx.fillStyle = fillHex;
  ctx.fill(path);

  ctx.lineWidth = 1.8;
  ctx.strokeStyle = strokeHex;
  ctx.stroke(path);
}

// All directional icons point UP (0° = North) inside a 64x64 coordinate space
function drawAircraftCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const p = new Path2D(
      'M32 6 C34.2 6 35.6 9.5 35.8 14 L36 23 L56 34.5 L56 38.8 L36 33 L35.6 46.5 L44 52.5 L44 56 L32 53.2 L20 56 L20 52.5 L28.4 46.5 L28 33 L8 38.8 L8 34.5 L28 23 L28.2 14 C28.4 9.5 29.8 6 32 6 Z',
    );
    strokeWithHalo(ctx, p, hex, strokeHex);
  });
}

function drawHelicopterCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.aircraft;
  return createHiDpiCanvas((ctx) => {
    const body = new Path2D(
      'M32 10 C36.5 10 39 15 39 22 C39 28 36 33 34.2 35 L34 50 L39 53 L39 56 L32 54.5 L25 56 L25 53 L30 50 L29.8 35 C28 33 25 28 25 22 C25 15 27.5 10 32 10 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Rotor blades
    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(14, 14);
    ctx.lineTo(50, 34);
    ctx.moveTo(50, 14);
    ctx.lineTo(14, 34);
    ctx.stroke();
  });
}

function drawTrainCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.train;
  return createHiDpiCanvas((ctx) => {
    // Tapered bullet railcar pointing UP
    const body = new Path2D(
      'M32 6 L42 18 L43 50 C43 53.5 40.5 56 37 56 L27 56 C23.5 56 21 53.5 21 50 L22 18 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // High-speed windshield visor + roof detail
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(25, 22);
    ctx.lineTo(32, 16);
    ctx.lineTo(39, 22);
    ctx.lineTo(38, 26);
    ctx.lineTo(26, 26);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(32, 31);
    ctx.lineTo(32, 49);
    ctx.stroke();
  });
}

function drawTramCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.tram;
  return createHiDpiCanvas((ctx) => {
    // Articulated streetcar with pointed nose and pantograph diamond
    const body = new Path2D(
      'M32 7 L41 15 L41 51 C41 54 39 56 36 56 L28 56 C25 56 23 54 23 51 L23 15 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Front window
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(26, 15, 12, 5.5);

    // Pantograph diamond on roof
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(32, 27);
    ctx.lineTo(37, 33);
    ctx.lineTo(32, 39);
    ctx.lineTo(27, 33);
    ctx.closePath();
    ctx.stroke();

    // Articulation joint line
    ctx.beginPath();
    ctx.moveTo(24, 44);
    ctx.lineTo(40, 44);
    ctx.stroke();
  });
}

function drawMetroCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.metro;
  return createHiDpiCanvas((ctx) => {
    // Directional metro capsule with top pointer + crisp 'M'
    const body = new Path2D(
      'M32 6 L43 18 C45 20.5 46 24 46 28 L46 47 C46 52 42 56 37 56 L27 56 C22 56 18 52 18 47 L18 28 C18 24 19 20.5 21 18 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(24.5, 45);
    ctx.lineTo(24.5, 29);
    ctx.lineTo(32, 38);
    ctx.lineTo(39.5, 29);
    ctx.lineTo(39.5, 45);
    ctx.stroke();
  });
}

function drawBusCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.bus;
  return createHiDpiCanvas((ctx) => {
    // Coach / urban bus silhouette with subtle directional front cap & side mirrors
    const body = new Path2D(
      'M32 8 L41 13 C42.5 14 43.5 16 43.5 18.5 L43.5 50 C43.5 53.3 41 55.5 38 55.5 L26 55.5 C23 55.5 20.5 53.3 20.5 50 L20.5 18.5 C20.5 16 21.5 14 23 13 Z',
    );
    strokeWithHalo(ctx, body, hex, strokeHex);

    // Wide coach windshield
    ctx.fillStyle = '#fffbeb';
    ctx.beginPath();
    ctx.roundRect(23.5, 15.5, 17, 6.5, 2);
    ctx.fill();

    // Roof skylight / AC unit
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.beginPath();
    ctx.roundRect(27.5, 29, 9, 15, 2);
    ctx.fill();
  });
}

function drawShipCanvas(): HTMLCanvasElement {
  const { hex, strokeHex } = CATEGORY_THEMES.ship;
  return createHiDpiCanvas((ctx) => {
    // Pointed vessel hull & bridge superstructure
    const hull = new Path2D(
      'M32 6 L43 22 L41.5 51 C41.3 54 39 56 36 56 L28 56 C25 56 22.7 54 22.5 51 L21 22 Z',
    );
    strokeWithHalo(ctx, hull, hex, strokeHex);

    ctx.fillStyle = '#f0fdfa';
    ctx.beginPath();
    ctx.roundRect(26, 28, 12, 14, 2.5);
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
        <path d="M5 6l14 8M19 6L5 14" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }

  switch (type) {
    case 'aircraft':
      return (
        <svg viewBox="0 0 24 24" className={className} fill={color}>
          <path d="M12 2.5c.9 0 1.5 1.3 1.6 3.2V9.5l7.9 4.5v1.8l-7.9-2.3v5.2l3.2 2.2v1.4L12 21.1l-4.8 1.2v-1.4l3.2-2.2v-5.2L2.5 15.8V14l7.9-4.5V5.7c.1-1.9.7-3.2 1.6-3.2Z" />
        </svg>
      );
    case 'train':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.5L16.5 7.5L17 19.5C17 20.9 15.9 22 14.5 22H9.5C8.1 22 7 20.9 7 19.5L7.5 7.5L12 2.5Z"
            fill={color}
          />
          <path d="M9.2 9.5L12 7L14.8 9.5V11H9.2V9.5Z" fill="#ffffff" />
          <path d="M12 13V19" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );
    case 'tram':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 3L16 6.5V19.5C16 20.9 14.9 22 13.5 22H10.5C9.1 22 8 20.9 8 19.5V6.5L12 3Z"
            fill={color}
          />
          <rect x="9.5" y="6.5" width="5" height="2.4" rx="0.6" fill="#ffffff" />
          <path
            d="M12 11L14.2 13.5L12 16L9.8 13.5L12 11Z"
            stroke="#ffffff"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'metro':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.5L16.8 7.5C17.6 8.5 18 9.8 18 11.2V18.2C18 20.3 16.3 22 14.2 22H9.8C7.7 22 6 20.3 6 18.2V11.2C6 9.8 6.4 8.5 7.2 7.5L12 2.5Z"
            fill={color}
          />
          <path
            d="M9 17.5V11L12 14.5L15 11V17.5"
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
            d="M12 3.2L15.8 5.2C16.6 5.6 17 6.5 17 7.4V19.5C17 20.9 15.9 22 14.5 22H9.5C8.1 22 7 20.9 7 19.5V7.4C7 6.5 7.4 5.6 8.2 5.2L12 3.2Z"
            fill={color}
          />
          <rect x="8.5" y="6.3" width="7" height="2.8" rx="0.9" fill="#ffffff" />
          <rect x="10.2" y="11.5" width="3.6" height="5.5" rx="0.8" fill="#ffffff" fillOpacity="0.55" />
        </svg>
      );
    case 'ship':
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none">
          <path
            d="M12 2.5L16.8 9.2L16.2 19.6C16.1 21 15 22 13.6 22H10.4C9 22 7.9 21 7.8 19.6L7.2 9.2L12 2.5Z"
            fill={color}
          />
          <rect x="9.6" y="11" width="4.8" height="5.5" rx="1" fill="#ffffff" />
        </svg>
      );
  }
}
