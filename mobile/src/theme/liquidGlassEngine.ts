import { Platform } from 'react-native';

/**
 * Apple Liquid Glass optical refraction engine (exact port of the standalone demo).
 *
 * Implements:
 * - Rounded-rectangle Signed Distance Field (SDF) + outward normal
 * - C² squircle bevel height & slope profile
 * - 3D Snell-Descartes refraction displacement map (R=dx, G=dy, 128=neutral)
 * - Dual-light Blinn-Phong + Fresnel specular highlight with subtle chromatic sheen
 *
 * On Web (Chromium), attaches real SVG `<filter>` elements referenced by
 * `backdrop-filter: url(#...)`. On Native (iOS / Android) and non-Chromium web,
 * falls back cleanly to zero-cost no-ops so `LiquidGlassBackdrop` renders native
 * `BlurView` + SVG diagonal specular rims.
 */

export type LiquidGlassPreset = 'nav' | 'pill' | 'search' | 'panel';

export interface LiquidGlassPresetConfig {
  id: LiquidGlassPreset;
  filterId: string;
  width: number;
  height: number;
  cornerRadius: number;
  bezelWidth: number;
  thickness: number;
  baseThickness: number;
  ior: number;
  blur: number;
  saturation: number;
  scale: number;
}

export const LIQUID_GLASS_PRESET_CONFIGS: Record<LiquidGlassPreset, LiquidGlassPresetConfig> = {
  nav: {
    id: 'nav',
    filterId: 'liquid-glass-nav',
    width: 360,
    height: 54,
    cornerRadius: 27,
    bezelWidth: 17,
    thickness: 22,
    baseThickness: 6,
    ior: 1.5,
    blur: 0.7,
    saturation: 1.6,
    scale: 54,
  },
  pill: {
    id: 'pill',
    filterId: 'liquid-glass-pill',
    width: 116,
    height: 46,
    cornerRadius: 23,
    bezelWidth: 15,
    thickness: 18,
    baseThickness: 5,
    ior: 1.5,
    blur: 0.6,
    saturation: 1.6,
    scale: 44,
  },
  search: {
    id: 'search',
    filterId: 'liquid-glass-search',
    width: 320,
    height: 46,
    cornerRadius: 23,
    bezelWidth: 16,
    thickness: 20,
    baseThickness: 5,
    ior: 1.5,
    blur: 0.8,
    saturation: 1.55,
    scale: 48,
  },
  panel: {
    id: 'panel',
    filterId: 'liquid-glass-panel',
    width: 340,
    height: 180,
    cornerRadius: 26,
    bezelWidth: 20,
    thickness: 18,
    baseThickness: 5,
    ior: 1.5,
    blur: 1.8,
    saturation: 1.45,
    scale: 38,
  },
};

function roundedRectSdfAndNormal(
  px: number,
  py: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  radius: number,
) {
  const r = Math.min(radius, halfW, halfH);
  const dx = px - cx;
  const dy = py - cy;
  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  const qx = Math.abs(dx) - (halfW - r);
  const qy = Math.abs(dy) - (halfH - r);
  const maxQx = Math.max(qx, 0);
  const maxQy = Math.max(qy, 0);
  const outLen = Math.hypot(maxQx, maxQy);
  const d = outLen + Math.min(Math.max(qx, qy), 0) - r;
  if (outLen > 1e-6) {
    return { d, nx: (maxQx / outLen) * sx, ny: (maxQy / outLen) * sy };
  }
  return qx > qy ? { d, nx: sx, ny: 0 } : { d, nx: 0, ny: sy };
}

function squircleSurfaceHeight(t: number): number {
  const tc = Math.max(0, Math.min(1, t));
  const u = 1 - tc;
  return Math.pow(Math.max(0, 1 - u * u * u * u), 0.25);
}

function squircleSurfaceSlope(t: number): number {
  if (t >= 1) return 0;
  const tc = Math.max(0.004, t);
  const u = 1 - tc;
  const u3 = u * u * u;
  const denom = Math.pow(Math.max(1e-6, 1 - u3 * u), 0.75);
  return u3 / denom;
}

function snellRefract2D(
  nxOut: number,
  nyOut: number,
  slope: number,
  bezelWidth: number,
  thickness: number,
  baseThickness: number,
  height: number,
  ior: number,
) {
  if (slope <= 1e-6) return { dx: 0, dy: 0, nx3: 0, ny3: 0, nz3: 1 };
  const gradScale = (thickness / bezelWidth) * slope;
  const gx = gradScale * nxOut;
  const gy = gradScale * nyOut;
  const nLen = Math.hypot(gx, gy, 1);
  const nx3 = gx / nLen;
  const ny3 = gy / nLen;
  const nz3 = 1 / nLen;

  const eta = 1.0 / ior;
  const cos1 = nz3;
  const sin2Sq = eta * eta * (1 - cos1 * cos1);
  const cos2 = Math.sqrt(Math.max(0, 1 - sin2Sq));
  const factor = eta * cos1 - cos2;
  const rx = factor * nx3;
  const ry = factor * ny3;
  const rz = -eta + factor * nz3;
  const opticalDepth = thickness * height + baseThickness;
  const invAbsRz = 1 / Math.max(0.05, Math.abs(rz));
  return {
    dx: rx * invAbsRz * opticalDepth,
    dy: ry * invAbsRz * opticalDepth,
    nx3,
    ny3,
    nz3,
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

const KEY_LIGHT = normalize3(-0.62, -0.78, 0.35);
const KEY_HALF = normalize3(KEY_LIGHT[0], KEY_LIGHT[1], KEY_LIGHT[2] + 1);
const RIM_LIGHT = normalize3(0.65, 0.72, 0.25);
const RIM_HALF = normalize3(RIM_LIGHT[0], RIM_LIGHT[1], RIM_LIGHT[2] + 1);

interface LiquidGlassMaps {
  width: number;
  height: number;
  displacementData: Uint8ClampedArray;
  specularData: Uint8ClampedArray;
  maxDisplacement: number;
}

function computeLiquidGlassMaps(spec: LiquidGlassPresetConfig): LiquidGlassMaps {
  const { width, height, cornerRadius, bezelWidth, thickness, baseThickness, ior } = spec;
  const total = width * height;
  const dispX = new Float32Array(total);
  const dispY = new Float32Array(total);
  const specularData = new Uint8ClampedArray(total * 4);
  const cx = width / 2;
  const cy = height / 2;
  const halfW = width / 2;
  const halfH = height / 2;
  let maxDisplacement = 0;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    const normRy = (py - cy) / Math.max(1, halfH);
    for (let x = 0; x < width; x++) {
      const px = x + 0.5;
      const normRx = (px - cx) / Math.max(1, halfW);
      const idx = y * width + x;
      const p4 = idx * 4;

      const { d, nx, ny } = roundedRectSdfAndNormal(px, py, cx, cy, halfW, halfH, cornerRadius);
      const t = -d / bezelWidth;
      if (t >= 1 || d > 0.5) continue;

      // Subtle 0.16 radial dome blend so both horizontal & vertical edges refract
      const radLen = Math.hypot(normRx, normRy) || 1;
      const bx = nx * 0.84 + (normRx / radLen) * 0.16;
      const by = ny * 0.84 + (normRy / radLen) * 0.16;
      const bLen = Math.hypot(bx, by) || 1;

      const tc = Math.max(0, Math.min(1, t));
      const refr = snellRefract2D(
        bx / bLen,
        by / bLen,
        squircleSurfaceSlope(tc),
        bezelWidth,
        thickness,
        baseThickness,
        squircleSurfaceHeight(tc),
        ior,
      );

      const edgeFade = d > -0.5 ? Math.max(0, Math.min(1, 0.5 - d)) : 1;
      const dx = refr.dx * edgeFade;
      const dy = refr.dy * edgeFade;
      dispX[idx] = dx;
      dispY[idx] = dy;
      maxDisplacement = Math.max(maxDisplacement, Math.hypot(dx, dy));

      const ndhKey = Math.max(
        0,
        refr.nx3 * KEY_HALF[0] + refr.ny3 * KEY_HALF[1] + refr.nz3 * KEY_HALF[2],
      );
      const ndhRim = Math.max(
        0,
        refr.nx3 * RIM_HALF[0] + refr.ny3 * RIM_HALF[1] + refr.nz3 * RIM_HALF[2],
      );
      const bevelMask = 1 - tc;
      const fresnel = (1 - refr.nz3) * (1 - refr.nz3) * bevelMask;
      const totalAlpha = Math.min(
        0.88,
        (Math.pow(ndhKey, 20) * 0.78 + Math.pow(ndhRim, 16) * 0.42 + fresnel * 0.48) *
          bevelMask *
          edgeFade,
      );
      if (totalAlpha > 0.002) {
        const dispBias = (refr.nx3 * 0.7 + refr.ny3 * 0.3) * bevelMask * 0.24;
        specularData[p4] = clampByte(Math.min(1, totalAlpha * (1 + dispBias * 0.9)) * 255);
        specularData[p4 + 1] = clampByte(Math.min(1, totalAlpha * (1 + dispBias * 0.1)) * 255);
        specularData[p4 + 2] = clampByte(Math.min(1, totalAlpha * (1 - dispBias * 0.95)) * 255);
        specularData[p4 + 3] = clampByte(totalAlpha * 255);
      }
    }
  }

  const displacementData = new Uint8ClampedArray(total * 4);
  const norm = maxDisplacement > 1e-6 ? 1 / maxDisplacement : 0;
  for (let i = 0; i < total; i++) {
    const p4 = i * 4;
    if (dispX[i] === 0 && dispY[i] === 0) {
      displacementData[p4] = 128;
      displacementData[p4 + 1] = 128;
      displacementData[p4 + 2] = 128;
      displacementData[p4 + 3] = 255;
    } else {
      displacementData[p4] = clampByte(128 + dispX[i] * norm * 127);
      displacementData[p4 + 1] = clampByte(128 + dispY[i] * norm * 127);
      displacementData[p4 + 2] = 128;
      displacementData[p4 + 3] = 255;
    }
  }
  return { width, height, displacementData, specularData, maxDisplacement };
}

export interface PerimeterRefractionSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  opacity: number;
  width: number;
}

export interface NativeSnellLensProfile {
  width: number;
  height: number;
  cornerRadius: number;
  bezelWidth: number;
  /** Chromatic + Fresnel specular rim segments along the squircle perimeter */
  rimSegments: PerimeterRefractionSegment[];
  /** Inner squircle bevel concentric ring alphas computed from C² slope & Snell normal */
  bevelRings: {
    inset: number;
    opacity: number;
    strokeWidth: number;
    color: string;
  }[];
  /** Computed peak displacement from Snell-Descartes 3D refraction */
  maxDisplacement: number;
}

/**
 * Pure-math cross-platform (iOS, Android, Web) Liquid Glass lens profile.
 * Evaluates the exact same rounded-rect SDF, C² squircle bevel profile,
 * 3D Snell-Descartes refraction, Blinn-Phong dual light, Fresnel reflection,
 * and chromatic dispersion bias used by the standalone HTML demo.
 */
export function computeNativeSnellLensProfile(
  preset: LiquidGlassPreset,
  rawWidth: number,
  rawHeight: number,
  customCornerRadius?: number,
  isDark = false,
): NativeSnellLensProfile {
  const base = LIQUID_GLASS_PRESET_CONFIGS[preset];
  const width = Math.max(16, rawWidth);
  const height = Math.max(16, rawHeight);
  const cornerRadius =
    customCornerRadius !== undefined
      ? Math.min(customCornerRadius, Math.min(width, height) / 2)
      : preset === 'panel'
        ? Math.min(base.cornerRadius, Math.min(width, height) / 2)
        : Math.min(width, height) / 2;
  const bezelWidth = Math.max(5, Math.min(base.bezelWidth, Math.min(width, height) * 0.42));
  const cx = width / 2;
  const cy = height / 2;
  const halfW = width / 2;
  const halfH = height / 2;

  // Sample closed rounded-rect perimeter evenly by parameter angle / arc segments
  const samplePointAt = (u: number): [number, number] => {
    const straightW = Math.max(0, width - 2 * cornerRadius);
    const straightH = Math.max(0, height - 2 * cornerRadius);
    const arcLen = 0.5 * Math.PI * cornerRadius;
    const perim = 2 * straightW + 2 * straightH + 4 * arcLen;
    let s = ((u % 1) + 1) % 1 * perim;

    // Top edge (left -> right)
    if (s <= straightW) return [cornerRadius + s, 0.5];
    s -= straightW;
    // Top-right arc
    if (s <= arcLen && cornerRadius > 0) {
      const a = -Math.PI / 2 + (s / arcLen) * (Math.PI / 2);
      return [width - cornerRadius + Math.cos(a) * (cornerRadius - 0.5), cornerRadius + Math.sin(a) * (cornerRadius - 0.5)];
    }
    s -= arcLen;
    // Right edge (top -> bottom)
    if (s <= straightH) return [width - 0.5, cornerRadius + s];
    s -= straightH;
    // Bottom-right arc
    if (s <= arcLen && cornerRadius > 0) {
      const a = (s / arcLen) * (Math.PI / 2);
      return [width - cornerRadius + Math.cos(a) * (cornerRadius - 0.5), height - cornerRadius + Math.sin(a) * (cornerRadius - 0.5)];
    }
    s -= arcLen;
    // Bottom edge (right -> left)
    if (s <= straightW) return [width - cornerRadius - s, height - 0.5];
    s -= straightW;
    // Bottom-left arc
    if (s <= arcLen && cornerRadius > 0) {
      const a = Math.PI / 2 + (s / arcLen) * (Math.PI / 2);
      return [cornerRadius + Math.cos(a) * (cornerRadius - 0.5), height - cornerRadius + Math.sin(a) * (cornerRadius - 0.5)];
    }
    s -= arcLen;
    // Left edge (bottom -> top)
    if (s <= straightH) return [0.5, height - cornerRadius - s];
    s -= straightH;
    // Top-left arc
    const a = Math.PI + (arcLen > 0 ? (s / arcLen) * (Math.PI / 2) : 0);
    return [cornerRadius + Math.cos(a) * (cornerRadius - 0.5), cornerRadius + Math.sin(a) * (cornerRadius - 0.5)];
  };

  const count = width > 160 ? 56 : 36;
  const pts: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    pts.push(samplePointAt(i / count));
  }

  let maxDisplacement = 0;
  const rimSegments: PerimeterRefractionSegment[] = [];

  for (let i = 0; i < count; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % count];
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;

    const { nx, ny } = roundedRectSdfAndNormal(mx, my, cx, cy, halfW, halfH, cornerRadius);
    const normRx = (mx - cx) / Math.max(1, halfW);
    const normRy = (my - cy) / Math.max(1, halfH);
    const radLen = Math.hypot(normRx, normRy) || 1;
    const bx = nx * 0.84 + (normRx / radLen) * 0.16;
    const by = ny * 0.84 + (normRy / radLen) * 0.16;
    const bLen = Math.hypot(bx, by) || 1;

    // Evaluate just inside the outer glass bevel (t = 0.08) for crisp Fresnel rim
    const t = 0.08;
    const refr = snellRefract2D(
      bx / bLen,
      by / bLen,
      squircleSurfaceSlope(t),
      bezelWidth,
      base.thickness,
      base.baseThickness,
      squircleSurfaceHeight(t),
      base.ior,
    );
    maxDisplacement = Math.max(maxDisplacement, Math.hypot(refr.dx, refr.dy));

    const ndhKey = Math.max(0, refr.nx3 * KEY_HALF[0] + refr.ny3 * KEY_HALF[1] + refr.nz3 * KEY_HALF[2]);
    const ndhRim = Math.max(0, refr.nx3 * RIM_HALF[0] + refr.ny3 * RIM_HALF[1] + refr.nz3 * RIM_HALF[2]);
    const fresnel = (1 - refr.nz3) * (1 - refr.nz3);

    const spec = Math.min(
      1,
      Math.pow(ndhKey, 10) * 0.82 + Math.pow(ndhRim, 8) * 0.50 + fresnel * 0.58,
    );
    const dispBias = (refr.nx3 * 0.7 + refr.ny3 * 0.3) * 0.30;

    // Slight RGB chromatic dispersion shift from the demo's specular formula
    const r = clampByte(Math.min(1, 0.94 + dispBias * 0.48) * 255);
    const g = clampByte(Math.min(1, 0.96 + dispBias * 0.06) * 255);
    const b = clampByte(Math.min(1, 0.98 - dispBias * 0.52) * 255);

    const opacity = isDark
      ? Math.max(0.14, Math.min(0.95, 0.14 + spec * 0.82))
      : Math.max(0.30, Math.min(0.98, 0.30 + spec * 0.68));

    rimSegments.push({
      x1,
      y1,
      x2,
      y2,
      color: `rgb(${r},${g},${b})`,
      opacity,
      width: 1.0 + spec * (isDark ? 0.65 : 0.45),
    });
  }

  // Concentric C² squircle bevel rings simulating optical thickness bending toward center
  const ringSteps = [0.16, 0.36, 0.60, 0.82];
  const bevelRings = ringSteps.map((t, idx) => {
    const h = squircleSurfaceHeight(t);
    const slope = Math.min(3, squircleSurfaceSlope(t));
    const inset = Math.max(1.2, t * bezelWidth * 0.52);
    const strength = Math.min(1, (1 - t) * (0.35 + slope * 0.14) * h);
    const opacity = isDark
      ? 0.03 + strength * 0.14
      : 0.05 + strength * 0.22;
    const color =
      idx % 2 === 0
        ? isDark
          ? 'rgb(210, 232, 255)'
          : 'rgb(255, 255, 255)'
        : isDark
          ? 'rgb(255, 240, 228)'
          : 'rgb(235, 244, 255)';
    return {
      inset,
      opacity,
      strokeWidth: idx === 0 ? 1.6 : 1.1,
      color,
    };
  });

  return {
    width,
    height,
    cornerRadius,
    bezelWidth,
    rimSegments,
    bevelRings,
    maxDisplacement,
  };
}

function quantizeSize(v: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, v));
  return Math.max(min, Math.min(max, Math.round(clamped / 4) * 4));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const filterCache = new Map<string, string>();
let svgDefsEl: SVGDefsElement | null = null;
let cachedSupport: boolean | null = null;

/**
 * Returns `true` only on Web Chromium browsers where `backdrop-filter: url(#...)`
 * executes real SVG Snell refraction.
 */
export function supportsWebSvgLiquidGlass(): boolean {
  if (Platform.OS !== 'web') return false;
  if (cachedSupport !== null) return cachedSupport;
  if (typeof navigator === 'undefined' || typeof CSS === 'undefined') {
    cachedSupport = false;
    return false;
  }
  const isChromium =
    /Chrome|Chromium|Edg\//i.test(navigator.userAgent) &&
    !/Firefox|FxiOS/i.test(navigator.userAgent);
  cachedSupport =
    isChromium &&
    typeof CSS.supports === 'function' &&
    CSS.supports('backdrop-filter', 'url(#x)');
  return cachedSupport;
}

function ensureSvgDefs(): SVGDefsElement | null {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
  if (svgDefsEl && svgDefsEl.isConnected) return svgDefsEl;
  const existing = document.getElementById('lt-lg-defs') as SVGDefsElement | null;
  if (existing) {
    svgDefsEl = existing;
    return existing;
  }
  // Hidden 1x1 SVG host (NOT display:none / visibility:hidden, which disables filters in Chromium)
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('id', 'lt-lg-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.position = 'fixed';
  svg.style.top = '0';
  svg.style.left = '0';
  svg.style.width = '1px';
  svg.style.height = '1px';
  svg.style.opacity = '0';
  svg.style.pointerEvents = 'none';
  const defs = document.createElementNS(SVG_NS, 'defs');
  defs.setAttribute('id', 'lt-lg-defs');
  svg.appendChild(defs);
  document.body.appendChild(svg);
  svgDefsEl = defs;
  return defs;
}

function rgbaToPngDataUrl(width: number, height: number, rgba: Uint8ClampedArray): string {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const data = new Uint8ClampedArray(rgba);
  ctx.putImageData(new ImageData(data, width, height), 0, 0);
  const url = c.toDataURL('image/png');
  c.width = 0;
  c.height = 0;
  return url;
}

function createSvgFilterElement(
  spec: LiquidGlassPresetConfig,
  displacementUrl: string,
  specularUrl: string,
): SVGFilterElement {
  const filter = document.createElementNS(SVG_NS, 'filter');
  filter.setAttribute('id', spec.filterId);
  filter.setAttribute('color-interpolation-filters', 'sRGB');
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
  filter.setAttribute('x', '0');
  filter.setAttribute('y', '0');
  filter.setAttribute('width', String(spec.width));
  filter.setAttribute('height', String(spec.height));

  const blur = document.createElementNS(SVG_NS, 'feGaussianBlur');
  blur.setAttribute('in', 'SourceGraphic');
  blur.setAttribute('stdDeviation', String(spec.blur));
  blur.setAttribute('result', 'blurred');
  filter.appendChild(blur);

  const feDispImg = document.createElementNS(SVG_NS, 'feImage');
  feDispImg.setAttribute('href', displacementUrl);
  feDispImg.setAttribute('x', '0');
  feDispImg.setAttribute('y', '0');
  feDispImg.setAttribute('width', String(spec.width));
  feDispImg.setAttribute('height', String(spec.height));
  feDispImg.setAttribute('preserveAspectRatio', 'none');
  feDispImg.setAttribute('result', 'dispMap');
  filter.appendChild(feDispImg);

  const disp = document.createElementNS(SVG_NS, 'feDisplacementMap');
  disp.setAttribute('in', 'blurred');
  disp.setAttribute('in2', 'dispMap');
  disp.setAttribute('scale', String(spec.scale));
  disp.setAttribute('xChannelSelector', 'R');
  disp.setAttribute('yChannelSelector', 'G');
  disp.setAttribute('result', 'refracted');
  filter.appendChild(disp);

  const sat = document.createElementNS(SVG_NS, 'feColorMatrix');
  sat.setAttribute('in', 'refracted');
  sat.setAttribute('type', 'saturate');
  sat.setAttribute('values', String(spec.saturation));
  sat.setAttribute('result', 'vibrant');
  filter.appendChild(sat);

  const feSpecImg = document.createElementNS(SVG_NS, 'feImage');
  feSpecImg.setAttribute('href', specularUrl);
  feSpecImg.setAttribute('x', '0');
  feSpecImg.setAttribute('y', '0');
  feSpecImg.setAttribute('width', String(spec.width));
  feSpecImg.setAttribute('height', String(spec.height));
  feSpecImg.setAttribute('preserveAspectRatio', 'none');
  feSpecImg.setAttribute('result', 'specMap');
  filter.appendChild(feSpecImg);

  const blend = document.createElementNS(SVG_NS, 'feBlend');
  blend.setAttribute('in', 'specMap');
  blend.setAttribute('in2', 'vibrant');
  blend.setAttribute('mode', 'screen');
  filter.appendChild(blend);

  return filter;
}

/**
 * Ensures an SVG Snell filter exists for the given preset & quantized element size,
 * returning its DOM filter id (`liquid-glass-...`) or `null` when unavailable.
 */
export function ensureWebLiquidGlassFilter(
  preset: LiquidGlassPreset,
  rawWidth: number,
  rawHeight: number,
  customCornerRadius?: number,
): string | null {
  if (!supportsWebSvgLiquidGlass()) return null;
  if (rawWidth < 16 || rawHeight < 16) return null;

  const base = LIQUID_GLASS_PRESET_CONFIGS[preset];
  const width = quantizeSize(rawWidth, 28, 760);
  const height = quantizeSize(rawHeight, 28, 360);
  const cornerRadius =
    customCornerRadius !== undefined
      ? Math.min(customCornerRadius, Math.min(width, height) / 2)
      : preset === 'panel'
        ? Math.min(base.cornerRadius, Math.min(width, height) / 2)
        : Math.min(width, height) / 2;

  const key = `${preset}_${width}x${height}_r${Math.round(cornerRadius)}`;
  const cached = filterCache.get(key);
  if (cached) return cached;

  const defs = ensureSvgDefs();
  if (!defs) return null;

  const filterId = `${base.filterId}-${width}x${height}-r${Math.round(cornerRadius)}`;
  const bezelWidth = Math.max(8, Math.min(base.bezelWidth, Math.min(width, height) * 0.42));
  const spec: LiquidGlassPresetConfig = {
    ...base,
    filterId,
    width,
    height,
    cornerRadius,
    bezelWidth,
  };

  const maps = computeLiquidGlassMaps(spec);
  const dispUrl = rgbaToPngDataUrl(maps.width, maps.height, maps.displacementData);
  const specUrl = rgbaToPngDataUrl(maps.width, maps.height, maps.specularData);
  if (!dispUrl || !specUrl) return null;

  defs.appendChild(createSvgFilterElement(spec, dispUrl, specUrl));
  filterCache.set(key, filterId);
  return filterId;
}
