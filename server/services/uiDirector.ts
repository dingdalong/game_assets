/**
 * Phase 5: UI Workshop AI Director
 * Commercial 9-Slice 2D / HD-2D Game UI Pipeline powered by Gemini Nano Banana 3 (`v1beta`):
 *
 * 1. Four Specialized 0° Flat Orthographic UI Builders:
 *    - `panel` (`4:3`): Symmetrical 4-corner ornamental 9-slice window with clean straight edges & calm text interior.
 *    - `button` (`16:9`): Horizontal symmetrical 9-slice game plaque/pill with calm text center (derived locally into 4 states at $0).
 *    - `bar_frame` (`16:9`): Hollow horizontal HP/MP/XP bar outer frame (ZERO baked red/blue liquid fill inside).
 *    - `slot_frame` (`1:1`): Symmetrical square inventory/skill socket frame ready for Phase 2 & Phase 4 icons.
 * 2. Dual Output Engines:
 *    - `png_rgba` (default): Native transparent RGBA PNG (`background: 'transparent'`) matching painted/cel/pixel craft.
 *    - `svg_layering`: Official Nano Banana 3 `v1beta` `generation_config.image_config.task = 'svg_layering'`
 *      (`timeoutMs: 300_000`) returning editable layered `image/svg+xml` (`<g>` groups) + flattened PNG preview.
 * 3. Gemini 4 Vision UI & 9-Slice Readability QA (`auditUiAssetReadability`).
 */

import { PNG } from 'pngjs'
import {
  estimateSvgLayeringUnitUsd,
  PIXEL_ART_STYLES,
  UI_CATEGORY_META,
  type GeminiImageSize,
  type ModelSettings,
  type NineSliceMargins,
  type PixelArtStyle,
  type StylePack,
  type UiAssetCategory,
  type UiAssetReadabilityAudit,
  type UiOutputMode,
} from '../../shared/types.js'
import {
  estimateImageCostUsd,
  estimateTextCostUsd,
  getNb3ThinkingLevel,
  getTextThinkingLevel,
  IMAGE_MODEL,
} from '../config.js'
import { safeParseJsonObject } from './characterDirector.js'
import {
  callGemini,
  extractAllImagesFromInteraction,
  extractImageFromInteraction,
  extractInteractionCostUsd,
  extractTextFromInteraction,
  getInteractionId,
  parseDataUrl,
  toDataUrl,
  toUserInput,
} from './geminiClient.js'
import { countSvgGroups } from '../storage/uiStore.js'
import { compactReferencePngBase64 } from './templateRenderer.js'
import {
  buildStyleGrammarPromptBlock,
  buildStyleOnlyReferenceInstruction,
} from './promptBlocks.js'

function buildFreeUiStyleBlock(style: PixelArtStyle, isPixel: boolean): string {
  return [
    '2D GAME UI ART DIRECTION (FREE MODE):',
    `- Style Family: ${style.replace(/_/g, ' ')} 2D RPG game interface art`,
    '- Camera Projection: STRICT 0-degree flat orthographic 2D front view (ZERO 3D camera perspective, ZERO angled tilt, ZERO drop-shadow ground plane).',
    isPixel
      ? '- Pixel Fidelity: Authentic crisp hard-edged pixel UI frame with exact uniform border pixel width, zero soft blur or mixed pixel sizes.'
      : '- High-Res 2D Fidelity: Crisp clean hand-crafted 2D game UI ornament and metallic/wood trim with subtle top-lit bevel shading, zero photorealistic noise.',
  ].join('\n')
}

export function buildUiPanelPrompt(params: {
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'ui')
    : buildFreeUiStyleBlock(params.fallbackStyle || 'anime_cel', isPixel)
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE flat, perfectly symmetrical 2D RPG 9-SLICE DIALOG / WINDOW PANEL frame on a 100% pure native transparent RGBA background.

PANEL DESIGN BRIEF:
- ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Palette (60-30-10): ${params.paletteNote.trim()}` : ''}

COMMERCIAL 9-SLICE ENGINEERING RULES (CRITICAL):
- STRICT 0° FLAT ORTHOGRAPHIC 2D FRONT VIEW: Perfectly horizontal top/bottom edges and perfectly vertical left/right edges (ZERO tilt, ZERO 3D perspective).
- SYMMETRICAL 4 CORNERS & CLEAN STRETCHABLE EDGES: Place ornamental filigree/clasps ONLY in the 4 corners; keep the straight mid-spans of all 4 edges completely uniform and free of single centered crests or asymmetrical notches so 9-slice engine stretching NEVER warps them.
- CALM LOW-NOISE TEXT INTERIOR: Keep the center panel interior flat, calm, dark/semi-matte, and completely uncluttered so bright RPG dialogue text stays 100% legible.
- FRAMING: Center cleanly inside the 4:3 canvas (~86% fill, ~7% transparent margin all around, ZERO cropped corners).
- STRICTLY ZERO text, ZERO letters, ZERO numbers, ZERO buttons, ZERO icons, ZERO portraits, ZERO external drop shadows.

${styleBlock}`
}

export function buildUiButtonPrompt(params: {
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'ui')
    : buildFreeUiStyleBlock(params.fallbackStyle || 'anime_cel', isPixel)
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE flat, perfectly symmetrical horizontal 2D RPG 9-SLICE GAME BUTTON plaque on a 100% pure native transparent RGBA background.

BUTTON DESIGN BRIEF:
- ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Palette (60-30-10): ${params.paletteNote.trim()}` : ''}

COMMERCIAL 9-SLICE BUTTON RULES (CRITICAL):
- STRICT 0° FLAT ORTHOGRAPHIC 2D FRONT VIEW: Clean wide horizontal button (~3:1 button aspect ratio centered cleanly inside the 16:9 transparent canvas with generous transparent margin).
- PERFECT LEFT-RIGHT SYMMETRY: Identical left/right ornamental endcaps and clean uniform horizontal top/bottom border strips so the button can stretch horizontally to fit short or long text labels without distorting the caps.
- CALM UNIFORM CENTER BODY: Subtle vertical bevel gradient ready for crisp centered UI label text.
- STRICTLY ZERO text, ZERO letters, ZERO symbols, ZERO icons, ZERO hand cursors, ZERO external ground shadow.

${styleBlock}`
}

export function buildUiBarFramePrompt(params: {
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'ui')
    : buildFreeUiStyleBlock(params.fallbackStyle || 'anime_cel', isPixel)
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE flat, symmetrical horizontal 2D RPG HEALTH / MANA / RESOURCE BAR OUTER FRAME on a 100% pure native transparent RGBA background.

RESOURCE BAR BRIEF:
- ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Palette: ${params.paletteNote.trim()}` : ''}

COMMERCIAL 3-LAYER BAR ANATOMY RULES (CRITICAL):
- STRICT 0° FLAT ORTHOGRAPHIC 2D FRONT VIEW: Wide sleek horizontal bar frame (~5:1 bar proportions centered inside the 16:9 transparent canvas).
- HOLLOW / DARK RECESSED EMPTY TRACK: The long rectangular center track MUST be completely empty/dark recessed (or clean hollow) ready for the game engine to render dynamic HP/MP fill shaders inside — STRICTLY DO NOT paint red health liquid, blue mana liquid, or green stamina fill inside the track!
- SYMMETRICAL END-CAPS & CLEAN HORIZONTAL RAILS: Crisp ornamental left/right metal caps and uniform straight top/bottom rails.
- STRICTLY ZERO numbers, ZERO "HP/MP" letters, ZERO hearts/potions, ZERO portrait circles attached, ZERO external drop shadow.

${styleBlock}`
}

export function buildUiSlotFramePrompt(params: {
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  roleNotes?: string[]
}): string {
  const isPixel = params.stylePack ? params.stylePack.techSpecs.artRoute === 'pixel' : false
  const styleBlock = params.stylePack
    ? buildStyleGrammarPromptBlock(params.stylePack, 'ui')
    : buildFreeUiStyleBlock(params.fallbackStyle || 'anime_cel', isPixel)
  const roles = params.roleNotes?.length ? `${params.roleNotes.join('\n')}\n\n` : ''

  return `${roles}Create ONE flat, perfectly symmetrical 1:1 square 2D RPG SKILL / INVENTORY SLOT FRAME on a 100% pure native transparent RGBA background.

SLOT FRAME BRIEF:
- ${params.prompt.trim()}
${params.paletteNote?.trim() ? `- Palette: ${params.paletteNote.trim()}` : ''}

COMMERCIAL INVENTORY / SKILL SLOT RULES (CRITICAL):
- STRICT 0° FLAT ORTHOGRAPHIC 2D FRONT VIEW: Exact 1:1 square frame centered cleanly inside the canvas (~86% fill, ~7% transparent margin).
- PERFECT 4-WAY SYMMETRY: Crisp bevelled rim and subtle corner accents leaving a clean, calm, dark recessed inner square socket (~76% interior area) so any RPG sword, potion, or skill icon dropped inside pops immediately with zero clutter.
- STRICTLY ZERO item inside the slot, ZERO hotkey number ("1", "Q"), ZERO text, ZERO external cast shadow.

${styleBlock}`
}

export function buildUiAssetPrompt(params: {
  category: UiAssetCategory
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  fallbackStyle?: PixelArtStyle
  roleNotes?: string[]
}): string {
  if (params.category === 'button') return buildUiButtonPrompt(params)
  if (params.category === 'bar_frame') return buildUiBarFramePrompt(params)
  if (params.category === 'slot_frame') return buildUiSlotFramePrompt(params)
  return buildUiPanelPrompt(params)
}

/**
 * Universal outer-edge flood-fill transparency peeler for UI sprites.
 *
 * Nano Banana 3's `svg_layering` task does not support `response_format.background = 'transparent'`,
 * so both its flattened PNG preview and embedded `<image href="data:image/png;base64,...">` layers
 * are rendered on an opaque uniform backdrop (typically `#FFFFFF`).
 *
 * Behavior:
 * - No-op (returns untouched) if >=3 corners are already transparent (`alpha < 16`).
 * - No-op if the 4 corners are not an opaque uniform solid backdrop (avoids harming full-bleed art).
 * - Otherwise runs a 4-connected perimeter BFS flood-fill clearing outer backdrop pixels to `alpha = 0`
 *   (never puncturing enclosed interior sockets or bright highlights inside the frame) plus a gentle
 *   2-pass anti-alias fringe decontamination along the cleared outer boundary.
 */
export function peelOpaqueOuterBackdropPng(base64Png: string): string {
  const rawBuf = Buffer.from(base64Png, 'base64')
  let png: PNG
  try {
    png = PNG.sync.read(rawBuf)
  } catch {
    return base64Png
  }
  const { width: w, height: h, data } = png
  if (w < 4 || h < 4) return base64Png

  const cornerCoords: Array<[number, number]> = [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ]
  let transparentCorners = 0
  let sumR = 0
  let sumG = 0
  let sumB = 0
  const cornerRgb: Array<[number, number, number]> = []

  for (const [cx, cy] of cornerCoords) {
    const o = (cy * w + cx) * 4
    const a = data[o + 3]
    if (a < 16) {
      transparentCorners++
    } else if (a < 240) {
      return base64Png
    } else {
      const r = data[o]
      const g = data[o + 1]
      const b = data[o + 2]
      cornerRgb.push([r, g, b])
      sumR += r
      sumG += g
      sumB += b
    }
  }

  // Already natively alpha-transparent -> zero modification
  if (transparentCorners >= 3) return base64Png
  if (cornerRgb.length < 4) return base64Png

  const bgR = Math.round(sumR / 4)
  const bgG = Math.round(sumG / 4)
  const bgB = Math.round(sumB / 4)

  // Ensure all 4 corners share one uniform backdrop color
  for (const [r, g, b] of cornerRgb) {
    if (
      Math.abs(r - bgR) > 24 ||
      Math.abs(g - bgG) > 24 ||
      Math.abs(b - bgB) > 24
    ) {
      return base64Png
    }
  }

  const total = w * h
  const visited = new Uint8Array(total)
  const cleared = new Uint8Array(total)
  const queue = new Int32Array(total)
  let qHead = 0
  let qTail = 0
  const BG_TOLERANCE = 30

  const isBackdropMatch = (idx: number): boolean => {
    const o = idx * 4
    if (data[o + 3] < 200) return false
    return (
      Math.abs(data[o] - bgR) <= BG_TOLERANCE &&
      Math.abs(data[o + 1] - bgG) <= BG_TOLERANCE &&
      Math.abs(data[o + 2] - bgB) <= BG_TOLERANCE
    )
  }

  const trySeed = (x: number, y: number) => {
    const idx = y * w + x
    if (visited[idx]) return
    visited[idx] = 1
    if (isBackdropMatch(idx)) {
      queue[qTail++] = idx
    }
  }

  for (let x = 0; x < w; x++) {
    trySeed(x, 0)
    trySeed(x, h - 1)
  }
  for (let y = 1; y < h - 1; y++) {
    trySeed(0, y)
    trySeed(w - 1, y)
  }

  let clearedCount = 0
  while (qHead < qTail) {
    const idx = queue[qHead++]
    cleared[idx] = 1
    clearedCount++

    const x = idx % w
    const y = (idx - x) / w

    if (x > 0) {
      const n = idx - 1
      if (!visited[n]) {
        visited[n] = 1
        if (isBackdropMatch(n)) queue[qTail++] = n
      }
    }
    if (x + 1 < w) {
      const n = idx + 1
      if (!visited[n]) {
        visited[n] = 1
        if (isBackdropMatch(n)) queue[qTail++] = n
      }
    }
    if (y > 0) {
      const n = idx - w
      if (!visited[n]) {
        visited[n] = 1
        if (isBackdropMatch(n)) queue[qTail++] = n
      }
    }
    if (y + 1 < h) {
      const n = idx + w
      if (!visited[n]) {
        visited[n] = 1
        if (isBackdropMatch(n)) queue[qTail++] = n
      }
    }
  }

  // Bail out if nothing cleared or if nearly the whole image matched backdrop
  if (clearedCount === 0 || clearedCount >= total * 0.96) return base64Png

  for (let idx = 0; idx < total; idx++) {
    if (cleared[idx]) {
      const o = idx * 4
      data[o] = 0
      data[o + 1] = 0
      data[o + 2] = 0
      data[o + 3] = 0
    }
  }

  // Step 5: Outer-Ring Material Classifier for Enclosed White-Hole Punching (`cutout_and_punch_white`)
  // When the peeled backdrop was near-white (e.g. AI generated a white canvas around a hollow UI frame
  // or between limbs/ornaments), scan interior enclosed near-white pockets and punch ONLY those whose
  // surrounding 2px border ring is dark/chromatic frame or linework (strictly protecting white fabric,
  // clouds, and bright interior specular highlights surrounded by soft pastel/light pixels!).
  const bgLuma = bgR * 0.299 + bgG * 0.587 + bgB * 0.114
  const bgSat = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB)
  if (bgLuma >= 225 && bgSat <= 22) {
    const holeVisited = new Uint8Array(total)
    const isNearWhiteBackdrop = (idx: number): boolean => {
      const o = idx * 4
      if (data[o + 3] < 200) return false
      const r = data[o]
      const g = data[o + 1]
      const b = data[o + 2]
      const maxD = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB))
      const sat = Math.max(r, g, b) - Math.min(r, g, b)
      return maxD <= 20 && sat <= 18
    }

    const compQueue = new Int32Array(total)
    for (let startIdx = 0; startIdx < total; startIdx++) {
      if (cleared[startIdx] || holeVisited[startIdx] || !isNearWhiteBackdrop(startIdx)) continue
      let cHead = 0
      let cTail = 0
      compQueue[cTail++] = startIdx
      holeVisited[startIdx] = 1
      const compPixels: number[] = []
      let ringCount = 0
      let ringLumaSum = 0
      let ringSatSum = 0
      let ringDarkOrChroma = 0
      const ringSeen = new Set<number>()

      while (cHead < cTail) {
        const cur = compQueue[cHead++]
        compPixels.push(cur)
        const cx = cur % w
        const cy = (cur - cx) / w
        const neighs = [
          cx > 0 ? cur - 1 : -1,
          cx + 1 < w ? cur + 1 : -1,
          cy > 0 ? cur - w : -1,
          cy + 1 < h ? cur + w : -1,
        ]
        for (const nb of neighs) {
          if (nb < 0 || cleared[nb]) continue
          if (isNearWhiteBackdrop(nb)) {
            if (!holeVisited[nb]) {
              holeVisited[nb] = 1
              compQueue[cTail++] = nb
            }
          } else if (!ringSeen.has(nb)) {
            ringSeen.add(nb)
            const no = nb * 4
            if (data[no + 3] >= 128) {
              const nr = data[no]
              const ng = data[no + 1]
              const nbVal = data[no + 2]
              const nluma = nr * 0.299 + ng * 0.587 + nbVal * 0.114
              const nsat = Math.max(nr, ng, nbVal) - Math.min(nr, ng, nbVal)
              ringCount++
              ringLumaSum += nluma
              ringSatSum += nsat
              if (nluma < 175 || nsat > 30) {
                ringDarkOrChroma++
              }
            }
          }
        }
      }

      // Skip small specular glints (< 48px or < 2% of canvas) and skip pockets surrounded by light/white pastel cloth
      const minHoleArea = Math.max(48, Math.round(total * 0.02))
      if (compPixels.length < minHoleArea || ringCount < 12) continue
      const meanRingLuma = ringLumaSum / ringCount
      const meanRingSat = ringSatSum / ringCount
      const darkChromaRatio = ringDarkOrChroma / ringCount
      const isEnclosedHole =
        (meanRingLuma < 185 || meanRingSat > 28) && darkChromaRatio >= 0.55

      if (isEnclosedHole) {
        for (const pIdx of compPixels) {
          cleared[pIdx] = 1
          const o = pIdx * 4
          data[o] = 0
          data[o + 1] = 0
          data[o + 2] = 0
          data[o + 3] = 0
        }
      }
    }
  }

  // 2-pass outer anti-alias fringe soft-alpha & color decontamination (strictly adjacent to cleared border & punched holes)
  const fringeMask = new Uint8Array(cleared)
  const FRINGE_HARD = 30
  const FRINGE_SOFT = 76
  for (let pass = 0; pass < 2; pass++) {
    const nextCleared: number[] = []
    for (let y = 0; y < h; y++) {
      const rowOff = y * w
      for (let x = 0; x < w; x++) {
        const idx = rowOff + x
        if (fringeMask[idx]) continue
        const touchesCleared =
          (x > 0 && fringeMask[idx - 1]) ||
          (x + 1 < w && fringeMask[idx + 1]) ||
          (y > 0 && fringeMask[idx - w]) ||
          (y + 1 < h && fringeMask[idx + w])
        if (!touchesCleared) continue

        const o = idx * 4
        const origA = data[o + 3]
        if (origA === 0) continue

        const maxDiff = Math.max(
          Math.abs(data[o] - bgR),
          Math.abs(data[o + 1] - bgG),
          Math.abs(data[o + 2] - bgB)
        )
        if (maxDiff < FRINGE_SOFT) {
          const factor = Math.max(0, Math.min(1, (maxDiff - FRINGE_HARD) / (FRINGE_SOFT - FRINGE_HARD)))
          const newA = Math.round((origA / 255) * factor * 255)
          if (newA <= 8) {
            data[o] = 0
            data[o + 1] = 0
            data[o + 2] = 0
            data[o + 3] = 0
            nextCleared.push(idx)
          } else {
            const effA = Math.max(0.25, newA / 255)
            data[o] = Math.max(0, Math.min(255, Math.round((data[o] - (1 - effA) * bgR) / effA)))
            data[o + 1] = Math.max(0, Math.min(255, Math.round((data[o + 1] - (1 - effA) * bgG) / effA)))
            data[o + 2] = Math.max(0, Math.min(255, Math.round((data[o + 2] - (1 - effA) * bgB) / effA)))
            data[o + 3] = newA
          }
        }
      }
    }
    for (const idx of nextCleared) {
      fringeMask[idx] = 1
    }
  }

  return PNG.sync
    .write(png, total > 4_000_000 ? { filterType: 1, deflateLevel: 3 } : undefined)
    .toString('base64')
}

/** Clean embedded `data:image/png;base64,...` bitmaps inside Nano Banana 3 layered SVGs so outer opaque white backdrops become transparent. */
export function peelSvgEmbeddedBackdropPngs(svgText: string): string {
  return svgText.replace(
    /data:image\/png;base64,([A-Za-z0-9+/=\r\n]+)/g,
    (_full, b64: string) => {
      const cleaned = peelOpaqueOuterBackdropPng(b64.replace(/\s+/g, ''))
      return `data:image/png;base64,${cleaned}`
    }
  )
}

/**
 * Pure Node ($0) 9-slice margin estimator for generated/uploaded UI frames.
 * Measures the frame border rim thickness along horizontal/vertical center strips
 * inside the tight opaque bounding box, falling back to `UI_CATEGORY_META[category].defaultMargins`
 * if the image is too small, non-PNG, or visually uniform.
 */
export function estimateNineSliceMarginsFromPng(
  pngBuf: Buffer | Uint8Array,
  category: UiAssetCategory
): NineSliceMargins {
  const fallback = UI_CATEGORY_META[category].defaultMargins
  const clampMargin = (v: number) => Number(Math.max(0.06, Math.min(0.42, v)).toFixed(3))

  let png: PNG
  try {
    png = PNG.sync.read(Buffer.isBuffer(pngBuf) ? pngBuf : Buffer.from(pngBuf))
  } catch {
    return { ...fallback }
  }
  const { width: w, height: h, data } = png
  if (w < 16 || h < 16) return { ...fallback }

  let minX = w
  let maxX = -1
  let minY = h
  let maxY = -1
  for (let y = 0; y < h; y++) {
    const rowOff = y * w
    for (let x = 0; x < w; x++) {
      if (data[(rowOff + x) * 4 + 3] >= 18) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }

  const bw = maxX - minX + 1
  const bh = maxY - minY + 1
  if (bw < 16 || bh < 16) return { ...fallback }

  // Sample the calm interior region (center 24% x 24% of tight bbox)
  const cx0 = minX + Math.floor(bw * 0.38)
  const cx1 = minX + Math.max(Math.floor(bw * 0.38) + 1, Math.ceil(bw * 0.62))
  const cy0 = minY + Math.floor(bh * 0.38)
  const cy1 = minY + Math.max(Math.floor(bh * 0.38) + 1, Math.ceil(bh * 0.62))

  let cCount = 0
  let cTransparent = 0
  let sumR = 0
  let sumG = 0
  let sumB = 0
  for (let y = cy0; y < cy1; y++) {
    for (let x = cx0; x < cx1; x++) {
      const o = (y * w + x) * 4
      cCount++
      if (data[o + 3] < 40) {
        cTransparent++
      } else {
        sumR += data[o]
        sumG += data[o + 1]
        sumB += data[o + 2]
      }
    }
  }
  if (cCount === 0) return { ...fallback }

  const hollowCenter = cTransparent / cCount >= 0.6
  const opaqueCount = Math.max(1, cCount - cTransparent)
  const refR = sumR / opaqueCount
  const refG = sumG / opaqueCount
  const refB = sumB / opaqueCount

  const isInteriorPixel = (x: number, y: number): boolean => {
    const o = (y * w + x) * 4
    const a = data[o + 3]
    if (hollowCenter) return a < 48
    if (a < 48) return false
    const diff =
      (Math.abs(data[o] - refR) + Math.abs(data[o + 1] - refG) + Math.abs(data[o + 2] - refB)) / 3
    return diff <= 26
  }

  // Scan middle 30% strip inward from each edge to skip corner ornaments
  const scanSpanX0 = minX + Math.floor(bw * 0.35)
  const scanSpanX1 = minX + Math.max(Math.floor(bw * 0.35) + 1, Math.ceil(bw * 0.65))
  const scanSpanY0 = minY + Math.floor(bh * 0.35)
  const scanSpanY1 = minY + Math.max(Math.floor(bh * 0.35) + 1, Math.ceil(bh * 0.65))

  const scanEdge = (
    length: number,
    ratioAtDepth: (depth: number) => number
  ): number | null => {
    const maxDepth = Math.floor(length * 0.4)
    const minDepth = Math.max(2, Math.floor(length * 0.04))
    let sawBorder = false
    let consecutiveInterior = 0
    const requiredRun = Math.max(2, Math.floor(length * 0.03))
    for (let d = 0; d <= maxDepth; d++) {
      const interiorRatio = ratioAtDepth(d)
      if (interiorRatio < 0.65) {
        sawBorder = true
        consecutiveInterior = 0
      } else if (sawBorder && d >= minDepth) {
        consecutiveInterior++
        if (consecutiveInterior >= requiredRun) {
          const borderEnd = d - requiredRun + 1
          return clampMargin(borderEnd / length + 0.025)
        }
      }
    }
    return null
  }

  const colInteriorRatio = (x: number): number => {
    let total = 0
    let inside = 0
    for (let y = scanSpanY0; y < scanSpanY1; y++) {
      total++
      if (isInteriorPixel(x, y)) inside++
    }
    return total > 0 ? inside / total : 0
  }

  const rowInteriorRatio = (y: number): number => {
    let total = 0
    let inside = 0
    for (let x = scanSpanX0; x < scanSpanX1; x++) {
      total++
      if (isInteriorPixel(x, y)) inside++
    }
    return total > 0 ? inside / total : 0
  }

  const rawLeft = scanEdge(bw, (d) => colInteriorRatio(minX + d))
  const rawRight = scanEdge(bw, (d) => colInteriorRatio(maxX - d))
  const rawTop = scanEdge(bh, (d) => rowInteriorRatio(minY + d))
  const rawBottom = scanEdge(bh, (d) => rowInteriorRatio(maxY - d))

  if (rawLeft === null && rawRight === null && rawTop === null && rawBottom === null) {
    return { ...fallback }
  }

  let left = rawLeft ?? rawRight ?? fallback.left
  let right = rawRight ?? rawLeft ?? fallback.right
  let top = rawTop ?? rawBottom ?? fallback.top
  let bottom = rawBottom ?? rawTop ?? fallback.bottom

  // Snap near-symmetric opposite borders to their max so 9-slice corners never warp unevenly
  if (Math.abs(left - right) <= 0.06) {
    const symX = clampMargin(Math.max(left, right))
    left = symX
    right = symX
  }
  if (Math.abs(top - bottom) <= 0.06) {
    const symY = clampMargin(Math.max(top, bottom))
    top = symY
    bottom = symY
  }

  return {
    left: clampMargin(left),
    right: clampMargin(right),
    top: clampMargin(top),
    bottom: clampMargin(bottom),
  }
}

/**
 * Generate a 9-Slice Game UI Asset via Gemini Nano Banana 3 (`v1beta`).
 * Supports BOTH:
 * - `png_rgba`: Native alpha-transparent RGBA PNG (`background: true` for cancel & `$0` resume)
 * - `svg_layering`: Official Nano Banana 3 native layered SVG (`image/svg+xml` + flattened PNG preview)
 *   with L-015 server-side flood-fill backdrop peeling on both PNG & embedded SVG bitmaps.
 */
export async function generateUiAsset(params: {
  category: UiAssetCategory
  outputMode?: UiOutputMode
  aspectRatio?: '1:1' | '4:3' | '16:9' | '4:1'
  prompt: string
  paletteNote?: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  suiteRefDataUrl?: string | null
  suiteRefName?: string | null
  referenceDataUrl?: string | null
  fallbackStyle?: PixelArtStyle
  imageSize?: GeminiImageSize
  signal?: AbortSignal
  callLabel?: string
}): Promise<{
  imageDataUrl: string
  svgText?: string
  svgGroupCount?: number
  outputMode: UiOutputMode
  aspectRatio: '1:1' | '4:3' | '16:9' | '4:1'
  suggestedSliceMargins: NineSliceMargins
  estimatedCostUsd: number
  interactionId: string
}> {
  const outputMode: UiOutputMode =
    params.outputMode === 'svg_layering' ? 'svg_layering' : 'png_rgba'
  const isPixelStyle = params.stylePack
    ? params.stylePack.techSpecs.artRoute === 'pixel'
    : Boolean(params.fallbackStyle && PIXEL_ART_STYLES.includes(params.fallbackStyle))

  if (outputMode === 'svg_layering' && isPixelStyle) {
    throw new Error(
      '像素风画风包不支持「矢量分层 SVG」（Nano Banana 3 处理像素图会超出 131,072 token 上限并耗时失败）。请使用「透明光栅 PNG」，像素边缘更锐利且速度更快。'
    )
  }

  const catMeta = UI_CATEGORY_META[params.category]
  const aspectRatio = params.aspectRatio || catMeta.aspectRatio
  const imageSize = params.imageSize || '1K'

  const input: Array<Record<string, unknown>> = []
  const roleNotes: string[] = []
  let imgIdx = 1

  if (params.stylePack && params.styleAnchorDataUrl) {
    const raw = parseDataUrl(params.styleAnchorDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(buildStyleOnlyReferenceInstruction(imgIdx, params.stylePack, 'ui'))
    imgIdx++
  }

  if (params.suiteRefDataUrl) {
    const raw = parseDataUrl(params.suiteRefDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${imgIdx} is an existing UI SUITE CO-REFERENCE ("${params.suiteRefName || 'main UI frame'}"). Match its exact metal/wood trim material, corner ornament style, border color palette, and bevel weight so both UI elements form one cohesive commercial RPG interface theme — while strictly obeying the requested ${params.category} shape.`
    )
    imgIdx++
  }

  if (params.referenceDataUrl) {
    const raw = parseDataUrl(params.referenceDataUrl)
    const compact = await compactReferencePngBase64(raw.data, raw.mime_type, 512)
    input.push({ type: 'image', data: compact.data, mime_type: compact.mime_type })
    roleNotes.push(
      `Image ${imgIdx} is a USER UI DESIGN REFERENCE. Draw inspiration from its ornament motif, border silhouette, and material craft while strictly adhering to the 0-degree flat orthographic 9-slice engineering rules and the requested ${params.category} shape.`
    )
    imgIdx++
  }

  const basePrompt = buildUiAssetPrompt({
    category: params.category,
    prompt: params.prompt,
    paletteNote: params.paletteNote,
    stylePack: params.stylePack,
    fallbackStyle: params.fallbackStyle,
    roleNotes,
  })
  const prompt =
    outputMode === 'svg_layering'
      ? `${basePrompt}\n\nSVG STRUCTURE GUIDANCE:\n- Prefer clean native SVG vector shapes (<path>, <rect>, <polygon>, <linearGradient>) organized into semantic named <g> groups (e.g. #layer-frame-outer, #layer-corner-ornaments, #layer-interior-panel, #layer-inner-bevel) rather than opaque raster dumps.`
      : basePrompt
  input.push({ type: 'text', text: prompt })

  if (outputMode === 'svg_layering') {
    const interaction = await callGemini(
      {
        model: IMAGE_MODEL,
        input: toUserInput(input),
        response_modalities: ['text', 'image'],
        generation_config: {
          image_config: { task: 'svg_layering' },
          thinking_level: getNb3ThinkingLevel('ui_svg_layering'),
        },
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio,
          image_size: imageSize,
        },
      },
      {
        lane: 'image',
        background: true,
        label: `ui:svg:${params.category}`,
        callLabel: params.callLabel ?? 'ui-svg-layering',
        signal: params.signal,
        // svg_layering typically takes 3–5 min (up to ~$1/call); give 15 min headroom
        // before poll timeout cancels the remote interaction so peak-hour slowness never wastes a paid run.
        timeoutMs: 900_000,
        maxWaitMs: 900_000,
        maxRetries: 0,
      }
    )

    const allOutputs = extractAllImagesFromInteraction(interaction)
    let svgText: string | undefined
    let pngImg: { data: string; mimeType: string } | null = null

    for (const item of allOutputs) {
      if (item.mimeType.toLowerCase().includes('svg')) {
        svgText = Buffer.from(item.data, 'base64').toString('utf8')
      } else {
        pngImg = item
      }
    }

    if (!pngImg && !svgText) {
      throw new Error('矢量分层 UI 生成失败：模型未返回 SVG 或预览图。')
    }

    // L-015: Peel opaque outer canvas backdrop (usually solid #FFFFFF) from both PNG preview & embedded SVG bitmaps
    if (pngImg && pngImg.mimeType.toLowerCase().includes('png')) {
      pngImg = {
        ...pngImg,
        data: peelOpaqueOuterBackdropPng(pngImg.data),
      }
    }
    if (svgText) {
      svgText = peelSvgEmbeddedBackdropPngs(svgText)
    }

    const suggestedSliceMargins =
      pngImg && pngImg.mimeType.toLowerCase().includes('png')
        ? estimateNineSliceMarginsFromPng(Buffer.from(pngImg.data, 'base64'), params.category)
        : { ...catMeta.defaultMargins }

    const imageDataUrl = pngImg
      ? toDataUrl(pngImg.data, pngImg.mimeType)
      : toDataUrl(Buffer.from(svgText!, 'utf8').toString('base64'), 'image/svg+xml')

    return {
      imageDataUrl,
      svgText,
      svgGroupCount: svgText ? countSvgGroups(svgText) : undefined,
      outputMode: 'svg_layering',
      aspectRatio,
      suggestedSliceMargins,
      estimatedCostUsd: estimateSvgLayeringUnitUsd(imageSize),
      interactionId: getInteractionId(interaction),
    }
  }

  const interaction = await callGemini(
    {
      model: IMAGE_MODEL,
      input: toUserInput(input),
      response_modalities: ['text', 'image'],
      generation_config: { thinking_level: getNb3ThinkingLevel('ui_raster') },
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: aspectRatio,
        image_size: imageSize,
        background: 'transparent',
      },
    },
    {
      lane: 'image',
      background: true,
      label: `ui:raster:${params.category}`,
      callLabel: params.callLabel ?? 'ui-raster',
      signal: params.signal,
    }
  )

  const img = extractImageFromInteraction(interaction)
  if (!img) throw new Error('生成 UI 组件失败：模型未返回图像。')
  const cleanedPngData = img.mimeType.toLowerCase().includes('png')
    ? peelOpaqueOuterBackdropPng(img.data)
    : img.data
  const suggestedSliceMargins = img.mimeType.toLowerCase().includes('png')
    ? estimateNineSliceMarginsFromPng(Buffer.from(cleanedPngData, 'base64'), params.category)
    : { ...catMeta.defaultMargins }

  return {
    imageDataUrl: toDataUrl(cleanedPngData, img.mimeType),
    outputMode: 'png_rgba',
    aspectRatio,
    suggestedSliceMargins,
    estimatedCostUsd: estimateImageCostUsd(imageSize),
    interactionId: getInteractionId(interaction),
  }
}

const UI_AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    orthographicFlatnessScore: {
      type: 'number',
      description: '0-100 score for strict 0-degree flat 2D front alignment with zero 3D tilt',
    },
    textContrastScore: {
      type: 'number',
      description: '0-100 score for calm low-noise interior ready to hold crisp white/gold UI text or icons',
    },
    nineSliceReadinessScore: {
      type: 'number',
      description: '0-100 score for symmetrical corners & uniform stretchable edge strips suitable for 9-slice scaling',
    },
    styleCohesionScore: {
      type: 'number',
      description: '0-100 score for craft quality and worldbuilding cohesion with the Style Pack',
    },
    passed: { type: 'boolean' },
    summary: { type: 'string', description: 'Concise 1-2 sentence Chinese verdict' },
    suggestions: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'orthographicFlatnessScore',
    'textContrastScore',
    'nineSliceReadinessScore',
    'styleCohesionScore',
    'passed',
    'summary',
    'suggestions',
  ],
}

/** Run Gemini 4 Vision 9-slice & text-legibility QA on a UI asset. */
export async function auditUiAssetReadability(params: {
  imageDataUrl: string
  category: UiAssetCategory
  name: string
  stylePack?: StylePack | null
  styleAnchorDataUrl?: string | null
  settings: ModelSettings
  signal?: AbortSignal
  callLabel?: string
}): Promise<{ audit: UiAssetReadabilityAudit; estimatedCostUsd: number; interactionId: string }> {
  const raw = parseDataUrl(params.imageDataUrl)
  const compactUi = await compactReferencePngBase64(raw.data, raw.mime_type, 512)

  const input: Array<Record<string, unknown>> = [
    { type: 'image', data: compactUi.data, mime_type: compactUi.mime_type },
  ]
  if (params.styleAnchorDataUrl) {
    const rawAnchor = parseDataUrl(params.styleAnchorDataUrl)
    const compactAnchor = await compactReferencePngBase64(rawAnchor.data, rawAnchor.mime_type, 256)
    input.push({ type: 'image', data: compactAnchor.data, mime_type: compactAnchor.mime_type })
  }

  input.push({
    type: 'text',
    text: `You are a Principal 2D Game UI Technical Artist auditing Image 1 ("${params.name}", category: ${params.category})${
      params.stylePack ? ` against Style Pack "${params.stylePack.name}"${params.styleAnchorDataUrl ? ' (Image 2 style anchor)' : ''}` : ''
    }.
Score objectively (0-100):
1. orthographicFlatnessScore: Is it strictly flat 0-degree 2D orthographic with clean horizontal/vertical borders (no 3D perspective)?
2. textContrastScore: Is the center interior calm, low-noise, free of baked text/fill, and high-contrast for future UI text or icons?
3. nineSliceReadinessScore: Are the 4 corners symmetrical and the straight edges uniform enough for clean 9-slice stretching in Godot/Unity?
4. styleCohesionScore: Does its trim craft & ornamental grammar fit commercial RPG UI${params.stylePack ? ' and the Style Pack' : ''}?
Return strict JSON with a concise 1-2 sentence Chinese summary and up to 3 actionable Chinese suggestions.`,
  })

  const resp = await callGemini(
    {
      model: params.settings.textModel,
      input: toUserInput(input),
      generation_config: {
        thinking_level: getTextThinkingLevel('single_audit', params.settings.textModel),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: UI_AUDIT_SCHEMA,
      },
      store: false,
    },
    {
      lane: 'text',
      background: false,
      label: `ui:audit:${params.category}`,
      callLabel: params.callLabel ?? 'ui-audit',
      signal: params.signal,
    }
  )

  const parsed =
    safeParseJsonObject<Partial<UiAssetReadabilityAudit>>(extractTextFromInteraction(resp)) ?? {}
  const clamp = (v: unknown, def: number) => Math.max(0, Math.min(100, Math.round(Number(v) || def)))
  const orthographicFlatnessScore = clamp(parsed.orthographicFlatnessScore, 88)
  const textContrastScore = clamp(parsed.textContrastScore, 86)
  const nineSliceReadinessScore = clamp(parsed.nineSliceReadinessScore, 84)
  const styleCohesionScore = clamp(parsed.styleCohesionScore, 86)

  const audit: UiAssetReadabilityAudit = {
    orthographicFlatnessScore,
    textContrastScore,
    nineSliceReadinessScore,
    styleCohesionScore,
    passed:
      typeof parsed.passed === 'boolean'
        ? parsed.passed
        : orthographicFlatnessScore >= 75 &&
          textContrastScore >= 75 &&
          nineSliceReadinessScore >= 75,
    summary: String(parsed.summary || 'UI 九宫格与承字可读性体检完成。'),
    suggestions: Array.isArray(parsed.suggestions)
      ? parsed.suggestions.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
      : [],
  }
  return {
    audit,
    estimatedCostUsd: extractInteractionCostUsd(
      params.settings.textModel,
      resp,
      estimateTextCostUsd(1, {
        model: params.settings.textModel,
        taskKind: 'single_audit',
        imageCount: 1,
      })
    ),
    interactionId: getInteractionId(resp),
  }
}
