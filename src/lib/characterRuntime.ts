/**
 * Unified Playable Character Animation Runtime (Single Source of Truth).
 * Shared across `角色工坊` (`CharacterWorkshop`), `场景工坊` (`SceneWorkshop`),
 * `道具与图标工坊` (`PropWorkshop`), `UI 工坊` (`UiWorkshop`), and `整包总控台` (`BundleWorkshop`)
 * so every workshop renders identical 8-direction walk/idle/attack animations, foot-baseline
 * shadows, mirroring, and static 8-dir fallback.
 */

import {
  DIRECTIONS_8,
  type Direction8,
  type WorldMetricsSpec,
} from '@shared/types'
import { getOpaqueBBox, type PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from './pixelEngine'
import { resolveAnimatedDirections, type PreviewActionState } from './previewState'

export interface PlayableActionPool {
  framesByDir: Record<Direction8, PixelBuffer[]>
  animatedDirs: Direction8[]
  fps: number
}

export interface PlayableCharacterRuntime {
  characterId: string | null
  name: string
  /** True when at least one real sprite frame/anchor exists (false when pools contain only transparent blank placeholders) */
  hasSprite: boolean
  frameSize: number
  frameCount: number
  isHdSmooth: boolean
  footMarginPx: number
  /** Character height multiplier relative to 1.0x standard adult hero */
  heightScale: number
  /** Locked head-to-foot body height in pixels inside standard `frameSize` */
  canonicalBodyPx: number
  /** WorldMetricsSpec used to lock character body scale */
  worldMetrics: WorldMetricsSpec
  /** Per-action frame size (supports 1.5x/2x expanded combat canvases while preserving identical body height) */
  actionFrameSizes: Record<PreviewActionState, number>
  pools: Record<PreviewActionState, PlayableActionPool>
}

export interface CompiledRuntimeCanvases {
  canvases: Record<PreviewActionState, Record<Direction8, HTMLCanvasElement[]>>
  lifts: Record<PreviewActionState, Record<Direction8, number[]>>
  animatedSets: Record<PreviewActionState, Set<Direction8>>
}

export const DIR_TO_VEC: Record<Direction8, { dx: number; dy: number }> = {
  S: { dx: 0, dy: 1 },
  SW: { dx: -0.7071, dy: 0.7071 },
  W: { dx: -1, dy: 0 },
  NW: { dx: -0.7071, dy: -0.7071 },
  N: { dx: 0, dy: -1 },
  NE: { dx: 0.7071, dy: -0.7071 },
  E: { dx: 1, dy: 0 },
  SE: { dx: 0.7071, dy: 0.7071 },
}

export { resolveAnimatedDirections }

// WeakMap cache of immutable frame bottom-foot Y (`getOpaqueBBox(b)?.maxY ?? null`) so mounting
// CharacterWorkshop or PlayableCharacterCanvas never rescans 192 frames (16M+ pixels!) on tab switch.
const frameOpaqueMaxYCache = new WeakMap<PixelBuffer, number | null>()

function getCachedOpaqueMaxY(buf: PixelBuffer): number | null {
  if (frameOpaqueMaxYCache.has(buf)) {
    return frameOpaqueMaxYCache.get(buf) ?? null
  }
  const bbox = getOpaqueBBox(buf)
  const maxY = bbox ? bbox.maxY : null
  frameOpaqueMaxYCache.set(buf, maxY)
  return maxY
}

/**
 * Pre-convert all 3 action pools of a `PlayableCharacterRuntime` into deduplicated offscreen
 * HTMLCanvases + normalized vertical jump lift ratios + animated direction sets.
 */
export function compileRuntimeCanvases(
  pools: Record<PreviewActionState, PlayableActionPool>,
  footMarginPx: number
): CompiledRuntimeCanvases {
  const canvasCache = new Map<PixelBuffer, HTMLCanvasElement>()
  const liftCache = new Map<PixelBuffer, number>()

  const convertPool = (pool: PlayableActionPool) => {
    const canvases = {} as Record<Direction8, HTMLCanvasElement[]>
    const lifts = {} as Record<Direction8, number[]>
    for (const dir of DIRECTIONS_8) {
      const bufs = pool.framesByDir[dir] || []
      canvases[dir] = bufs.map((b) => {
        let c = canvasCache.get(b)
        if (!c) {
          c = pixelBufferToCanvas(b)
          canvasCache.set(b, c)
        }
        return c
      })
      lifts[dir] = bufs.map((b) => {
        const cached = liftCache.get(b)
        if (cached !== undefined) return cached
        const maxY = getCachedOpaqueMaxY(b)
        const floorY = Math.max(1, b.height - 1 - footMarginPx)
        const lift =
          maxY !== null
            ? Math.max(0, Math.min(1, (floorY - maxY) / Math.max(1, b.height * 0.45)))
            : 0
        liftCache.set(b, lift)
        return lift
      })
    }
    return { canvases, lifts, animatedSet: new Set<Direction8>(pool.animatedDirs) }
  }

  const idle = convertPool(pools.idle)
  const walk = convertPool(pools.walk)
  const attack = convertPool(pools.attack)
  return {
    canvases: {
      idle: idle.canvases,
      walk: walk.canvases,
      attack: attack.canvases,
    },
    lifts: {
      idle: idle.lifts,
      walk: walk.lifts,
      attack: attack.lifts,
    },
    animatedSets: {
      idle: idle.animatedSet,
      walk: walk.animatedSet,
      attack: attack.animatedSet,
    },
  }
}

/**
 * Shared canvas renderer for one playable character frame: contact ground shadow (reacting to jump
 * lift), feet-aligned sprite draw (smooth HD or crisp nearest-neighbor pixel), and optional hitbox.
 */
export function drawCharacterFrameOnCanvas(
  ctx: CanvasRenderingContext2D,
  params: {
    sprite?: HTMLCanvasElement
    x: number
    y: number
    drawW: number
    drawH: number
    frameSize: number
    dpr: number
    isHdSmooth: boolean
    liftNorm?: number
    showShadow?: boolean
    showHitbox?: boolean
  }
): void {
  const {
    sprite,
    x,
    y,
    drawW,
    drawH,
    frameSize,
    dpr,
    isHdSmooth,
    liftNorm = 0,
    showShadow = true,
    showHitbox = false,
  } = params

  // If this action uses an expanded 1.5x/2x square canvas (e.g. wide spear/slash 384px or 512px vs standard 256px),
  // scale draw box proportionally so the character's physical head-to-foot body size stays 100% locked!
  const spriteRatio = sprite && frameSize > 0 ? sprite.width / frameSize : 1
  const effDrawW = drawW * spriteRatio
  const effDrawH = drawH * spriteRatio
  const footPadLogical =
    (isHdSmooth && frameSize >= 256 ? 4 : 2) * (drawH / Math.max(1, frameSize))
  const drawX = Math.round((x - effDrawW / 2) * dpr) / dpr
  const drawY = Math.round((y - effDrawH + footPadLogical) * dpr) / dpr

  if (showShadow && sprite) {
    const shScale = Math.max(0.45, 1 - liftNorm * 0.5)
    const shAlpha = Math.max(0.14, 0.36 - liftNorm * 0.2)
    ctx.fillStyle = `rgba(0, 0, 0, ${shAlpha.toFixed(3)})`
    ctx.beginPath()
    ctx.ellipse(x, y - 2, drawW * 0.27 * shScale, drawH * 0.09 * shScale, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  if (sprite) {
    ctx.imageSmoothingEnabled = isHdSmooth
    if (isHdSmooth) ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(sprite, drawX, drawY, effDrawW, effDrawH)
  }

  if (showHitbox) {
    ctx.strokeStyle = '#22D3EE'
    ctx.lineWidth = 1.5
    ctx.strokeRect(drawX + 0.5, drawY + 0.5, effDrawW - 1, effDrawH - 1)
    ctx.fillStyle = '#F59E0B'
    ctx.fillRect(x - 2, y - 2, 4, 4)
  }
}
