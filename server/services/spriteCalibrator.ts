import { PNG } from 'pngjs'
import {
  DIRECTIONS_8,
  type CalibrateSpritesRequest,
  type CalibrateSpritesResponse,
  type ChromaKeyColor,
  type Direction8,
  type ModelSettings,
  type SpriteCalibrationAnchor,
} from '../../shared/types.js'
import { estimateTextCostUsd, getTextThinkingLevel } from '../config.js'
import { safeParseJsonObject } from './characterDirector.js'
import {
  callGemini,
  extractInteractionCostUsd,
  extractTextFromInteraction,
  parseDataUrl,
  toUserInput,
} from './geminiClient.js'

const VALID_DIRS = new Set<string>(DIRECTIONS_8)

// Minimal 5x7 uppercase glyph bitmaps for S / N / E / W cell badges (zero external font deps)
const GLYPHS_5X7: Record<string, string[]> = {
  S: ['01110', '10001', '10000', '01110', '00001', '10001', '01110'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
}

function drawBadgeText(
  png: PNG,
  text: string,
  ox: number,
  oy: number,
  scale = 2,
  fg: [number, number, number] = [255, 255, 255],
  bg: [number, number, number] = [20, 26, 38]
): void {
  const pad = 4
  const charW = 5 * scale
  const charH = 7 * scale
  const gap = scale
  const boxW = pad * 2 + text.length * charW + Math.max(0, text.length - 1) * gap
  const boxH = pad * 2 + charH

  for (let y = oy; y < Math.min(png.height, oy + boxH); y++) {
    for (let x = ox; x < Math.min(png.width, ox + boxW); x++) {
      const p = (y * png.width + x) * 4
      png.data[p] = bg[0]
      png.data[p + 1] = bg[1]
      png.data[p + 2] = bg[2]
      png.data[p + 3] = 255
    }
  }

  let cursorX = ox + pad
  for (const ch of text) {
    const rows = GLYPHS_5X7[ch]
    if (rows) {
      for (let ry = 0; ry < 7; ry++) {
        for (let rx = 0; rx < 5; rx++) {
          if (rows[ry][rx] !== '1') continue
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = cursorX + rx * scale + sx
              const py = oy + pad + ry * scale + sy
              if (px >= 0 && px < png.width && py >= 0 && py < png.height) {
                const p = (py * png.width + px) * 4
                png.data[p] = fg[0]
                png.data[p + 1] = fg[1]
                png.data[p + 2] = fg[2]
                png.data[p + 3] = 255
              }
            }
          }
        }
      }
    }
    cursorX += charW + gap
  }
}

function hasTransparentBorder(png: PNG): boolean {
  const w = png.width
  const h = png.height
  let total = 0
  let transparent = 0
  const stepX = Math.max(1, Math.floor(w / 16))
  const stepY = Math.max(1, Math.floor(h / 16))
  const sample = (x: number, y: number) => {
    total++
    if (png.data[(y * w + x) * 4 + 3] < 24) transparent++
  }
  for (let x = 0; x < w; x += stepX) {
    sample(x, 0)
    sample(x, h - 1)
  }
  for (let y = 0; y < h; y += stepY) {
    sample(0, y)
    sample(w - 1, y)
  }
  return total > 0 && transparent / total > 0.5
}

function parseChromaRgb(hex?: ChromaKeyColor): [number, number, number] {
  if (hex === '#FF00FF') return [255, 0, 255]
  if (hex === '#00FFFF') return [0, 255, 255]
  return [0, 255, 0]
}

/**
 * Sample corner color of an opaque chroma-keyed frame so green/magenta/cyan studio backdrops
 * are smoothly replaced with neutral studio gray (#D8DCE2) for optimal Gemini 4 visual grounding.
 */
function sampleCornerRgb(png: PNG, fallback: [number, number, number]): [number, number, number] {
  const w = png.width
  const h = png.height
  if (w < 8 || h < 8) return fallback
  const pts: [number, number][] = [
    [2, 2],
    [w - 3, 2],
    [2, h - 3],
    [w - 3, h - 3],
  ]
  let r = 0
  let g = 0
  let b = 0
  for (const [x, y] of pts) {
    const p = (y * w + x) * 4
    r += png.data[p]
    g += png.data[p + 1]
    b += png.data[p + 2]
  }
  return [Math.round(r / 4), Math.round(g / 4), Math.round(b / 4)]
}

/**
 * Measure whether a cell PNG has real non-background foreground pixels inside the vertical band `[topNorm..bottomNorm]`.
 */
export function hasForegroundInVerticalBand(
  png: PNG,
  topNorm: number,
  bottomNorm: number,
  chromaHex?: ChromaKeyColor
): boolean {
  const w = png.width
  const h = png.height
  const transparent = hasTransparentBorder(png)
  const bg = transparent ? null : sampleCornerRgb(png, parseChromaRgb(chromaHex))
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(topNorm * h)))
  const y1 = Math.max(y0, Math.min(h - 1, Math.ceil(bottomNorm * h)))
  const stepX = Math.max(1, Math.floor(w / 64))
  const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 64))
  let fgCount = 0
  for (let y = y0; y <= y1; y += stepY) {
    const rowOff = y * w
    for (let x = 0; x < w; x += stepX) {
      const p = (rowOff + x) * 4
      if (transparent) {
        if (png.data[p + 3] >= 128) fgCount++
      } else if (bg) {
        const dist = Math.hypot(
          png.data[p] - bg[0],
          png.data[p + 1] - bg[1],
          png.data[p + 2] - bg[2]
        )
        if (png.data[p + 3] >= 128 && dist > 68) fgCount++
      }
      if (fgCount >= 16) return true
    }
  }
  return fgCount >= 8
}

/**
 * Compose 1..8 directional character frames into one crisp labeled ruler-ticked contact sheet PNG
 * (`cols = min(4, N)`, `rows = ceil(N / cols)`, each cell `cellSize x cellSize` on neutral `#D8DCE2`)
 * so Gemini 4 can ground every direction's core head-to-foot body span in ONE cheap API call!
 */
export function composeCalibrationGridPng(
  items: { direction: Direction8; png: PNG; chromaHex?: ChromaKeyColor }[],
  cellSize = 384
): { png: PNG; cols: number; rows: number; cellSize: number } {
  const cols = Math.max(1, Math.min(4, items.length))
  const rows = Math.max(1, Math.ceil(items.length / cols))
  const out = new PNG({ width: cols * cellSize, height: rows * cellSize })
  const bgR = 0xd8
  const bgG = 0xdc
  const bgB = 0xe2

  // Fill neutral studio gray backdrop
  for (let i = 0; i < out.data.length; i += 4) {
    out.data[i] = bgR
    out.data[i + 1] = bgG
    out.data[i + 2] = bgB
    out.data[i + 3] = 255
  }

  items.forEach((item, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const ox = col * cellSize
    const oy = row * cellSize
    const src = item.png
    const transparent = hasTransparentBorder(src)
    const chromaFallback = parseChromaRgb(item.chromaHex)
    const cornerBg = transparent ? null : sampleCornerRgb(src, chromaFallback)

    const scaleX = src.width / cellSize
    const scaleY = src.height / cellSize

    // Premultiplied area/bilinear-like box downsample onto neutral gray
    for (let y = 0; y < cellSize; y++) {
      const sy = Math.min(src.height - 1, Math.floor((y + 0.5) * scaleY))
      const srcRow = sy * src.width
      const dstRow = (oy + y) * out.width + ox
      for (let x = 0; x < cellSize; x++) {
        const sx = Math.min(src.width - 1, Math.floor((x + 0.5) * scaleX))
        const sp = (srcRow + sx) * 4
        const dp = (dstRow + x) * 4
        const r = src.data[sp]
        const g = src.data[sp + 1]
        const b = src.data[sp + 2]
        const a = src.data[sp + 3]
        if (transparent) {
          if (a < 8) continue
          const af = a / 255
          out.data[dp] = Math.round(r * af + bgR * (1 - af))
          out.data[dp + 1] = Math.round(g * af + bgG * (1 - af))
          out.data[dp + 2] = Math.round(b * af + bgB * (1 - af))
          out.data[dp + 3] = 255
        } else if (cornerBg) {
          const distCorner = Math.hypot(r - cornerBg[0], g - cornerBg[1], b - cornerBg[2])
          const distNominal = Math.hypot(
            r - chromaFallback[0],
            g - chromaFallback[1],
            b - chromaFallback[2]
          )
          if (a < 16 || distCorner < 56 || distNominal < 56) continue
          out.data[dp] = r
          out.data[dp + 1] = g
          out.data[dp + 2] = b
          out.data[dp + 3] = 255
        }
      }
    }

    // Draw crisp dark 1px border around each cell
    for (let k = 0; k < cellSize; k++) {
      const pts: [number, number][] = [
        [ox + k, oy],
        [ox + k, oy + cellSize - 1],
        [ox, oy + k],
        [ox + cellSize - 1, oy + k],
      ]
      for (const [px, py] of pts) {
        const p = (py * out.width + px) * 4
        out.data[p] = 42
        out.data[p + 1] = 52
        out.data[p + 2] = 68
        out.data[p + 3] = 255
      }
    }

    // Draw subtle 10% graduation ticks along left & right cell edges (every 100 units of 0..1000, longer at 500)
    // and top/bottom center tick at x=500 -> acts as physical visual ruler for Gemini 4 grounding!
    for (let step = 1; step <= 9; step++) {
      const ty = oy + Math.round((step * cellSize) / 10)
      const tickLen = step === 5 ? 9 : 5
      for (let dx = 1; dx <= tickLen; dx++) {
        for (const px of [ox + dx, ox + cellSize - 1 - dx]) {
          const p = (ty * out.width + px) * 4
          out.data[p] = 75
          out.data[p + 1] = 88
          out.data[p + 2] = 108
          out.data[p + 3] = 255
        }
      }
    }
    const midX = ox + Math.round(cellSize / 2)
    for (let dy = 1; dy <= 7; dy++) {
      for (const py of [oy + dy, oy + cellSize - 1 - dy]) {
        const p = (py * out.width + midX) * 4
        out.data[p] = 75
        out.data[p + 1] = 88
        out.data[p + 2] = 108
        out.data[p + 3] = 255
      }
    }

    drawBadgeText(out, item.direction, ox + 8, oy + 8, 2)
  })

  return { png: out, cols, rows, cellSize }
}

export interface RawGeminiCalibrationEntry {
  direction?: string
  coreTop?: number
  coreBottom?: number
  pivotX?: number
  note?: string
}

/**
 * Validate & sanitize raw `0..1000` per-cell coordinates returned by Gemini 4.
 * Rejects out-of-range, inverted, collapsed (`< 12%` height), or blank-space boxes cleanly into `fallbackDirs`.
 */
export function sanitizeCalibrationResult(
  rawEntries: RawGeminiCalibrationEntry[],
  expectedItems: { direction: Direction8; png: PNG; chromaHex?: ChromaKeyColor }[],
  nowIso = new Date().toISOString()
): {
  calibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>>
  fallbackDirs: Direction8[]
} {
  const byDir = new Map<Direction8, RawGeminiCalibrationEntry>()
  for (const entry of rawEntries) {
    const dir = String(entry?.direction || '')
      .trim()
      .toUpperCase()
    if (VALID_DIRS.has(dir)) {
      byDir.set(dir as Direction8, entry)
    }
  }

  const calibrations: Partial<Record<Direction8, SpriteCalibrationAnchor>> = {}
  const fallbackDirs: Direction8[] = []

  for (const item of expectedItems) {
    const raw = byDir.get(item.direction)
    if (!raw) {
      fallbackDirs.push(item.direction)
      continue
    }
    const top = Number(raw.coreTop)
    const bottom = Number(raw.coreBottom)
    const pivotX = Number(raw.pivotX)
    const valid =
      Number.isFinite(top) &&
      Number.isFinite(bottom) &&
      Number.isFinite(pivotX) &&
      top >= 0 &&
      top <= 900 &&
      bottom >= 100 &&
      bottom <= 1000 &&
      bottom - top >= 120 &&
      pivotX >= 100 &&
      pivotX <= 900

    if (!valid) {
      fallbackDirs.push(item.direction)
      continue
    }

    const coreTopNorm = Number((top / 1000).toFixed(4))
    const coreBottomNorm = Number((bottom / 1000).toFixed(4))
    const pivotXNorm = Number((pivotX / 1000).toFixed(4))

    if (!hasForegroundInVerticalBand(item.png, coreTopNorm, coreBottomNorm, item.chromaHex)) {
      fallbackDirs.push(item.direction)
      continue
    }

    calibrations[item.direction] = {
      coreTopNorm,
      coreBottomNorm,
      pivotXNorm,
      source: 'ai',
      updatedAt: nowIso,
      note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 80) : undefined,
    }
  }

  return { calibrations, fallbackDirs }
}

const CALIBRATION_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          direction: { type: 'string' },
          coreTop: {
            type: 'integer',
            description:
              'Top edge of character CORE body/head crown inside THIS cell only (0=top of cell, 1000=bottom of cell). Exclude weapons, spears, crossguards, tall hats/plumes, halos, wings, and VFX.',
          },
          coreBottom: {
            type: 'integer',
            description:
              'Ground-contact bottom edge of character feet/paws/base inside THIS cell only (0..1000). Exclude dangling weapon tips below feet and ground shadows.',
          },
          pivotX: {
            type: 'integer',
            description:
              'Horizontal center of character standing spine/feet inside THIS cell only (0=left of cell, 1000=right of cell). Ignore outstretched weapons or flowing side capes.',
          },
          note: {
            type: 'string',
            description: 'Short Chinese note (<=20 chars) e.g. 已排除头顶长枪与护手',
          },
        },
        required: ['direction', 'coreTop', 'coreBottom', 'pivotX'],
      },
    },
  },
  required: ['items'],
}

/**
 * Calibrate 1..8 directional sprites in ONE single Gemini 4 visual grounding call (~$0.001-$0.002).
 * Completely species-agnostic: handles humanoids, polearms, wizard hats, winged angels, quadrupeds, slimes, and bosses.
 */
export async function calibrateSpritesWithGemini(
  req: CalibrateSpritesRequest,
  settings: ModelSettings
): Promise<CalibrateSpritesResponse> {
  const validItems = (req.items || []).filter(
    (it) => it && VALID_DIRS.has(it.direction) && typeof it.imageDataUrl === 'string' && it.imageDataUrl.length > 32
  )
  if (validItems.length === 0) {
    return {
      calibrations: {},
      fallbackDirs: [],
      model: settings.textModel,
      estimatedCostUsd: 0,
    }
  }

  const decoded = validItems.slice(0, 8).map((it) => {
    const parsed = parseDataUrl(it.imageDataUrl)
    const png = PNG.sync.read(Buffer.from(parsed.data, 'base64'))
    return {
      direction: it.direction,
      png,
      chromaHex: req.chromaHex,
    }
  })

  const grid = composeCalibrationGridPng(decoded, 384)
  const gridB64 = PNG.sync.write(grid.png).toString('base64')
  const dirListStr = decoded.map((d) => d.direction).join(', ')
  const scopeDesc =
    req.scope === 'action'
      ? `action "${req.actionType || 'walk'}" baseline standing frames`
      : req.scope === 'master'
        ? 'front master portrait'
        : '8-direction standing anchors'

  const prompt = `You are a 2D game technical artist performing precision sprite-height calibration on ${decoded.length} ${scopeDesc} for "${req.characterName || 'game character'}".
${req.silhouetteHint ? `Character silhouette context: ${req.silhouetteHint}\n` : ''}
The image is a ${grid.cols}x${grid.rows} grid of square cells labeled in their top-left corners: ${dirListStr}.
Each cell has subtle 10% ruler ticks along its left/right edges (100, 200, ..., 900; longer tick at 500) and a center tick at x=500.

For EACH labeled cell independently, measure coordinates strictly RELATIVE TO THAT SINGLE CELL (0 = top/left edge of that cell, 1000 = bottom/right edge of that cell):
1. coreTop (0..1000): The true top of the character's CORE body / head crown (for humanoids: top of skull/hair bun/helmet dome; for quadrupeds/monsters/slimes/mechs: top of main head/body mass).
   STRICTLY EXCLUDE: raised spears, spearheads, crossguards, swords, axes, staves, bows, oversized decorative hat points, floating halos, tall back wings, and glowing slash/spell VFX!
2. coreBottom (0..1000): The true ground-contact bottom edge where the character's feet, boots, paws, or body base touch the ground.
   STRICTLY EXCLUDE: dangling weapon tips below boots, trailing cape tips below feet, or floor shadows.
3. pivotX (0..1000): The horizontal center of the character's standing body/feet axis (ignore weapons held to one side or capes flaring outward).
4. note: A very concise Chinese note (<=16 chars) mentioning what was excluded if any (e.g. "已排除头顶枪头与护手" or "标准头脚定标").

CRITICAL CONSISTENCY RULE: All cells depict the SAME character from different viewing angles — keep anatomical landmark choice 100% consistent across all cells (e.g. always head crown/hair bun top to boot sole bottom). Return strict JSON.`

  const interaction = await callGemini(
    {
      model: settings.textModel,
      input: toUserInput([
        {
          type: 'image',
          data: gridB64,
          mime_type: 'image/png',
        },
        {
          type: 'text',
          text: prompt,
        },
      ]),
      generation_config: {
        thinking_level: getTextThinkingLevel('sprite_calibrate', settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CALIBRATION_SCHEMA,
      },
      store: false,
    },
    { label: 'character:calibrate', background: false }
  )

  const rawText = extractTextFromInteraction(interaction)
  const parsedJson = safeParseJsonObject<{ items?: RawGeminiCalibrationEntry[] }>(rawText)
  const { calibrations, fallbackDirs } = sanitizeCalibrationResult(
    Array.isArray(parsedJson?.items) ? parsedJson.items : [],
    decoded
  )

  return {
    calibrations,
    fallbackDirs,
    model: settings.textModel,
    estimatedCostUsd: extractInteractionCostUsd(
      settings.textModel,
      interaction,
      estimateTextCostUsd(1, {
        model: settings.textModel,
        taskKind: 'sprite_calibrate',
        imageCount: 1,
      })
    ),
  }
}
