import { CATEGORY_THEMES } from '../config/theme';
import type { IconVariant } from './vehicleIcons';

type RGB = [number, number, number];

function hexToRgb01(hex: string): RGB {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const WHITE: RGB = [0.99, 0.99, 0.99];
const GLASS: RGB = [0.14, 0.14, 0.16];
const SLATE: RGB = [0.22, 0.22, 0.24];

class MeshBuilder {
  private positions: number[] = [];
  private normals: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];

  /**
   * Adds an axis-aligned box centered at (cx, cy, cz) with dimensions (sx, sy, sz).
   * glTF coordinates: +Y up, +Z forward (nose), +X right.
   */
  addBox(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: RGB) {
    const hx = sx / 2;
    const hy = sy / 2;
    const hz = sz / 2;

    const faces: Array<{ n: RGB; v: Array<[number, number, number]> }> = [
      // +Z (front)
      {
        n: [0, 0, 1],
        v: [
          [cx - hx, cy - hy, cz + hz],
          [cx + hx, cy - hy, cz + hz],
          [cx + hx, cy + hy, cz + hz],
          [cx - hx, cy + hy, cz + hz],
        ],
      },
      // -Z (back)
      {
        n: [0, 0, -1],
        v: [
          [cx + hx, cy - hy, cz - hz],
          [cx - hx, cy - hy, cz - hz],
          [cx - hx, cy + hy, cz - hz],
          [cx + hx, cy + hy, cz - hz],
        ],
      },
      // +Y (top)
      {
        n: [0, 1, 0],
        v: [
          [cx - hx, cy + hy, cz + hz],
          [cx + hx, cy + hy, cz + hz],
          [cx + hx, cy + hy, cz - hz],
          [cx - hx, cy + hy, cz - hz],
        ],
      },
      // -Y (bottom)
      {
        n: [0, -1, 0],
        v: [
          [cx - hx, cy - hy, cz - hz],
          [cx + hx, cy - hy, cz - hz],
          [cx + hx, cy - hy, cz + hz],
          [cx - hx, cy - hy, cz + hz],
        ],
      },
      // +X (right)
      {
        n: [1, 0, 0],
        v: [
          [cx + hx, cy - hy, cz + hz],
          [cx + hx, cy - hy, cz - hz],
          [cx + hx, cy + hy, cz - hz],
          [cx + hx, cy + hy, cz + hz],
        ],
      },
      // -X (left)
      {
        n: [-1, 0, 0],
        v: [
          [cx - hx, cy - hy, cz - hz],
          [cx - hx, cy - hy, cz + hz],
          [cx - hx, cy + hy, cz + hz],
          [cx - hx, cy + hy, cz - hz],
        ],
      },
    ];

    for (const face of faces) {
      const base = this.positions.length / 3;
      for (const [vx, vy, vz] of face.v) {
        this.positions.push(vx, vy, vz);
        this.normals.push(face.n[0], face.n[1], face.n[2]);
        this.colors.push(color[0], color[1], color[2]);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  toGlb(): Uint8Array {
    const vertCount = this.positions.length / 3;
    const indexCount = this.indices.length;

    const posArray = new Float32Array(this.positions);
    const normArray = new Float32Array(this.normals);
    const colArray = new Float32Array(this.colors);
    const idxArray = new Uint16Array(this.indices);

    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < this.positions.length; i += 3) {
      const x = this.positions[i];
      const y = this.positions[i + 1];
      const z = this.positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }

    const posOffset = 0;
    const normOffset = posArray.byteLength;
    const colOffset = normOffset + normArray.byteLength;
    const idxOffset = colOffset + colArray.byteLength;
    const rawBinLength = idxOffset + idxArray.byteLength;
    const binLength = (rawBinLength + 3) & ~3;

    const binBuf = new Uint8Array(binLength);
    binBuf.set(new Uint8Array(posArray.buffer), posOffset);
    binBuf.set(new Uint8Array(normArray.buffer), normOffset);
    binBuf.set(new Uint8Array(colArray.buffer), colOffset);
    binBuf.set(new Uint8Array(idxArray.buffer), idxOffset);

    const gltfJson = {
      asset: { version: '2.0', generator: 'GlobalTransit3D' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [
        {
          primitives: [
            {
              attributes: {
                POSITION: 0,
                NORMAL: 1,
                COLOR_0: 2,
              },
              indices: 3,
              material: 0,
            },
          ],
        },
      ],
      materials: [
        {
          pbrMetallicRoughness: {
            baseColorFactor: [1, 1, 1, 1],
            metallicFactor: 0.12,
            roughnessFactor: 0.52,
          },
        },
      ],
      buffers: [{ byteLength: binLength }],
      bufferViews: [
        { buffer: 0, byteOffset: posOffset, byteLength: posArray.byteLength, target: 34962 },
        { buffer: 0, byteOffset: normOffset, byteLength: normArray.byteLength, target: 34962 },
        { buffer: 0, byteOffset: colOffset, byteLength: colArray.byteLength, target: 34962 },
        { buffer: 0, byteOffset: idxOffset, byteLength: idxArray.byteLength, target: 34963 },
      ],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: vertCount,
          type: 'VEC3',
          min: [minX, minY, minZ],
          max: [maxX, maxY, maxZ],
        },
        { bufferView: 1, componentType: 5126, count: vertCount, type: 'VEC3' },
        { bufferView: 2, componentType: 5126, count: vertCount, type: 'VEC3' },
        { bufferView: 3, componentType: 5123, count: indexCount, type: 'SCALAR' },
      ],
    };

    const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(gltfJson));
    const jsonLength = (jsonBytesRaw.length + 3) & ~3;
    const totalLength = 12 + 8 + jsonLength + 8 + binLength;

    const out = new Uint8Array(totalLength);
    const view = new DataView(out.buffer);

    // GLB Header
    view.setUint32(0, 0x46546c67, true); // 'glTF'
    view.setUint32(4, 2, true);
    view.setUint32(8, totalLength, true);

    // JSON Chunk
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true); // 'JSON'
    out.set(jsonBytesRaw, 20);
    for (let i = 20 + jsonBytesRaw.length; i < 20 + jsonLength; i++) {
      out[i] = 0x20; // Space padding
    }

    // BIN Chunk
    const binHeaderOffset = 20 + jsonLength;
    view.setUint32(binHeaderOffset, binLength, true);
    view.setUint32(binHeaderOffset + 4, 0x004e4942, true); // 'BIN\0'
    out.set(binBuf, binHeaderOffset + 8);

    return out;
  }
}

export function buildVehicleGlb(variant: IconVariant): Uint8Array {
  const b = new MeshBuilder();

  switch (variant) {
    case 'aircraft_heavy':
    case 'aircraft_medium':
    case 'aircraft_regional':
    case 'aircraft_light':
    case 'aircraft': {
      const c = hexToRgb01(CATEGORY_THEMES.aircraft.hex);
      // Sleek fuselage + tapered nosecone + panoramic flight deck
      b.addBox(0, 1.8, -0.5, 3.0, 2.9, 23, WHITE);
      b.addBox(0, 1.8, 12.1, 2.1, 2.0, 2.6, c);
      b.addBox(0, 1.65, 14.0, 1.15, 1.15, 1.7, c);
      b.addBox(0, 2.75, 10.6, 2.15, 0.95, 1.8, GLASS);
      // Swept primary wings (inner + outer span) + winglets + twin turbofans
      b.addBox(0, 1.45, 1.2, 13.5, 0.6, 4.6, c);
      b.addBox(-10.2, 1.55, -0.6, 7.6, 0.45, 2.8, c);
      b.addBox(10.2, 1.55, -0.6, 7.6, 0.45, 2.8, c);
      b.addBox(-13.8, 2.45, -1.2, 0.38, 1.9, 1.5, c);
      b.addBox(13.8, 2.45, -1.2, 0.38, 1.9, 1.5, c);
      b.addBox(-5.1, 0.75, 2.0, 1.45, 1.45, 3.6, SLATE);
      b.addBox(5.1, 0.75, 2.0, 1.45, 1.45, 3.6, SLATE);
      // Tail stabilizer & tall vertical fin
      b.addBox(0, 2.0, -10.8, 8.8, 0.45, 2.4, c);
      b.addBox(0, 4.7, -10.4, 0.6, 5.2, 3.2, c);
      break;
    }
    case 'helicopter': {
      const c = hexToRgb01(CATEGORY_THEMES.aircraft.hex);
      // Cabin & cockpit
      b.addBox(0, 1.8, 1.2, 2.6, 2.4, 6.2, c);
      b.addBox(0, 2.1, 3.8, 2.2, 1.4, 1.8, GLASS);
      // Tail boom & vertical fin
      b.addBox(0, 2.0, -5.2, 0.8, 0.9, 7.2, WHITE);
      b.addBox(0, 3.0, -8.5, 0.4, 2.2, 1.3, c);
      // Rotor mast & cross blades
      b.addBox(0, 3.3, 1.0, 0.5, 0.9, 0.5, SLATE);
      b.addBox(0, 3.8, 1.0, 11.5, 0.2, 0.65, SLATE);
      b.addBox(0, 3.8, 1.0, 0.65, 0.2, 11.5, SLATE);
      break;
    }
    case 'bus': {
      const c = hexToRgb01(CATEGORY_THEMES.bus.hex);
      // Main urban bus body (height 3.1m, width 2.6m, length 11.5m)
      b.addBox(0, 1.65, 0, 2.6, 2.9, 11.4, c);
      // Roof white cap & AC pods
      b.addBox(0, 3.2, 0, 2.4, 0.3, 11.0, WHITE);
      b.addBox(0, 3.55, -1.5, 1.5, 0.45, 3.4, SLATE);
      // Front panoramic windshield & side window band
      b.addBox(0, 2.05, 5.72, 2.35, 1.35, 0.16, GLASS);
      b.addBox(0, 2.1, 0.2, 2.66, 1.05, 9.2, GLASS);
      // Subtle wheel blocks
      b.addBox(0, 0.4, 3.4, 2.7, 0.8, 1.4, SLATE);
      b.addBox(0, 0.4, -3.4, 2.7, 0.8, 1.4, SLATE);
      break;
    }
    case 'tram': {
      const c = hexToRgb01(CATEGORY_THEMES.tram.hex);
      // Long articulated streetcar body
      b.addBox(0, 1.75, 0, 2.45, 3.1, 18.0, c);
      b.addBox(0, 3.35, 0, 2.15, 0.25, 17.6, WHITE);
      // Windshields & side windows
      b.addBox(0, 2.15, 9.02, 2.15, 1.35, 0.16, GLASS);
      b.addBox(0, 2.15, -9.02, 2.15, 1.35, 0.16, GLASS);
      b.addBox(0, 2.15, 0, 2.52, 1.15, 15.2, GLASS);
      // Roof pantograph frame
      b.addBox(0, 3.9, 2.2, 1.4, 0.9, 2.2, SLATE);
      break;
    }
    case 'metro': {
      const c = hexToRgb01(CATEGORY_THEMES.metro.hex);
      // Sleek metro carriage
      b.addBox(0, 1.85, 0, 2.8, 3.2, 16.5, c);
      b.addBox(0, 3.5, 0, 2.45, 0.3, 16.0, WHITE);
      b.addBox(0, 2.2, 8.26, 2.4, 1.45, 0.16, GLASS);
      b.addBox(0, 2.2, 0, 2.86, 1.15, 13.8, GLASS);
      break;
    }
    case 'train': {
      const c = hexToRgb01(CATEGORY_THEMES.train.hex);
      // High-speed train carriage + tapered nose
      b.addBox(0, 2.0, -1.5, 3.0, 3.5, 18.0, WHITE);
      b.addBox(0, 1.8, -1.5, 3.06, 1.0, 18.05, c);
      b.addBox(0, 1.65, 9.0, 2.6, 2.6, 3.6, c);
      b.addBox(0, 2.45, 9.8, 2.3, 1.1, 1.8, GLASS);
      b.addBox(0, 2.35, -1.5, 3.04, 1.1, 15.5, GLASS);
      break;
    }
    case 'ship': {
      const c = hexToRgb01(CATEGORY_THEMES.ship.hex);
      // Vessel hull + bow + bridge superstructure + funnel
      b.addBox(0, 1.4, -1.0, 6.2, 2.8, 19.0, c);
      b.addBox(0, 1.3, 10.2, 4.2, 2.4, 4.0, c);
      b.addBox(0, 3.6, -2.5, 4.8, 2.4, 6.8, WHITE);
      b.addBox(0, 4.0, 0.95, 4.2, 0.9, 0.2, GLASS);
      b.addBox(0, 5.4, -4.5, 1.8, 1.8, 2.2, SLATE);
      break;
    }
  }

  return b.toGlb();
}

let cachedModelUrls: Record<IconVariant, string> | null = null;

export function getVehicleModelUrlMap(): Record<IconVariant, string> {
  if (!cachedModelUrls) {
    const aircraftUrl = URL.createObjectURL(
      new Blob([buildVehicleGlb('aircraft').buffer as ArrayBuffer], { type: 'model/gltf-binary' }),
    );
    const map = {} as Record<IconVariant, string>;
    map.aircraft = aircraftUrl;
    map.aircraft_heavy = aircraftUrl;
    map.aircraft_medium = aircraftUrl;
    map.aircraft_regional = aircraftUrl;
    map.aircraft_light = aircraftUrl;

    const restVariants: IconVariant[] = ['helicopter', 'train', 'tram', 'metro', 'bus', 'ship'];
    for (const v of restVariants) {
      const glb = buildVehicleGlb(v);
      const blob = new Blob([glb.buffer as ArrayBuffer], { type: 'model/gltf-binary' });
      map[v] = URL.createObjectURL(blob);
    }
    cachedModelUrls = map;
  }
  return cachedModelUrls;
}
