/**
 * Phase 6: Pure Engine-Grade Unified Color Grading & 3D LUT Generator
 * Zero DOM dependencies so every math step, pixel pass, `.cube` 3D LUT file,
 * Godot 4 `.gdshader`, and Unity URP grading profile is 100% deterministic & Vitest-verified.
 */

import {
  COLOR_GRADE_PRESETS,
  DEFAULT_COLOR_GRADE_CONFIG,
  type ColorGradeConfig,
  type ColorGradePresetId,
} from '@shared/types'

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function parseHexToNormRgb(hex: string): [number, number, number] {
  const cleaned = hex.replace(/^#/, '').trim()
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return [0.5, 0.5, 0.5]
  const n = parseInt(cleaned, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function getColorGradePresetConfig(
  presetId: Exclude<ColorGradePresetId, 'custom'>
): ColorGradeConfig {
  const found = COLOR_GRADE_PRESETS.find((p) => p.id === presetId)
  return found ? { ...found.config } : { ...DEFAULT_COLOR_GRADE_CONFIG }
}

/**
 * Pure deterministic RGB color-grading transform in normalized [0..1] space.
 * Applies: exposure -> temperature/tint -> contrast around 0.5 pivot ->
 * luma-preserving saturation -> shadow/highlight split-toning.
 */
export function gradeRgbNorm(
  rIn: number,
  gIn: number,
  bIn: number,
  cfg: ColorGradeConfig,
  options?: { applySceneRecession?: boolean }
): [number, number, number] {
  let r = clamp01(rIn)
  let g = clamp01(gIn)
  let b = clamp01(bIn)

  if (options?.applySceneRecession && cfg.sceneRecession > 0) {
    const rec = clamp01(cfg.sceneRecession / 100)
    const luma0 = 0.2126 * r + 0.7152 * g + 0.0722 * b
    // Softly calm background saturation & extreme highlights so foreground characters/UI pop
    const satKeep = 1 - rec * 0.28
    r = luma0 + (r - luma0) * satKeep
    g = luma0 + (g - luma0) * satKeep
    b = luma0 + (b - luma0) * satKeep
    const contrastKeep = 1 - rec * 0.16
    r = 0.44 + (r - 0.44) * contrastKeep
    g = 0.44 + (g - 0.44) * contrastKeep
    b = 0.44 + (b - 0.44) * contrastKeep
  }

  if (!cfg.enabled) {
    return [clamp01(r), clamp01(g), clamp01(b)]
  }

  // 1. Exposure gain (+/- 0.7 stops)
  const expMul = Math.pow(2, (cfg.exposure / 50) * 0.65)
  r *= expMul
  g *= expMul
  b *= expMul

  // 2. Color temperature (warm R / cool B) & green-magenta tint
  const temp = cfg.temperature / 100
  const tint = cfg.tint / 100
  r += temp * 0.11 + tint * 0.04
  g -= tint * 0.07
  b -= temp * 0.11 - tint * 0.04

  // 3. Contrast around mid-gray pivot
  const contrastFactor = 1 + (cfg.contrast / 100) * 0.65
  r = (r - 0.5) * contrastFactor + 0.5
  g = (g - 0.5) * contrastFactor + 0.5
  b = (b - 0.5) * contrastFactor + 0.5

  // 4. Luma-preserving saturation
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const satFactor = Math.max(0, 1 + cfg.saturation / 100)
  r = luma + (r - luma) * satFactor
  g = luma + (g - luma) * satFactor
  b = luma + (b - luma) * satFactor

  // 5. Shadow & highlight split-toning
  const clampedLuma = clamp01(luma)
  if (cfg.shadowTintStrength > 0) {
    const [sr, sg, sb] = parseHexToNormRgb(cfg.shadowTintHex)
    const w = Math.pow(1 - clampedLuma, 1.8) * (cfg.shadowTintStrength / 100) * 0.55
    r = r * (1 - w) + sr * w
    g = g * (1 - w) + sg * w
    b = b * (1 - w) + sb * w
  }
  if (cfg.highlightTintStrength > 0) {
    const [hr, hg, hb] = parseHexToNormRgb(cfg.highlightTintHex)
    const w = Math.pow(clampedLuma, 1.8) * (cfg.highlightTintStrength / 100) * 0.45
    r = r * (1 - w) + hr * w
    g = g * (1 - w) + hg * w
    b = b * (1 - w) + hb * w
  }

  return [clamp01(r), clamp01(g), clamp01(b)]
}

/**
 * Applies deterministic ColorGradeConfig to an RGBA byte buffer (returns a new Uint8ClampedArray),
 * leaving alpha channels strictly untouched so transparent sprites stay pixel-clean.
 */
export function applyColorGradeToRgbaBuffer(
  rgba: Uint8ClampedArray,
  cfg: ColorGradeConfig,
  options?: { applySceneRecession?: boolean }
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]
    if (a === 0) {
      out[i] = 0
      out[i + 1] = 0
      out[i + 2] = 0
      out[i + 3] = 0
      continue
    }
    const [nr, ng, nb] = gradeRgbNorm(
      rgba[i] / 255,
      rgba[i + 1] / 255,
      rgba[i + 2] / 255,
      cfg,
      options
    )
    out[i] = Math.round(nr * 255)
    out[i + 1] = Math.round(ng * 255)
    out[i + 2] = Math.round(nb * 255)
    out[i + 3] = a
  }
  return out
}

/**
 * Generates an industry-standard Adobe/Godot/Unity/Unreal `.cube` 3D LUT file.
 * Standard `.cube` order: Red varies fastest, Green middle, Blue slowest (`size^3` entries).
 */
export function buildColorGradeCubeLutText(
  cfg: ColorGradeConfig,
  size = 17,
  title = 'PixelForge_Game_LUT'
): string {
  const safeSize = Math.max(2, Math.min(33, Math.round(size)))
  const safeTitle = title.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim() || 'PixelForge_Game_LUT'
  const lines: string[] = [
    `# Generated by PixelForge Studio — Unified Game Color Grading LUT`,
    `TITLE "${safeTitle}"`,
    `DOMAIN_MIN 0.0 0.0 0.0`,
    `DOMAIN_MAX 1.0 1.0 1.0`,
    `LUT_3D_SIZE ${safeSize}`,
    '',
  ]

  const denom = safeSize - 1
  for (let bi = 0; bi < safeSize; bi++) {
    const b = bi / denom
    for (let gi = 0; gi < safeSize; gi++) {
      const g = gi / denom
      for (let ri = 0; ri < safeSize; ri++) {
        const r = ri / denom
        const [or, og, ob] = gradeRgbNorm(r, g, b, cfg)
        lines.push(`${or.toFixed(6)} ${og.toFixed(6)} ${ob.toFixed(6)}`)
      }
    }
  }
  return `${lines.join('\n')}\n`
}

/**
 * Generates a drop-in Godot 4 `canvas_item` full-screen post-processing `.gdshader`
 * matching the exact PixelForge Studio ColorGradeConfig math + vignette.
 */
export function buildGodot4ColorGradeShader(cfg: ColorGradeConfig): string {
  const [sr, sg, sb] = parseHexToNormRgb(cfg.shadowTintHex)
  const [hr, hg, hb] = parseHexToNormRgb(cfg.highlightTintHex)
  return `shader_type canvas_item;

// PixelForge Studio — Unified Game Color Grading Shader (Godot 4)
// Attach to a full-screen ColorRect inside a top-level CanvasLayer.
uniform sampler2D screen_texture : hint_screen_texture, repeat_disable, filter_linear;

uniform bool grade_enabled = ${cfg.enabled ? 'true' : 'false'};
uniform float exposure = ${(cfg.exposure / 50).toFixed(4)};
uniform float temperature = ${(cfg.temperature / 100).toFixed(4)};
uniform float tint = ${(cfg.tint / 100).toFixed(4)};
uniform float contrast = ${(cfg.contrast / 100).toFixed(4)};
uniform float saturation = ${(cfg.saturation / 100).toFixed(4)};
uniform vec3 shadow_tint = vec3(${sr.toFixed(4)}, ${sg.toFixed(4)}, ${sb.toFixed(4)});
uniform float shadow_strength = ${(cfg.shadowTintStrength / 100).toFixed(4)};
uniform vec3 highlight_tint = vec3(${hr.toFixed(4)}, ${hg.toFixed(4)}, ${hb.toFixed(4)});
uniform float highlight_strength = ${(cfg.highlightTintStrength / 100).toFixed(4)};
uniform float vignette_strength = ${(cfg.vignette / 100).toFixed(4)};

void fragment() {
\tvec4 src = texture(screen_texture, SCREEN_UV);
\tvec3 col = src.rgb;

\tif (grade_enabled) {
\t\tcol *= pow(2.0, exposure * 0.65);
\t\tcol.r += temperature * 0.11 + tint * 0.04;
\t\tcol.g -= tint * 0.07;
\t\tcol.b -= temperature * 0.11 - tint * 0.04;
\t\tcol = (col - 0.5) * (1.0 + contrast * 0.65) + 0.5;
\t\tfloat luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
\t\tcol = mix(vec3(luma), col, max(0.0, 1.0 + saturation));
\t\tfloat cl = clamp(luma, 0.0, 1.0);
\t\tcol = mix(col, shadow_tint, pow(1.0 - cl, 1.8) * shadow_strength * 0.55);
\t\tcol = mix(col, highlight_tint, pow(cl, 1.8) * highlight_strength * 0.45);
\t\tvec2 uv_centered = SCREEN_UV * 2.0 - 1.0;
\t\tfloat vig = clamp(1.0 - dot(uv_centered, uv_centered) * vignette_strength * 0.42, 0.25, 1.0);
\t\tcol *= vig;
\t}

\tCOLOR = vec4(clamp(col, 0.0, 1.0), src.a);
}
`
}

/**
 * Generates a ready-to-import Unity URP Volume Color Adjustments + Split Toning profile JSON.
 */
export function buildUnityUrpGradingJson(cfg: ColorGradeConfig, lutFileName: string) {
  return {
    generator: 'PixelForge Studio',
    format: 'unity_urp_color_grading_v1',
    enabled: cfg.enabled,
    presetId: cfg.presetId,
    recommendedLutFile: lutFileName,
    colorAdjustments: {
      postExposure: Number(((cfg.exposure / 50) * 0.65).toFixed(3)),
      contrast: Math.round(cfg.contrast * 0.65),
      saturation: Math.round(cfg.saturation),
    },
    whiteBalance: {
      temperature: Math.round(cfg.temperature),
      tint: Math.round(cfg.tint),
    },
    splitToning: {
      shadowsHex: cfg.shadowTintHex,
      shadowsStrength: Number((cfg.shadowTintStrength / 100).toFixed(2)),
      highlightsHex: cfg.highlightTintHex,
      highlightsStrength: Number((cfg.highlightTintStrength / 100).toFixed(2)),
    },
    vignette: {
      intensity: Number(((cfg.vignette / 100) * 0.45).toFixed(3)),
    },
    sceneLayerHint: {
      recommendedBackgroundRecession: Number((cfg.sceneRecession / 100).toFixed(2)),
    },
  }
}

/**
 * Fast GPU CSS filter approximation for live interactive DOM/Canvas overlay previews
 * (paired with an optional split-tone SVG/gradient tint veil & vignette overlay).
 */
export function buildCssFilterFromGrade(cfg: ColorGradeConfig): string {
  if (!cfg.enabled) return 'none'
  const brightness = Math.max(0.55, Math.min(1.5, Math.pow(2, (cfg.exposure / 50) * 0.55)))
  const contrast = Math.max(0.5, Math.min(1.8, 1 + (cfg.contrast / 100) * 0.55))
  const saturate = Math.max(0.1, Math.min(2.1, 1 + cfg.saturation / 100))
  const sepia = cfg.temperature > 0 ? Math.min(0.32, (cfg.temperature / 100) * 0.28) : 0
  const hueRot =
    cfg.temperature < 0
      ? Math.round((cfg.temperature / 100) * 18) + Math.round((cfg.tint / 100) * 8)
      : Math.round((cfg.tint / 100) * 8)

  const parts = [
    `brightness(${brightness.toFixed(3)})`,
    `contrast(${contrast.toFixed(3)})`,
    `saturate(${saturate.toFixed(3)})`,
  ]
  if (sepia > 0.005) parts.push(`sepia(${sepia.toFixed(3)})`)
  if (Math.abs(hueRot) >= 1) parts.push(`hue-rotate(${hueRot}deg)`)
  return parts.join(' ')
}

export function buildSceneRecessionCssFilter(cfg: ColorGradeConfig): string {
  if (cfg.sceneRecession <= 0) return 'none'
  const rec = clamp01(cfg.sceneRecession / 100)
  const sat = (1 - rec * 0.28).toFixed(3)
  const con = (1 - rec * 0.14).toFixed(3)
  const bri = (1 - rec * 0.06).toFixed(3)
  return `saturate(${sat}) contrast(${con}) brightness(${bri})`
}
