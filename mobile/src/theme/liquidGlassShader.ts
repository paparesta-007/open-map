import { Skia, type SkRuntimeEffect } from '@shopify/react-native-skia';

export type LiquidGlassPresetName = 'nav' | 'pill' | 'search' | 'panel';

export interface LiquidGlassPreset {
  cornerRadius: number;
  bezelWidth: number;
  thickness: number;
  baseThickness: number;
  ior: number;
  blur: number;
  saturation: number;
  /** Amplificazione ottica equivalente allo `scale` di feDisplacementMap */
  refractionGain: number;
  /** Separazione cromatica RGB sui bordi rifratti (0 = off, ~0.06 = sottile) */
  dispersion: number;
  /** Tinta vetro [r, g, b, a] normalizzata 0..1 */
  tintColor: [number, number, number, number];
  /** Colore opaco quando Liquid Glass è disattivato */
  fallbackBg: string;
}

export const LIQUID_GLASS_PRESETS: Record<LiquidGlassPresetName, LiquidGlassPreset> = {
  nav: {
    cornerRadius: 24,
    bezelWidth: 17,
    thickness: 22,
    baseThickness: 6,
    ior: 1.5,
    blur: 1.4,
    saturation: 1.6,
    refractionGain: 1.7,
    dispersion: 0.06,
    tintColor: [14 / 255, 14 / 255, 20 / 255, 0.34],
    fallbackBg: 'rgba(18, 18, 24, 0.90)',
  },
  pill: {
    cornerRadius: 22,
    bezelWidth: 15,
    thickness: 18,
    baseThickness: 5,
    ior: 1.5,
    blur: 1.1,
    saturation: 1.6,
    refractionGain: 1.5,
    dispersion: 0.055,
    tintColor: [18 / 255, 18 / 255, 26 / 255, 0.28],
    fallbackBg: 'rgba(28, 28, 36, 0.88)',
  },
  search: {
    cornerRadius: 30,
    bezelWidth: 20,
    thickness: 24,
    baseThickness: 6,
    ior: 1.5,
    blur: 1.6,
    saturation: 1.55,
    refractionGain: 1.8,
    dispersion: 0.06,
    tintColor: [20 / 255, 20 / 255, 28 / 255, 0.36],
    fallbackBg: 'rgba(18, 18, 24, 0.90)',
  },
  panel: {
    cornerRadius: 16,
    bezelWidth: 20,
    thickness: 18,
    baseThickness: 5,
    ior: 1.5,
    blur: 3.2,
    saturation: 1.45,
    refractionGain: 1.3,
    dispersion: 0.045,
    tintColor: [12 / 255, 12 / 255, 18 / 255, 0.62],
    fallbackBg: 'rgba(18, 18, 24, 0.90)',
  },
};

export const LIQUID_GLASS_PRESETS_LIGHT: Record<LiquidGlassPresetName, LiquidGlassPreset> = {
  nav: {
    ...LIQUID_GLASS_PRESETS.nav,
    tintColor: [1, 1, 1, 0.16],
    fallbackBg: 'rgba(255, 255, 255, 0.92)',
  },
  pill: {
    ...LIQUID_GLASS_PRESETS.pill,
    tintColor: [1, 1, 1, 0.14],
    fallbackBg: 'rgba(255, 255, 255, 0.90)',
  },
  search: {
    ...LIQUID_GLASS_PRESETS.search,
    tintColor: [1, 1, 1, 0.18],
    fallbackBg: 'rgba(255, 255, 255, 0.92)',
  },
  panel: {
    ...LIQUID_GLASS_PRESETS.panel,
    tintColor: [1, 1, 1, 0.42],
    fallbackBg: 'rgba(255, 255, 255, 0.94)',
  },
};

/**
 * Shader SkSL: port 1:1 del motore Snell + Squircle SDF + Fresnel + Screen Specular
 */
const LIQUID_GLASS_SKSL = /* glsl */ `
uniform shader image;

uniform float4 uRect;          // (x, y, width, height)
uniform float4 uGlassParams;   // (cornerRadius, bezelWidth, thickness, baseThickness)
uniform float4 uOpticalParams; // (ior, refractionGain, saturation, dispersion)
uniform float4 uTintColor;     // (r, g, b, a) in 0..1

// 1. SDF rettangolo arrotondato + normale uscente
float3 roundedRectSdfAndNormal(float2 p, float2 c, float2 halfSize, float radius) {
  float r = min(radius, min(halfSize.x, halfSize.y));
  float2 delta = p - c;
  float2 s = float2(delta.x >= 0.0 ? 1.0 : -1.0, delta.y >= 0.0 ? 1.0 : -1.0);
  float2 q = abs(delta) - (halfSize - float2(r));
  float2 maxQ = max(q, float2(0.0));
  float outLen = length(maxQ);
  float d = outLen + min(max(q.x, q.y), 0.0) - r;

  float2 n;
  if (outLen > 1e-5) {
    n = (maxQ / outLen) * s;
  } else {
    n = (q.x > q.y) ? float2(s.x, 0.0) : float2(0.0, s.y);
  }
  return float3(d, n.x, n.y);
}

// 2. Profilo Squircle C2: h(t) = (1 - (1 - t)^4)^(1/4)
float squircleHeight(float t) {
  float tc = clamp(t, 0.0, 1.0);
  float u = 1.0 - tc;
  float u4 = u * u * u * u;
  return pow(max(1e-5, 1.0 - u4), 0.25);
}

// 3. Derivata dh/dt = (1 - t)^3 / (1 - (1 - t)^4)^(3/4)
float squircleSlope(float t) {
  if (t >= 1.0) return 0.0;
  float tc = max(0.004, t);
  float u = 1.0 - tc;
  float u3 = u * u * u;
  float denom = pow(max(1e-5, 1.0 - u3 * u), 0.75);
  return u3 / denom;
}

half4 main(float2 xy) {
  float2 size = uRect.zw;
  float2 localPos = xy - uRect.xy;
  float2 halfSize = size * 0.5;
  float2 center = halfSize;

  float cornerRadius = min(uGlassParams.x, min(halfSize.x, halfSize.y));
  float bezelWidth   = max(1.0, min(uGlassParams.y, min(size.x, size.y) * 0.42));
  float thickness    = uGlassParams.z;
  float baseThick    = uGlassParams.w;

  float ior            = max(1.01, uOpticalParams.x);
  float refractionGain = uOpticalParams.y;
  float saturation     = uOpticalParams.z;
  float dispersion     = uOpticalParams.w;

  float3 sdf = roundedRectSdfAndNormal(localPos, center, halfSize, cornerRadius);
  float d = sdf.x;
  float2 nOut = sdf.yz;

  if (d > 0.5) {
    return image.eval(xy);
  }

  float t = -d / bezelWidth;
  float edgeFade = (d > -0.5) ? clamp(0.5 - d, 0.0, 1.0) : 1.0;

  float2 disp = float2(0.0);
  float3 N = float3(0.0, 0.0, 1.0);
  float bezelMask = 0.0;

  if (t < 1.0) {
    float tc = clamp(t, 0.0, 1.0);
    bezelMask = 1.0 - tc;

    // 4. Radial dome blend (0.84 SDF + 0.16 radiale)
    float2 normR = (localPos - center) / max(float2(1.0), halfSize);
    float radLen = max(1e-5, length(normR));
    float2 blended = nOut * 0.84 + (normR / radLen) * 0.16;
    float2 dir2D = blended / max(1e-5, length(blended));

    float h = squircleHeight(tc);
    float slope = squircleSlope(tc);

    // 5. Normale 3D dal gradiente del profilo di altezza
    float gradScale = (thickness / bezelWidth) * slope;
    float2 g = gradScale * dir2D;
    N = normalize(float3(g.x, g.y, 1.0));

    // 6. Legge di Snell-Descartes 3D con raggio incidente I = (0, 0, -1)
    float eta = 1.0 / ior;
    float cos1 = N.z;
    float sin2Sq = eta * eta * max(0.0, 1.0 - cos1 * cos1);
    float cos2 = sqrt(max(0.0, 1.0 - sin2Sq));
    float factor = eta * cos1 - cos2;

    float2 rxy = factor * N.xy;
    float rz = -eta + factor * N.z;

    float opticalDepth = thickness * h + baseThick;
    float invAbsRz = 1.0 / max(0.05, abs(rz));

    disp = rxy * invAbsRz * opticalDepth * refractionGain * edgeFade;
  }

  // 7. Campionamento con leggera dispersione cromatica R / G / B
  half r = image.eval(xy + disp * (1.0 + dispersion)).r;
  half g = image.eval(xy + disp).g;
  half b = image.eval(xy + disp * (1.0 - dispersion)).b;
  half a = image.eval(xy + disp).a;
  half3 refracted = half3(r, g, b);

  // 8. Boost saturazione (luminanza Rec.709, identico a feColorMatrix saturate)
  half luma = dot(refracted, half3(0.2126, 0.7152, 0.0722));
  half3 vibrant = clamp(mix(half3(luma), refracted, half(saturation)), half3(0.0), half3(1.0));

  // 9. Tinta vetro
  half3 tinted = mix(vibrant, half3(uTintColor.rgb), half(uTintColor.a));

  // 10. Riflesso Blinn-Phong (key + rim) + Fresnel + chromatic sheen in screen blend
  if (bezelMask > 0.001) {
    float3 keyLight = normalize(float3(-0.62, -0.78, 0.35));
    float3 keyHalf  = normalize(keyLight + float3(0.0, 0.0, 1.0));
    float3 rimLight = normalize(float3(0.65, 0.72, 0.25));
    float3 rimHalf  = normalize(rimLight + float3(0.0, 0.0, 1.0));

    float ndhKey = max(0.0, dot(N, keyHalf));
    float ndhRim = max(0.0, dot(N, rimHalf));
    float fresnel = (1.0 - N.z) * (1.0 - N.z) * bezelMask;

    float specKey = pow(max(1e-5, ndhKey), 20.0) * 0.78;
    float specRim = pow(max(1e-5, ndhRim), 16.0) * 0.42;
    float totalAlpha = min(0.88, (specKey + specRim + fresnel * 0.48) * bezelMask * edgeFade);

    if (totalAlpha > 0.002) {
      float dispBias = (N.x * 0.7 + N.y * 0.3) * bezelMask * 0.24;
      half3 specRgb = half3(
        clamp(totalAlpha * (1.0 + dispBias * 0.9), 0.0, 1.0),
        clamp(totalAlpha * (1.0 + dispBias * 0.1), 0.0, 1.0),
        clamp(totalAlpha * (1.0 - dispBias * 0.95), 0.0, 1.0)
      );
      tinted = half3(1.0) - (half3(1.0) - tinted) * (half3(1.0) - specRgb);
    }
  }

  // 11. Bordo vetro sottile 1px sul perimetro
  float borderMask = smoothstep(-1.5, -0.4, d) * (1.0 - smoothstep(-0.2, 0.5, d));
  tinted = mix(tinted, half3(1.0), half(borderMask * 0.22));

  return half4(tinted, a);
}
`;

export const LIQUID_GLASS_EFFECT: SkRuntimeEffect | null = (() => {
  try {
    return Skia?.RuntimeEffect?.Make?.(LIQUID_GLASS_SKSL) ?? null;
  } catch {
    return null;
  }
})();
