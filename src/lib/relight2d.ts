/**
 * Step 4: HD-2D Real-Time PBR Relighting Engine (WebGL 2) + Godot 4 / Unity URP 2D Shader Exporters
 *
 * Implements all 6 battle-tested 2D PBR relighting rules distilled from live2d-forge:
 *   1. Compact 2-texture layout: `normals.png` (tangent normal) + `depth_metal.png` (`R=depth, G=metal, B=skinFlag 0/1`)
 *   2. Depth-aware bilateral normal pre-filter (3px cloth/env, 6px skin, strict depth gate)
 *   3. Pure boolean skin flag (`0` or `1`, NEVER multi-enum in an anti-aliased channel)
 *   4. Pure 3D Fresnel backlit rim gated by `solidAlpha * lineProtect` (ZERO 2D alpha-erosion chalk halo!)
 *   5. Warm skin subsurface scattering (`sssBand`) + metallic dual-lobe Blinn-Phong + velvet cloth sheen
 *   6. 6-tap weighted-average depth self-shadow (`marchSelfShadow`) + dither-free parallel volumetric shafts
 *      + interactive pointer-following Lantern point light + filmic highlight shoulder.
 *
 * Also supports $0 procedural fallback (real-time Sobel/luma-bevel normal + radial depth) when PBR maps
 * have not been generated yet (including Demo mode!), so zero-slider 4-mood + lantern preview works everywhere.
 */

import type { RelightMoodId } from '@shared/types'

export interface RelightMoodPreset {
  id: RelightMoodId
  labelZh: string
  shortDesc: string
  bgMode: number // 0=off, 1=golden, 2=candle, 3=moon
  skyAmb: [number, number, number]
  gndAmb: [number, number, number]
  aoStrength: number
  sssStrength: number
  keyDir: [number, number, number]
  keyCol: [number, number, number]
  keyWrap: number
  selfShadowStrength: number
  rimDir: [number, number, number]
  rimStrength: number
  rimCol: [number, number, number]
  rimPower: number
  rayStrength: number
  metalGain: number
  lanternColor: [number, number, number]
  flicker: number
}

export const RELIGHT_MOOD_PRESETS: Record<RelightMoodId, RelightMoodPreset> = {
  off: {
    id: 'off',
    labelZh: '原画',
    shortDesc: '原始未打光画面',
    bgMode: 0,
    skyAmb: [1, 1, 1],
    gndAmb: [1, 1, 1],
    aoStrength: 0,
    sssStrength: 0,
    keyDir: [0, 0, 1],
    keyCol: [0, 0, 0],
    keyWrap: 0.2,
    selfShadowStrength: 0,
    rimDir: [0, 0, 1],
    rimStrength: 0,
    rimCol: [1, 1, 1],
    rimPower: 2.5,
    rayStrength: 0,
    metalGain: 1,
    lanternColor: [1.2, 0.78, 0.35],
    flicker: 0,
  },
  golden: {
    id: 'golden',
    labelZh: '暮光',
    shortDesc: '暖金斜阳 + 体积光束',
    bgMode: 1,
    skyAmb: [0.22, 0.26, 0.38],
    gndAmb: [0.22, 0.16, 0.13],
    aoStrength: 0.58,
    sssStrength: 0.78,
    keyDir: [-0.82, 0.44, 0.38],
    keyCol: [1.12, 0.80, 0.46],
    keyWrap: 0.20,
    selfShadowStrength: 0.68,
    rimDir: [-0.52, 0.88, -0.45],
    rimStrength: 0.74,
    rimCol: [1.0, 0.84, 0.48],
    rimPower: 2.5,
    rayStrength: 0.88,
    metalGain: 1.38,
    lanternColor: [1.25, 0.76, 0.34],
    flicker: 0.0,
  },
  candle: {
    id: 'candle',
    labelZh: '烛火',
    shortDesc: '暗室摇曳暖烛点光',
    bgMode: 2,
    skyAmb: [0.09, 0.085, 0.13],
    gndAmb: [0.13, 0.075, 0.055],
    aoStrength: 0.66,
    sssStrength: 0.88,
    keyDir: [0.28, 0.58, 0.88],
    keyCol: [1.45, 0.76, 0.28],
    keyWrap: 0.18,
    selfShadowStrength: 0.68,
    rimDir: [0.72, 0.55, -0.45],
    rimStrength: 0.18,
    rimCol: [0.58, 0.66, 0.84],
    rimPower: 3.0,
    rayStrength: 0.0,
    metalGain: 1.55,
    lanternColor: [1.50, 0.78, 0.30],
    flicker: 1.0,
  },
  moon: {
    id: 'moon',
    labelZh: '月夜',
    shortDesc: '冷蓝月色 + 云隙月束',
    bgMode: 3,
    skyAmb: [0.15, 0.18, 0.28],
    gndAmb: [0.11, 0.12, 0.19],
    aoStrength: 0.56,
    sssStrength: 0.72,
    keyDir: [0.76, 0.44, 0.48],
    keyCol: [0.88, 0.96, 1.12],
    keyWrap: 0.20,
    selfShadowStrength: 0.60,
    rimDir: [0.68, 0.72, -0.50],
    rimStrength: 0.72,
    rimCol: [0.80, 0.90, 1.0],
    rimPower: 2.5,
    rayStrength: 0.78,
    metalGain: 1.42,
    lanternColor: [1.28, 0.76, 0.34],
    flicker: 0.0,
  },
}

export const RELIGHT_MOOD_ORDER: readonly RelightMoodId[] = ['off', 'golden', 'candle', 'moon']

const VERT_SHADER_SRC = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  vec2 uvs[3] = vec2[3](vec2(0.0, 1.0), vec2(2.0, 1.0), vec2(0.0, -1.0));
  gl_Position = vec4(pos[gl_VertexID], 0.0, 1.0);
  vUv = uvs[gl_VertexID];
}
`

const FRAG_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uAlbedo;
uniform sampler2D uNormalMap;
uniform sampler2D uDepthMetalMap;

uniform vec4 uFlags;      // x=timeSec, y=hasMaps(0/1), z=aspect, w=bgMode(0..3)
uniform vec4 uSkyAmb;     // rgb=skyAmb, w=aoStrength
uniform vec4 uGndAmb;     // rgb=gndAmb, w=sssStrength
uniform vec4 uKeyDir;     // xyz=keyDir or candlePos, w=selfShadowStrength
uniform vec4 uKeyCol;     // rgb=keyCol, w=keyWrap
uniform vec4 uRimDir;     // xyz=rimDir, w=rimStrength
uniform vec4 uRimCol;     // rgb=rimCol, w=rimPower
uniform vec4 uVolMat;     // x=rayStrength, y=metalGain, z=0, w=0
uniform vec4 uLanternPos; // x=u, y=v, z=depthZ, w=strength
uniform vec4 uLanternCol; // rgb=lanternCol, w=falloffK

float vHash(vec2 p) {
  vec2 q = fract(p * vec2(0.1031, 0.1030));
  float h = q.x + q.y + dot(q, q.yx + 33.33);
  return fract(h * (q.x + q.y));
}

float vNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(vHash(i), vHash(i + vec2(1.0, 0.0)), u.x),
    mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.54;
  vec2 q = p;
  for (int i = 0; i < 3; i++) {
    v += amp * vNoise(q);
    q = q * 2.04 + vec2(13.7, 7.3);
    amp *= 0.48;
  }
  return v;
}

vec3 toLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 toSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 filmicShoulderLin(vec3 c) {
  vec3 x = max(c, vec3(0.0));
  vec3 excess = max(x - vec3(0.68), vec3(0.0));
  vec3 comp = vec3(0.68) + excess / (vec3(1.0) + excess * 2.4);
  return clamp(mix(x, comp, step(vec3(0.68), x)), vec3(0.0), vec3(1.0));
}

vec3 screenBlend(vec3 base, vec3 addCol) {
  vec3 b = clamp(base, 0.0, 1.0);
  vec3 c = clamp(addCol, 0.0, 1.0);
  return vec3(1.0) - (vec3(1.0) - b) * (vec3(1.0) - c);
}

vec3 decodeNorm(vec3 rgb) {
  vec3 n = rgb * 2.0 - vec3(1.0);
  float l = length(n);
  return l > 0.05 ? n / l : vec3(0.0, 0.0, 1.0);
}

// Rule 6: Smooth 6-tap weighted-average depth self-shadow (zero step-skipping ripple waves)
float marchSelfShadow(vec2 uv, float D, vec3 L3, float aspect) {
  vec2 dirUV = vec2(L3.x / max(0.5, aspect), -L3.y);
  float zSlope = max(L3.z, 0.18) * 1.45;
  float dists[6] = float[6](0.0045, 0.0095, 0.0165, 0.0255, 0.0370, 0.0520);
  float wts[6]   = float[6](0.24,   0.22,   0.19,   0.15,   0.12,   0.08);
  float occSum = 0.0;
  for (int s = 0; s < 6; s++) {
    float d = dists[s];
    vec2 p = uv + dirUV * d;
    if (p.x >= 0.002 && p.x <= 0.998 && p.y >= 0.002 && p.y <= 0.998) {
      float dHit = texture(uDepthMetalMap, p).r;
      float rayD = D + zSlope * d;
      float dz = dHit - rayD;
      float hitW = smoothstep(0.038, 0.135, dz) * smoothstep(0.30, 0.16, dz);
      occSum += hitW * wts[s];
    }
  }
  return 1.0 - clamp(occSum * 1.35, 0.0, 0.72);
}

void main() {
  vec2 uv = clamp(vUv, vec2(0.0), vec2(1.0));
  vec4 sc = texture(uAlbedo, uv);
  float bgMode = uFlags.w;
  if (bgMode < 0.5) {
    fragColor = sc;
    return;
  }

  float tSec = uFlags.x;
  bool hasMaps = uFlags.y > 0.5;
  float aspect = max(0.5, uFlags.z);
  float a = clamp(sc.a, 0.0, 1.0);
  if (a <= 0.002) {
    fragColor = vec4(0.0);
    return;
  }

  vec3 baseRgb = clamp(sc.rgb, vec3(0.0), vec3(1.0));
  vec3 baseLin = toLinear(baseRgb);
  float luma = dot(baseRgb, vec3(0.299, 0.587, 0.114));
  // Rule 4: Gate additive lighting by solidAlpha * lineProtect so ink outlines & AA edges never turn chalky!
  float lineProtect = smoothstep(0.06, 0.22, luma);
  float solidAlpha = smoothstep(0.12, 0.72, a);

  vec3 N_sharp = vec3(0.0, 0.0, 1.0);
  float D = 0.55;
  float metalRaw = 0.0;
  float skinFlag = 0.0;

  if (hasMaps) {
    N_sharp = decodeNorm(texture(uNormalMap, uv).rgb);
    vec4 dm = texture(uDepthMetalMap, uv);
    D = clamp(dm.r, 0.0, 1.0);
    metalRaw = clamp(dm.g, 0.0, 1.0);
    skinFlag = step(0.5, dm.b); // Rule 3: strict boolean skin flag
  } else {
    // $0 Procedural relief normal + gradient depth fallback (for Demo mode or before generating NB3 PBR maps)
    vec2 eps = vec2(0.0028 / aspect, 0.0028);
    float lR = dot(texture(uAlbedo, clamp(uv + vec2(eps.x, 0.0), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lL = dot(texture(uAlbedo, clamp(uv - vec2(eps.x, 0.0), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lU = dot(texture(uAlbedo, clamp(uv - vec2(0.0, eps.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    float lD = dot(texture(uAlbedo, clamp(uv + vec2(0.0, eps.y), 0.0, 1.0)).rgb, vec3(0.299, 0.587, 0.114));
    N_sharp = normalize(vec3((lL - lR) * 2.2, (lD - lU) * 2.2, 0.78));
    D = clamp(0.28 + 0.58 * uv.y + 0.12 * luma, 0.15, 0.95);
    float sat = max(max(baseRgb.r, baseRgb.g), baseRgb.b) - min(min(baseRgb.r, baseRgb.g), baseRgb.b);
    metalRaw = smoothstep(0.62, 0.88, luma) * smoothstep(0.10, 0.35, sat) * 0.65;
  }

  // Rule 2: Depth-aware bilateral normal pre-filter (3px cloth/env, 6px skin)
  vec3 N_use = N_sharp;
  if (hasMaps) {
    float filtPx = mix(0.0030, 0.0060, skinFlag);
    vec2 nr = vec2(filtPx / aspect, filtPx);
    vec2 offs[4] = vec2[4](vec2(nr.x, 0.0), vec2(-nr.x, 0.0), vec2(0.0, nr.y), vec2(0.0, -nr.y));
    float centerW = mix(0.46, 0.30, skinFlag);
    vec3 nSum = N_sharp * centerW;
    float wSum = centerW;
    for (int k = 0; k < 4; k++) {
      vec2 p = clamp(uv + offs[k], vec2(0.001), vec2(0.999));
      vec4 dmk = texture(uDepthMetalMap, p);
      float dw = smoothstep(0.08, 0.015, abs(dmk.r - D)) * smoothstep(0.45, 0.05, abs(step(0.5, dmk.b) - skinFlag));
      nSum += decodeNorm(texture(uNormalMap, p).rgb) * dw;
      wSum += dw;
    }
    vec3 nSmooth = normalize(nSum / max(0.001, wSum));
    N_use = normalize(mix(N_sharp, nSmooth, mix(0.55, 0.78, skinFlag)));
  }

  // Soft depth AO
  float ao = 1.0;
  if (hasMaps && uSkyAmb.w > 0.01) {
    vec2 aoDirs[8] = vec2[8](
      vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
      vec2(0.707, 0.707), vec2(-0.707, 0.707), vec2(0.707, -0.707), vec2(-0.707, -0.707)
    );
    float aoOcc = 0.0;
    for (int k = 0; k < 8; k++) {
      float rad = (k % 2 == 0) ? 0.008 : 0.015;
      vec2 p = clamp(uv + vec2(aoDirs[k].x / aspect, aoDirs[k].y) * rad, vec2(0.001), vec2(0.999));
      float dz = texture(uDepthMetalMap, p).r - D;
      aoOcc += smoothstep(0.048, 0.145, dz) * smoothstep(0.30, 0.16, dz);
    }
    ao = 1.0 - clamp((aoOcc * 0.125) * uSkyAmb.w * solidAlpha, 0.0, 0.28);
  }

  bool lanOn = uLanternPos.w > 0.005;
  bool isCandle = bgMode >= 1.5 && bgMode < 2.5;

  vec3 L_key = vec3(-0.7, 0.5, 0.5);
  float keyAtt = 1.0;
  if (isCandle) {
    vec3 cPos = lanOn ? uLanternPos.xyz : uKeyDir.xyz;
    vec2 dxy = (cPos.xy - uv) * vec2(aspect, 1.0);
    float dz = (cPos.z - D) * 0.48;
    vec3 toC = vec3(dxy.x, -dxy.y, dz);
    float d2 = dot(toC, toC);
    L_key = toC / sqrt(max(d2, 0.0008));
    keyAtt = 1.0 / (1.0 + d2 * 2.4);
  } else {
    L_key = normalize(uKeyDir.xyz);
    if (lanOn) {
      keyAtt = mix(1.0, 0.55, clamp(uLanternPos.w, 0.0, 1.0));
    }
  }

  float selfShad = 1.0;
  if (hasMaps && uKeyDir.w > 0.01) {
    float rawShad = marchSelfShadow(uv, D, L_key, aspect);
    selfShad = mix(1.0, rawShad, uKeyDir.w * mix(0.86, 0.50, skinFlag) * solidAlpha);
  }

  float hemi = N_use.y * 0.5 + 0.5;
  float oppBounce = max(dot(N_use, -L_key), 0.0) * 0.22;
  vec3 ambLin = (mix(uGndAmb.rgb, uSkyAmb.rgb, hemi) + uGndAmb.rgb * oppBounce) * ao;

  float ndotl = dot(N_use, L_key);
  float kw = uKeyCol.w;
  float clothDiff = smoothstep(-kw - 0.06, 0.56, ndotl) * mix(0.32, 1.0, selfShad);
  float skinDiff = smoothstep(-kw - 0.02, 0.54, ndotl) * mix(0.48, 1.0, selfShad);
  float diff = mix(clothDiff, skinDiff, skinFlag);

  // Rule 5: Warm skin SSS
  float termVal = ndotl * mix(0.65, 1.0, selfShad);
  float sssBand = exp(-pow((termVal - 0.06) / 0.24, 2.0)) * skinFlag * lineProtect * solidAlpha;
  vec3 sssHue = (bgMode >= 2.5) ? vec3(0.20, 0.08, 0.09) : vec3(0.30, 0.065, 0.015);
  vec3 sssLin = sssHue * sssBand * uGndAmb.w * keyAtt;

  vec3 totalIrrad = ambLin + uKeyCol.rgb * (diff * keyAtt) + sssLin;

  // Interactive Lantern Point Light
  vec3 lanSpecLin = vec3(0.0);
  if (lanOn && !isCandle) {
    vec2 dxy = (uLanternPos.xy - uv) * vec2(aspect, 1.0);
    float dz = (uLanternPos.z - D) * 0.48;
    vec3 toL = vec3(dxy.x, -dxy.y, dz);
    float d2 = dot(toL, toL);
    vec3 Ll = toL / sqrt(max(d2, 0.0008));
    float lAtt = uLanternPos.w / (1.0 + d2 * uLanternCol.w);
    float lShad = 1.0;
    if (hasMaps) {
      lShad = mix(1.0, marchSelfShadow(uv, D, Ll, aspect), 0.60 * solidAlpha);
    }
    float lDiff = smoothstep(-0.20, 0.54, dot(N_use, Ll)) * mix(0.30, 1.0, lShad);
    totalIrrad += uLanternCol.rgb * (lDiff * lAtt);
    vec3 Hl = normalize(Ll + vec3(0.0, 0.0, 1.0));
    float mMaskL = smoothstep(0.62, 0.90, metalRaw) * (1.0 - skinFlag) * solidAlpha;
    float spL = (pow(max(dot(N_sharp, Hl), 0.0), 48.0) * 1.35 + pow(max(dot(N_sharp, Hl), 0.0), 14.0) * 0.22) * mMaskL * lAtt * lShad * uVolMat.y;
    lanSpecLin = mix(baseLin, uLanternCol.rgb, 0.45) * spL;
  }

  vec3 litLin = baseLin * totalIrrad;

  // Metallic dual-lobe specular + subtle cloth velvet sheen
  float metalMask = smoothstep(0.62, 0.90, metalRaw) * (1.0 - skinFlag) * solidAlpha;
  vec3 H = normalize(L_key + vec3(0.0, 0.0, 1.0));
  float ndoth = max(dot(N_sharp, H), 0.0);
  vec3 specLin = lanSpecLin;
  if (metalMask > 0.01) {
    float mSpec = (pow(ndoth, 52.0) * 1.55 + pow(ndoth, 14.0) * 0.26) * metalMask * selfShad * keyAtt * uVolMat.y;
    specLin += mix(baseLin, uKeyCol.rgb, 0.45) * mSpec;
  }
  litLin += specLin * lineProtect;

  // Rule 4: Pure 3D Fresnel backlit rim ONLY
  float rimStr = uRimDir.w;
  if (rimStr > 0.005) {
    vec3 L_rim = normalize(uRimDir.xyz);
    float fres = pow(1.0 - clamp(N_use.z, 0.0, 1.0), uRimCol.w + 0.5);
    float nxyL = length(N_use.xy);
    float lxyL = length(L_rim.xy);
    float rimAlign = (nxyL > 0.08 && lxyL > 0.04)
      ? smoothstep(0.12, 0.84, dot(N_use.xy / nxyL, L_rim.xy / lxyL))
      : 0.0;
    float rimBand = fres * mix(0.85, 0.35, skinFlag) * solidAlpha;
    vec3 rimTintLin = mix(vec3(1.0), toLinear(uRimCol.rgb), 0.60);
    litLin += rimTintLin * rimBand * rimAlign * rimStr * lineProtect * (0.28 + 0.72 * baseLin);
  }

  vec3 outSrgb = toSrgb(filmicShoulderLin(litLin));

  // Rule 6: Dither-free parallel diagonal volumetric atmospheric shafts (Golden sunlight / Moon cloud-break)
  float rayStr = uVolMat.x;
  if (rayStr > 0.01) {
    float shaftAxis = (bgMode < 1.5)
      ? dot(uv * vec2(aspect, 1.0), vec2(0.68, -0.73))
      : dot(uv * vec2(aspect, 1.0), vec2(0.62, 0.78));
    float b1 = fbm3(vec2(shaftAxis * 3.1 - tSec * 0.022, 1.7));
    float b2 = fbm3(vec2(shaftAxis * 6.2 - tSec * 0.015, 5.1));
    float shaft = smoothstep(0.32, 0.78, b1 * 0.65 + b2 * 0.35);
    float reach = (bgMode < 1.5)
      ? smoothstep(1.35, 0.08, uv.x * 0.88 + uv.y * 0.42)
      : smoothstep(1.30, 0.05, uv.y * 0.82 + (1.0 - uv.x) * 0.52);
    float depthFade = mix(0.35, 1.0, smoothstep(0.15, 0.78, 1.0 - D * 0.5));
    float beam = shaft * reach * depthFade * rayStr * 0.24;
    outSrgb = screenBlend(outSrgb, uRimCol.rgb * beam);
  }

  // Soft radial lantern glow bloom
  if (lanOn) {
    float ld = length((uLanternPos.xy - uv) * vec2(aspect, 1.0));
    outSrgb = screenBlend(outSrgb, uLanternCol.rgb * exp(-ld * 5.2) * uLanternPos.w * 0.14);
  }

  fragColor = vec4(clamp(outSrgb, 0.0, 1.0), a);
}
`

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error('WebGL2 createShader failed')
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'unknown'
    gl.deleteShader(sh)
    throw new Error(`WebGL2 shader compile failed: ${info}`)
  }
  return sh
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture()
  if (!tex) throw new Error('WebGL2 createTexture failed')
  gl.bindTexture(gl.TEXTURE_2D, tex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([128, 128, 255, 255])
  )
  return tex
}

export interface RelightRenderParams {
  mood: RelightMoodId
  lanternOn: boolean
  lanternX: number
  lanternY: number
  timeSec: number
  hasMaps: boolean
}

export class Relight2DRenderer {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private vao: WebGLVertexArrayObject | null
  private texAlbedo: WebGLTexture
  private texNormal: WebGLTexture
  private texDepthMetal: WebGLTexture
  private uniforms: Record<string, WebGLUniformLocation | null>

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      preserveDrawingBuffer: false,
    })
    if (!gl) {
      throw new Error('WebGL2 context unavailable')
    }
    this.gl = gl
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER_SRC)
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER_SRC)
    const prog = gl.createProgram()
    if (!prog) throw new Error('WebGL2 createProgram failed')
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(prog) || 'unknown'
      gl.deleteProgram(prog)
      throw new Error(`WebGL2 link failed: ${info}`)
    }
    this.program = prog
    this.vao = gl.createVertexArray()
    this.texAlbedo = createTexture(gl)
    this.texNormal = createTexture(gl)
    this.texDepthMetal = createTexture(gl)

    const names = [
      'uAlbedo',
      'uNormalMap',
      'uDepthMetalMap',
      'uFlags',
      'uSkyAmb',
      'uGndAmb',
      'uKeyDir',
      'uKeyCol',
      'uRimDir',
      'uRimCol',
      'uVolMat',
      'uLanternPos',
      'uLanternCol',
    ]
    this.uniforms = {}
    for (const n of names) {
      this.uniforms[n] = gl.getUniformLocation(prog, n)
    }
  }

  uploadMaps(normalImg: TexImageSource | null, depthMetalImg: TexImageSource | null): void {
    const gl = this.gl
    if (normalImg) {
      gl.bindTexture(gl.TEXTURE_2D, this.texNormal)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, normalImg)
    }
    if (depthMetalImg) {
      gl.bindTexture(gl.TEXTURE_2D, this.texDepthMetal)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, depthMetalImg)
    }
  }

  render(source: TexImageSource, width: number, height: number, params: RelightRenderParams): void {
    const gl = this.gl
    const canvas = gl.canvas as HTMLCanvasElement
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.useProgram(this.program)
    if (this.vao) gl.bindVertexArray(this.vao)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.texAlbedo)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.uniform1i(this.uniforms.uAlbedo, 0)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.texNormal)
    gl.uniform1i(this.uniforms.uNormalMap, 1)

    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.texDepthMetal)
    gl.uniform1i(this.uniforms.uDepthMetalMap, 2)

    const preset = RELIGHT_MOOD_PRESETS[params.mood] || RELIGHT_MOOD_PRESETS.off
    const t = params.timeSec
    const flicker =
      preset.flicker > 0
        ? 1.0 + 0.055 * Math.sin(t * 3.8) + 0.028 * Math.sin(t * 7.1 + 1.2)
        : 1.0
    const keyDirX =
      preset.flicker > 0 ? preset.keyDir[0] + 0.015 * Math.sin(t * 2.1) : preset.keyDir[0]
    const keyDirY =
      preset.flicker > 0 ? preset.keyDir[1] + 0.012 * Math.cos(t * 2.7) : preset.keyDir[1]

    gl.uniform4f(
      this.uniforms.uFlags,
      t,
      params.hasMaps ? 1.0 : 0.0,
      width / Math.max(1, height),
      preset.bgMode
    )
    gl.uniform4f(
      this.uniforms.uSkyAmb,
      preset.skyAmb[0],
      preset.skyAmb[1],
      preset.skyAmb[2],
      preset.aoStrength
    )
    gl.uniform4f(
      this.uniforms.uGndAmb,
      preset.gndAmb[0],
      preset.gndAmb[1],
      preset.gndAmb[2],
      preset.sssStrength
    )
    gl.uniform4f(
      this.uniforms.uKeyDir,
      keyDirX,
      keyDirY,
      preset.keyDir[2],
      preset.selfShadowStrength
    )
    gl.uniform4f(
      this.uniforms.uKeyCol,
      preset.keyCol[0] * flicker,
      preset.keyCol[1] * flicker,
      preset.keyCol[2] * (0.97 + 0.03 * flicker),
      preset.keyWrap
    )
    gl.uniform4f(
      this.uniforms.uRimDir,
      preset.rimDir[0],
      preset.rimDir[1],
      preset.rimDir[2],
      preset.rimStrength
    )
    gl.uniform4f(
      this.uniforms.uRimCol,
      preset.rimCol[0],
      preset.rimCol[1],
      preset.rimCol[2],
      preset.rimPower
    )
    gl.uniform4f(this.uniforms.uVolMat, preset.rayStrength, preset.metalGain, 0, 0)
    gl.uniform4f(
      this.uniforms.uLanternPos,
      params.lanternX,
      params.lanternY,
      1.15,
      params.lanternOn ? 1.75 : 0.0
    )
    gl.uniform4f(
      this.uniforms.uLanternCol,
      preset.lanternColor[0],
      preset.lanternColor[1],
      preset.lanternColor[2],
      3.0
    )

    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    const gl = this.gl
    gl.deleteTexture(this.texAlbedo)
    gl.deleteTexture(this.texNormal)
    gl.deleteTexture(this.texDepthMetal)
    if (this.vao) gl.deleteVertexArray(this.vao)
    gl.deleteProgram(this.program)
  }
}

/**
 * Generate a ready-to-drop Godot 4 `canvas_item` `.gdshader` implementing the exact 2-texture
 * PixelForge HD-2D PBR relighting pipeline (normals.png + packed depth_metal.png).
 */
export function buildGodot4Relight2DShader(): string {
  return `shader_type canvas_item;
// PixelForge Studio HD-2D Real-Time PBR Relighting Shader (Godot 4.x)
// Attach normals.png to normal_map and packed depth_metal.png (R=depth, G=metalness, B=skinFlag 0/1) to depth_metal_map.

uniform sampler2D normal_map : hint_normal;
uniform sampler2D depth_metal_map : hint_default_black;
uniform bool use_pbr_maps = true;

uniform vec3 sky_ambient : source_color = vec3(0.22, 0.26, 0.38);
uniform vec3 ground_ambient : source_color = vec3(0.22, 0.16, 0.13);
uniform vec3 key_light_dir = vec3(-0.82, 0.44, 0.38);
uniform vec3 key_light_color : source_color = vec3(1.12, 0.80, 0.46);
uniform float key_wrap : hint_range(0.0, 0.5) = 0.20;
uniform float self_shadow_strength : hint_range(0.0, 1.0) = 0.68;

uniform vec3 rim_light_dir = vec3(-0.52, 0.88, -0.45);
uniform vec3 rim_light_color : source_color = vec3(1.0, 0.84, 0.48);
uniform float rim_strength : hint_range(0.0, 1.5) = 0.74;
uniform float rim_power : hint_range(1.0, 6.0) = 2.5;
uniform float metal_gain : hint_range(0.0, 2.5) = 1.38;

uniform bool lantern_enabled = false;
uniform vec2 lantern_uv = vec2(0.5, 0.45);
uniform vec3 lantern_color : source_color = vec3(1.28, 0.76, 0.34);
uniform float lantern_strength : hint_range(0.0, 3.0) = 1.75;

vec3 decode_norm(vec3 rgb) {
\tvec3 n = rgb * 2.0 - vec3(1.0);
\tfloat l = length(n);
\treturn l > 0.05 ? n / l : vec3(0.0, 0.0, 1.0);
}

float march_self_shadow(vec2 uv, float depth_val, vec3 light_dir) {
\tvec2 dir_uv = vec2(light_dir.x, -light_dir.y);
\tfloat z_slope = max(light_dir.z, 0.18) * 1.45;
\tfloat dists[6] = float[](0.0045, 0.0095, 0.0165, 0.0255, 0.0370, 0.0520);
\tfloat wts[6]   = float[](0.24,   0.22,   0.19,   0.15,   0.12,   0.08);
\tfloat occ = 0.0;
\tfor (int i = 0; i < 6; i++) {
\t\tvec2 p = clamp(uv + dir_uv * dists[i], vec2(0.002), vec2(0.998));
\t\tfloat dz = texture(depth_metal_map, p).r - (depth_val + z_slope * dists[i]);
\t\tocc += smoothstep(0.038, 0.135, dz) * smoothstep(0.30, 0.16, dz) * wts[i];
\t}
\treturn 1.0 - clamp(occ * 1.35, 0.0, 0.72);
}

vec3 filmic_shoulder(vec3 c) {
\tvec3 x = max(c, vec3(0.0));
\tvec3 ex = max(x - vec3(0.68), vec3(0.0));
\tvec3 comp = vec3(0.68) + ex / (vec3(1.0) + ex * 2.4);
\treturn clamp(mix(x, comp, step(vec3(0.68), x)), vec3(0.0), vec3(1.0));
}

void fragment() {
\tvec4 sc = texture(TEXTURE, UV);
\tif (sc.a <= 0.002) {
\t\tCOLOR = vec4(0.0);
\t} else {
\t\tvec3 base_lin = pow(max(sc.rgb, vec3(0.0)), vec3(2.2));
\t\tfloat luma = dot(sc.rgb, vec3(0.299, 0.587, 0.114));
\t\tfloat line_protect = smoothstep(0.06, 0.22, luma);
\t\tfloat solid_alpha = smoothstep(0.12, 0.72, sc.a);

\t\tvec3 n_sharp = use_pbr_maps ? decode_norm(texture(normal_map, UV).rgb) : vec3(0.0, 0.0, 1.0);
\t\tvec4 dm = use_pbr_maps ? texture(depth_metal_map, UV) : vec4(0.55, 0.0, 0.0, 1.0);
\t\tfloat depth_val = dm.r;
\t\tfloat metal_raw = dm.g;
\t\tfloat skin_flag = step(0.5, dm.b);

\t\tvec3 l_key = normalize(key_light_dir);
\t\tfloat self_shad = use_pbr_maps
\t\t\t? mix(1.0, march_self_shadow(UV, depth_val, l_key), self_shadow_strength * solid_alpha)
\t\t\t: 1.0;

\t\tfloat hemi = n_sharp.y * 0.5 + 0.5;
\t\tvec3 amb_lin = mix(ground_ambient, sky_ambient, hemi);
\t\tfloat ndotl = dot(n_sharp, l_key);
\t\tfloat diff = smoothstep(-key_wrap - 0.06, 0.56, ndotl) * mix(0.32, 1.0, self_shad);
\t\tvec3 irrad = amb_lin + key_light_color * diff;

\t\tif (lantern_enabled) {
\t\t\tvec2 dxy = lantern_uv - UV;
\t\t\tvec3 to_l = vec3(dxy.x, -dxy.y, (1.15 - depth_val) * 0.48);
\t\t\tfloat d2 = dot(to_l, to_l);
\t\t\tvec3 ll = to_l / sqrt(max(d2, 0.0008));
\t\t\tfloat att = lantern_strength / (1.0 + d2 * 3.0);
\t\t\tirrad += lantern_color * (smoothstep(-0.20, 0.54, dot(n_sharp, ll)) * att);
\t\t}

\t\tvec3 lit = base_lin * irrad;
\t\tfloat metal_mask = smoothstep(0.62, 0.90, metal_raw) * (1.0 - skin_flag) * solid_alpha;
\t\tvec3 h_vec = normalize(l_key + vec3(0.0, 0.0, 1.0));
\t\tfloat ndoth = max(dot(n_sharp, h_vec), 0.0);
\t\tlit += mix(base_lin, key_light_color, 0.45) * (pow(ndoth, 52.0) * 1.55 * metal_mask * self_shad * metal_gain) * line_protect;

\t\tvec3 l_rim = normalize(rim_light_dir);
\t\tfloat fres = pow(1.0 - clamp(n_sharp.z, 0.0, 1.0), rim_power + 0.5);
\t\tfloat align = smoothstep(0.12, 0.84, dot(normalize(n_sharp.xy + vec2(1e-4)), normalize(l_rim.xy + vec2(1e-4))));
\t\tlit += pow(max(rim_light_color, vec3(0.0)), vec3(2.2)) * fres * align * rim_strength * solid_alpha * line_protect * (0.28 + 0.72 * base_lin);

\t\tCOLOR = vec4(pow(filmic_shoulder(lit), vec3(1.0 / 2.2)), sc.a);
\t}
}
`
}

/**
 * Generate a Unity URP 2D Sprite Shader HLSL file matching PixelForge Studio's 2-texture PBR pack.
 */
export function buildUnityUrpRelight2DShader(): string {
  return `Shader "PixelForge/HD2DRelight2D"
{
    Properties
    {
        _MainTex ("Albedo Sprite", 2D) = "white" {}
        _NormalMap ("Tangent Normal Map", 2D) = "bump" {}
        _DepthMetalMap ("Depth(R) Metal(G) SkinFlag(B)", 2D) = "gray" {}
        _SkyAmbient ("Sky Ambient", Color) = (0.22, 0.26, 0.38, 1)
        _GroundAmbient ("Ground Ambient", Color) = (0.22, 0.16, 0.13, 1)
        _KeyDir ("Key Light Direction", Vector) = (-0.82, 0.44, 0.38, 0.68)
        _KeyColor ("Key Light Color", Color) = (1.12, 0.80, 0.46, 0.20)
        _RimDir ("Rim Light Direction", Vector) = (-0.52, 0.88, -0.45, 0.74)
        _RimColor ("Rim Light Color", Color) = (1.0, 0.84, 0.48, 2.5)
        _MetalGain ("Metal Specular Gain", Range(0, 2.5)) = 1.38
        _LanternPos ("Lantern UV (xy) Depth (z) Strength (w)", Vector) = (0.5, 0.45, 1.15, 0.0)
        _LanternColor ("Lantern Color", Color) = (1.28, 0.76, 0.34, 3.0)
    }
    SubShader
    {
        Tags { "Queue"="Transparent" "RenderType"="Transparent" "RenderPipeline"="UniversalPipeline" }
        Blend SrcAlpha OneMinusSrcAlpha
        Cull Off
        ZWrite Off

        Pass
        {
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"

            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; float4 color : COLOR; };
            struct Varyings   { float4 positionHCS : SV_POSITION; float2 uv : TEXCOORD0; float4 color : COLOR; };

            TEXTURE2D(_MainTex);       SAMPLER(sampler_MainTex);
            TEXTURE2D(_NormalMap);     SAMPLER(sampler_NormalMap);
            TEXTURE2D(_DepthMetalMap); SAMPLER(sampler_DepthMetalMap);

            float4 _SkyAmbient, _GroundAmbient, _KeyDir, _KeyColor, _RimDir, _RimColor, _LanternPos, _LanternColor;
            float _MetalGain;

            Varyings vert(Attributes IN)
            {
                Varyings OUT;
                OUT.positionHCS = TransformObjectToHClip(IN.positionOS.xyz);
                OUT.uv = IN.uv;
                OUT.color = IN.color;
                return OUT;
            }

            float MarchSelfShadow(float2 uv, float depthVal, float3 lightDir)
            {
                float2 dirUV = float2(lightDir.x, -lightDir.y);
                float zSlope = max(lightDir.z, 0.18) * 1.45;
                static const float dists[6] = { 0.0045, 0.0095, 0.0165, 0.0255, 0.0370, 0.0520 };
                static const float wts[6]   = { 0.24,   0.22,   0.19,   0.15,   0.12,   0.08 };
                float occ = 0.0;
                [unroll]
                for (int i = 0; i < 6; i++)
                {
                    float2 p = clamp(uv + dirUV * dists[i], 0.002, 0.998);
                    float dz = SAMPLE_TEXTURE2D(_DepthMetalMap, sampler_DepthMetalMap, p).r - (depthVal + zSlope * dists[i]);
                    occ += smoothstep(0.038, 0.135, dz) * smoothstep(0.30, 0.16, dz) * wts[i];
                }
                return 1.0 - saturate(occ * 1.35 * 0.72);
            }

            half4 frag(Varyings IN) : SV_Target
            {
                half4 sc = SAMPLE_TEXTURE2D(_MainTex, sampler_MainTex, IN.uv) * IN.color;
                if (sc.a <= 0.002) return half4(0, 0, 0, 0);

                float3 baseLin = pow(max(sc.rgb, 0.0), 2.2);
                float luma = dot(sc.rgb, float3(0.299, 0.587, 0.114));
                float lineProtect = smoothstep(0.06, 0.22, luma);
                float solidAlpha = smoothstep(0.12, 0.72, sc.a);

                float3 nRaw = SAMPLE_TEXTURE2D(_NormalMap, sampler_NormalMap, IN.uv).rgb * 2.0 - 1.0;
                float3 N = length(nRaw) > 0.05 ? normalize(nRaw) : float3(0, 0, 1);
                float4 dm = SAMPLE_TEXTURE2D(_DepthMetalMap, sampler_DepthMetalMap, IN.uv);
                float D = dm.r;
                float metalRaw = dm.g;
                float skinFlag = step(0.5, dm.b);

                float3 L = normalize(_KeyDir.xyz);
                float selfShad = lerp(1.0, MarchSelfShadow(IN.uv, D, L), _KeyDir.w * solidAlpha);
                float3 ambLin = lerp(_GroundAmbient.rgb, _SkyAmbient.rgb, N.y * 0.5 + 0.5);
                float diff = smoothstep(-_KeyColor.w - 0.06, 0.56, dot(N, L)) * lerp(0.32, 1.0, selfShad);
                float3 irrad = ambLin + _KeyColor.rgb * diff;

                if (_LanternPos.w > 0.005)
                {
                    float2 dxy = _LanternPos.xy - IN.uv;
                    float3 toL = float3(dxy.x, -dxy.y, (_LanternPos.z - D) * 0.48);
                    float d2 = dot(toL, toL);
                    float3 Ll = toL / sqrt(max(d2, 0.0008));
                    irrad += _LanternColor.rgb * (smoothstep(-0.20, 0.54, dot(N, Ll)) * (_LanternPos.w / (1.0 + d2 * _LanternColor.w)));
                }

                float3 lit = baseLin * irrad;
                float metalMask = smoothstep(0.62, 0.90, metalRaw) * (1.0 - skinFlag) * solidAlpha;
                float3 H = normalize(L + float3(0, 0, 1));
                lit += lerp(baseLin, _KeyColor.rgb, 0.45) * (pow(max(dot(N, H), 0.0), 52.0) * 1.55 * metalMask * selfShad * _MetalGain) * lineProtect;

                float3 Lrim = normalize(_RimDir.xyz);
                float fres = pow(1.0 - saturate(N.z), _RimColor.w + 0.5);
                float align = smoothstep(0.12, 0.84, dot(normalize(N.xy + 1e-4), normalize(Lrim.xy + 1e-4)));
                lit += pow(max(_RimColor.rgb, 0.0), 2.2) * fres * align * _RimDir.w * solidAlpha * lineProtect * (0.28 + 0.72 * baseLin);

                float3 ex = max(lit - 0.68, 0.0);
                float3 tone = saturate(lit > 0.68 ? 0.68 + ex / (1.0 + ex * 2.4) : lit);
                return half4(pow(tone, 1.0 / 2.2), sc.a);
            }
            ENDHLSL
        }
    }
}
`
}
