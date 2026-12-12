/**
 * Shared Playable 8-Direction Animated Character Canvas.
 * Uses the exact same `PlayableCharacterRuntime`, `stepPreviewController`, `compileRuntimeCanvases`,
 * and `drawCharacterFrameOnCanvas` core across `角色工坊`, `场景工坊`, `道具工坊`, `UI 工坊`,
 * and `整包总控台` so character walk/idle/attack animations behave identically everywhere.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Footprints, RotateCcw, Swords, User } from 'lucide-react'
import {
  DIRECTIONS_8,
  resolveWorldMetrics,
  type Direction8,
  type RelightMoodId,
  type SceneLayerAsset,
  type WorldMetricsSpec,
} from '@shared/types'
import { Relight2DRenderer } from '@/lib/relight2d'
import {
  compileRuntimeCanvases,
  DIR_TO_VEC,
  drawCharacterFrameOnCanvas,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import {
  createInitialPreviewState,
  PREVIEW_STATE_LABELS_ZH,
  stepPreviewController,
  type PreviewActionState,
  type PreviewControllerState,
} from '@/lib/previewState'

export type PlayableSceneBackdrop =
  | { kind: 'scene_layers'; layers: SceneLayerAsset[]; isPixelStyle?: boolean }
  | { kind: 'tile'; tileUrl: string; isPixelStyle?: boolean }
  | { kind: 'master_image'; imageUrl: string; isPixelStyle?: boolean }

interface PlayableCharacterCanvasProps {
  runtime: PlayableCharacterRuntime
  backdrop: PlayableSceneBackdrop
  /** Character display multiplier (1.0 = WorldMetrics PPU calibrated size on 960x540 stage) */
  charScale?: number
  worldMetrics?: WorldMetricsSpec
  sceneHeightHeroes?: number
  tileSpanUnits?: number
  showShadow?: boolean
  showHitbox?: boolean
  showRulerOverlay?: boolean
  /** Real-time HD-2D WebGL2 PBR relighting mood ('off' | 'golden' | 'candle' | 'moon') */
  relightMood?: RelightMoodId
  /** Interactive pointer-following lantern point light */
  lanternOn?: boolean
  /** Optional NB3 tangent-space normal map URL */
  relightNormalUrl?: string | null
  /** Optional packed depth(R)+metal(G)+skinFlag(B) map URL */
  relightDepthMetalUrl?: string | null
  /** Disable keyboard listeners when not visible */
  active?: boolean
  /** Optional overlay rendered strictly inside the 16:9 stage box (e.g. HUD + LUT split compare) */
  stageOverlay?: ReactNode
  /** Suppress the default bottom-right keyboard hint badge inside the 16:9 stage box */
  hideFooterHint?: boolean
}

const STAGE_W = 960
const STAGE_H = 540
/** Unified horizontal parallax travel (logical px per 1.0x speed) shared across back & front layers */
const PLAYTEST_PARALLAX_PX = 28

interface BakedCoverLayer {
  canvas: HTMLCanvasElement
  baseDx: number
  baseDy: number
}

/**
 * Pre-bake a cover-fitted backdrop image ONCE into an exact backing-pixel offscreen canvas.
 * Inside the 60fps loop we blit it 1:1 with integer coordinates (`imageSmoothingEnabled = false`),
 * eliminating 4× per-frame high-quality bicubic resampling of 1344×756 PNGs.
 */
function bakeCoverLayer(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  dpr: number,
  bleedScale: number,
  smooth: boolean
): BakedCoverLayer | null {
  const iw = img.naturalWidth || img.width
  const ih = img.naturalHeight || img.height
  if (!iw || !ih) return null
  const baseScale = Math.max(targetW / iw, targetH / ih) * bleedScale
  const dw = Math.max(1, Math.round(iw * baseScale * dpr))
  const dh = Math.max(1, Math.round(ih * baseScale * dpr))
  const off = document.createElement('canvas')
  off.width = dw
  off.height = dh
  const octx = off.getContext('2d')
  if (!octx) return null
  octx.imageSmoothingEnabled = smooth
  if (smooth) octx.imageSmoothingQuality = 'high'
  octx.drawImage(img, 0, 0, dw, dh)
  return {
    canvas: off,
    baseDx: Math.round((targetW * dpr - dw) / 2),
    baseDy: Math.round((targetH * dpr - dh) / 2),
  }
}

function bakeScaledTile(
  img: HTMLImageElement,
  tileLogicalPx: number,
  dpr: number,
  smooth: boolean
): HTMLCanvasElement | null {
  const iw = img.naturalWidth || img.width
  const ih = img.naturalHeight || img.height
  if (!iw || !ih) return null
  const px = Math.max(1, Math.round(tileLogicalPx * dpr))
  const off = document.createElement('canvas')
  off.width = px
  off.height = px
  const octx = off.getContext('2d')
  if (!octx) return null
  octx.imageSmoothingEnabled = smooth
  if (smooth) octx.imageSmoothingQuality = 'high'
  octx.drawImage(img, 0, 0, px, px)
  return off
}

export function PlayableCharacterCanvas({
  runtime,
  backdrop,
  charScale = 1.0,
  worldMetrics,
  sceneHeightHeroes,
  tileSpanUnits,
  showShadow = true,
  showHitbox = false,
  showRulerOverlay = false,
  relightMood = 'off',
  lanternOn = false,
  relightNormalUrl = null,
  relightDepthMetalUrl = null,
  active = true,
  stageOverlay,
  hideFooterHint = false,
}: PlayableCharacterCanvasProps) {
  const stageBoxRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const glCanvasRef = useRef<HTMLCanvasElement>(null)
  const relightRendererRef = useRef<Relight2DRenderer | null>(null)
  const relightMoodRef = useRef<RelightMoodId>(relightMood)
  relightMoodRef.current = relightMood
  const lanternOnRef = useRef<boolean>(lanternOn)
  lanternOnRef.current = lanternOn
  const hasPbrMapsRef = useRef<boolean>(false)
  const lanternTargetRef = useRef<{ x: number; y: number; inside: boolean }>({
    x: 0.45,
    y: 0.42,
    inside: false,
  })
  const lanternSmoothRef = useRef<{ x: number; y: number }>({ x: 0.45, y: 0.42 })
  const [relightFailed, setRelightFailed] = useState(false)
  const dpr = useMemo(() => Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1))), [])
  const resolvedMetrics = useMemo(
    () => worldMetrics ?? runtime.worldMetrics ?? resolveWorldMetrics(null, !runtime.isHdSmooth),
    [worldMetrics, runtime.worldMetrics, runtime.isHdSmooth]
  )
  const effSceneHeroes = Math.max(2.0, Math.min(10.0, sceneHeightHeroes ?? resolvedMetrics.sceneHeightHeroes))
  const effTileSpan = Math.max(1, Math.min(12, tileSpanUnits ?? resolvedMetrics.tileSpanUnits))
  // Mathematical PPU derivation:
  // 1.0H adult body height on the 540px stage = STAGE_H / effSceneHeroes (e.g. 540 / 4.5 = 120px)
  // Full sprite cell height = 1.0H / heroBodyFillRatio (e.g. 120 / 0.625 = 192px)
  const stdBodyStagePx = STAGE_H / effSceneHeroes
  const stdCellStagePx = stdBodyStagePx / Math.max(0.35, resolvedMetrics.heroBodyFillRatio)
  const tileLogicalSize = Math.max(
    96,
    Math.min(360, Math.round(stdBodyStagePx * (effTileSpan / Math.max(1, resolvedMetrics.heroHeightTiles))))
  )

  const {
    canvases: previewCanvasPools,
    lifts: previewLiftPools,
    animatedSets: previewAnimatedSets,
  } = useMemo(
    () => compileRuntimeCanvases(runtime.pools, runtime.footMarginPx),
    [runtime.pools, runtime.footMarginPx]
  )

  const [currentDir, setCurrentDir] = useState<Direction8>('S')
  const [liveState, setLiveState] = useState<PreviewActionState>('idle')
  const [autoWalk, setAutoWalk] = useState(false)

  // Preload backdrop images cleanly whenever backdrop URLs change
  const [loadedImages, setLoadedImages] = useState<Record<string, HTMLImageElement>>({})
  const imageUrlsKey = useMemo(() => {
    if (backdrop.kind === 'tile') return `tile:${backdrop.tileUrl}`
    if (backdrop.kind === 'master_image') return `master:${backdrop.imageUrl}`
    return backdrop.layers
      .filter((l) => l.visible && l.imageUrl)
      .map((l) => `${l.id}:${l.imageUrl}`)
      .join('|')
  }, [backdrop])

  useEffect(() => {
    const urls: string[] = []
    if (backdrop.kind === 'tile' && backdrop.tileUrl) urls.push(backdrop.tileUrl)
    else if (backdrop.kind === 'master_image' && backdrop.imageUrl) urls.push(backdrop.imageUrl)
    else if (backdrop.kind === 'scene_layers') {
      for (const l of backdrop.layers) {
        if (l.visible && l.imageUrl) urls.push(l.imageUrl)
      }
    }

    let cancelled = false
    Promise.all(
      urls.map(
        (url) =>
          new Promise<[string, HTMLImageElement] | null>((resolve) => {
            const img = new Image()
            img.crossOrigin = 'anonymous'
            img.onload = () => resolve([url, img])
            img.onerror = () => resolve(null)
            img.src = url
          })
      )
    ).then((entries) => {
      if (cancelled) return
      const next: Record<string, HTMLImageElement> = {}
      for (const item of entries) {
        if (item) next[item[0]] = item[1]
      }
      setLoadedImages(next)
    })

    return () => {
      cancelled = true
    }
  }, [imageUrlsKey])

  // Pre-bake backdrop layers / tile / master ONCE at exact physical canvas dimensions (0 per-frame resampling)
  const bakedBackdrop = useMemo(() => {
    const bgSmooth = !(backdrop.isPixelStyle ?? false)
    if (backdrop.kind === 'tile') {
      const img = loadedImages[backdrop.tileUrl]
      return {
        kind: 'tile' as const,
        tileCanvas: img ? bakeScaledTile(img, tileLogicalSize, dpr, bgSmooth) : null,
      }
    }
    if (backdrop.kind === 'master_image') {
      const img = loadedImages[backdrop.imageUrl]
      return {
        kind: 'master_image' as const,
        master: img ? bakeCoverLayer(img, STAGE_W, STAGE_H, dpr, 1, bgSmooth) : null,
      }
    }
    const backLayers: { baked: BakedCoverLayer; parallaxSpeed: number }[] = []
    const frontLayers: { baked: BakedCoverLayer; parallaxSpeed: number }[] = []
    let maxParallaxSpeed = 1.0
    for (const layer of backdrop.layers) {
      if (layer.visible && layer.parallaxSpeed > maxParallaxSpeed) {
        maxParallaxSpeed = layer.parallaxSpeed
      }
    }
    // Dynamic bleedScale guarantees zero exposed black edges at maximum camera travel
    const maxShiftPx = Math.ceil(PLAYTEST_PARALLAX_PX * maxParallaxSpeed)
    const safeBleedScale = Math.max(1.12, (STAGE_W + maxShiftPx * 2 + 12) / STAGE_W)

    for (const layer of backdrop.layers) {
      if (!layer.visible || !layer.imageUrl) continue
      const img = loadedImages[layer.imageUrl]
      if (!img) continue
      const baked = bakeCoverLayer(img, STAGE_W, STAGE_H, dpr, safeBleedScale, bgSmooth)
      if (!baked) continue
      if (layer.inFrontOfCharacter) {
        frontLayers.push({ baked, parallaxSpeed: layer.parallaxSpeed })
      } else {
        backLayers.push({ baked, parallaxSpeed: layer.parallaxSpeed })
      }
    }
    return {
      kind: 'scene_layers' as const,
      backLayers,
      frontLayers,
    }
  }, [backdrop, loadedImages, dpr, tileLogicalSize])

  // Real-time 60fps controller refs + on-demand wake trigger (0% CPU when static idle or off-screen)
  const keysRef = useRef<Set<string>>(new Set())
  const autoWalkRef = useRef(false)
  const attackPendingRef = useRef(false)
  const forceIdlePendingRef = useRef(false)
  const wakeLoopRef = useRef<(() => void) | null>(null)
  const ctrlRef = useRef<PreviewControllerState>(createInitialPreviewState('S'))
  const posRef = useRef({ x: STAGE_W / 2, y: Math.round(STAGE_H * 0.78) })
  const tileScrollRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    autoWalkRef.current = autoWalk
    if (autoWalk) wakeLoopRef.current?.()
  }, [autoWalk])

  // Keyboard listener (WASD / Arrows + J/Space Attack) — unified ergonomics across all playtest stages
  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
      ) {
        return
      }
      const key = e.key.toLowerCase()
      const isMoveKey = [
        'w',
        'a',
        's',
        'd',
        'arrowup',
        'arrowdown',
        'arrowleft',
        'arrowright',
      ].includes(key)

      if (isMoveKey) {
        if (key.startsWith('arrow') && target?.closest('[role="tablist"]')) return
        if (key.startsWith('arrow')) e.preventDefault()
        keysRef.current.add(key)
        if (autoWalkRef.current) {
          autoWalkRef.current = false
          setAutoWalk(false)
        }
        wakeLoopRef.current?.()
        return
      }

      if (key === 'j' && !e.repeat) {
        attackPendingRef.current = true
        wakeLoopRef.current?.()
        return
      }

      if (key === ' ' && !e.repeat) {
        if (target?.closest('button, a, [role="tab"], [role="button"], input, textarea, select')) {
          return
        }
        e.preventDefault()
        attackPendingRef.current = true
        wakeLoopRef.current?.()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase())
      wakeLoopRef.current?.()
    }
    const onBlur = () => {
      keysRef.current.clear()
      wakeLoopRef.current?.()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      keysRef.current.clear()
    }
  }, [active])

  // Main animation & compositing loop:
  // - Pre-baked 1:1 layer blits (0 per-frame resampling)
  // - Dirty-frame skipping (0 redraws when frame & position are unchanged)
  // - Sleeps at 0% CPU on static idle, off-screen (IntersectionObserver), or hidden tab
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let lastMode: PreviewActionState = ctrlRef.current.mode
    let lastDir: Direction8 = ctrlRef.current.direction
    let lastRenderSig = ''
    let inViewport = true
    let pageVisible = typeof document === 'undefined' ? true : !document.hidden

    const fpsByState: Record<PreviewActionState, number> = {
      idle: runtime.pools.idle.fps,
      walk: runtime.pools.walk.fps,
      attack: runtime.pools.attack.fps,
    }
    const hasRealFrames = (state: PreviewActionState, dir: Direction8) =>
      previewAnimatedSets[state].has(dir)

    const cancelPending = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const scheduleFrame = () => {
      if (rafId !== 0 || !active || !inViewport || !pageVisible) return
      lastTs = performance.now()
      rafId = requestAnimationFrame(loop)
    }

    const loop = (ts: number) => {
      rafId = 0
      if (!active || !inViewport || !pageVisible) return

      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000))
      lastTs = ts

      let dx = 0
      let dy = 0
      const k = keysRef.current
      if (k.has('w') || k.has('arrowup')) dy -= 1
      if (k.has('s') || k.has('arrowdown')) dy += 1
      if (k.has('a') || k.has('arrowleft')) dx -= 1
      if (k.has('d') || k.has('arrowright')) dx += 1

      if (dx === 0 && dy === 0 && autoWalkRef.current) {
        dx = DIR_TO_VEC[ctrlRef.current.direction].dx
        dy = DIR_TO_VEC[ctrlRef.current.direction].dy
      }

      const attackTriggered = attackPendingRef.current
      attackPendingRef.current = false
      const forceIdle = forceIdlePendingRef.current
      forceIdlePendingRef.current = false

      const stepped = stepPreviewController(ctrlRef.current, {
        dt,
        dx,
        dy,
        attackTriggered,
        forceIdle,
        fpsByState,
        frameCount: runtime.frameCount,
        hasRealFrames,
      })
      ctrlRef.current = stepped.state

      const baseDrawPx = Math.round(stdCellStagePx * charScale)
      const drawW = baseDrawPx
      const drawH = baseDrawPx

      if (stepped.shouldTranslate) {
        const speed = 185 * dt
        if (backdrop.kind === 'tile') {
          tileScrollRef.current.x -= stepped.moveVx * speed
          tileScrollRef.current.y -= stepped.moveVy * speed
          posRef.current.x = Math.max(
            STAGE_W * 0.28,
            Math.min(STAGE_W * 0.72, posRef.current.x + stepped.moveVx * speed * 0.25)
          )
          posRef.current.y = Math.max(
            STAGE_H * 0.48,
            Math.min(STAGE_H * 0.86, posRef.current.y + stepped.moveVy * speed * 0.25)
          )
        } else {
          posRef.current.x += stepped.moveVx * speed
          posRef.current.y += stepped.moveVy * speed
          const padX = Math.round(drawW * 0.45)
          if (autoWalkRef.current) {
            if (posRef.current.x >= STAGE_W - padX - 40 && stepped.moveVx > 0) {
              ctrlRef.current = { ...ctrlRef.current, direction: 'W' }
            } else if (posRef.current.x <= padX + 40 && stepped.moveVx < 0) {
              ctrlRef.current = { ...ctrlRef.current, direction: 'E' }
            }
          }
          posRef.current.x = Math.max(padX, Math.min(STAGE_W - padX, posRef.current.x))
          posRef.current.y = Math.max(
            Math.round(STAGE_H * 0.52),
            Math.min(STAGE_H - 22, posRef.current.y)
          )
        }
      }

      if (stepped.state.mode !== lastMode) {
        lastMode = stepped.state.mode
        setLiveState(stepped.state.mode)
      }
      if (stepped.state.direction !== lastDir) {
        lastDir = stepped.state.direction
        setCurrentDir(stepped.state.direction)
      }

      const dir = stepped.state.direction
      const mode = stepped.state.mode
      const pxX = Math.round(posRef.current.x * dpr)
      const pxY = Math.round(posRef.current.y * dpr)
      const tileX = Math.round(tileScrollRef.current.x * dpr)
      const tileY = Math.round(tileScrollRef.current.y * dpr)
      const renderSig = `${mode}|${dir}|${stepped.frameIndex}|${stepped.isStaticFallback ? 1 : 0}|${pxX},${pxY}|${tileX},${tileY}`

      if (renderSig !== lastRenderSig) {
        lastRenderSig = renderSig
        const dirFrames = previewCanvasPools[mode][dir] || []
        const sprite =
          dirFrames[stepped.frameIndex] ??
          dirFrames[0] ??
          previewCanvasPools.idle[dir]?.[0] ??
          previewCanvasPools.idle.S?.[0]
        const liftNorm = stepped.isStaticFallback
          ? 0
          : (previewLiftPools[mode][dir]?.[stepped.frameIndex] ?? 0)

        const backingW = STAGE_W * dpr
        const backingH = STAGE_H * dpr
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.fillStyle = '#090C12'
        ctx.fillRect(0, 0, backingW, backingH)

        const camShiftNorm = (posRef.current.x - STAGE_W / 2) / (STAGE_W / 2)

        // 1. Render Pre-Baked Background Layers (1:1 integer pixel copy, zero resampling!)
        ctx.imageSmoothingEnabled = false
        if (bakedBackdrop.kind === 'tile') {
          const tileCanvas = bakedBackdrop.tileCanvas
          if (tileCanvas) {
            const tilePx = tileCanvas.width
            const ox = ((tileX % tilePx) + tilePx) % tilePx
            const oy = ((tileY % tilePx) + tilePx) % tilePx
            for (let ty = oy - tilePx; ty < backingH + tilePx; ty += tilePx) {
              for (let tx = ox - tilePx; tx < backingW + tilePx; tx += tilePx) {
                ctx.drawImage(tileCanvas, tx, ty)
              }
            }
          }
        } else if (bakedBackdrop.kind === 'master_image') {
          if (bakedBackdrop.master) {
            ctx.drawImage(
              bakedBackdrop.master.canvas,
              bakedBackdrop.master.baseDx,
              bakedBackdrop.master.baseDy
            )
          }
        } else {
          for (const item of bakedBackdrop.backLayers) {
            const shiftPx = Math.round(
              -camShiftNorm * PLAYTEST_PARALLAX_PX * item.parallaxSpeed * dpr
            )
            ctx.drawImage(item.baked.canvas, item.baked.baseDx + shiftPx, item.baked.baseDy)
          }
        }

        // 2. Render Playable 8-Direction Animated Character (EXACT shared renderer!)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        if (runtime.hasSprite) {
          drawCharacterFrameOnCanvas(ctx, {
            sprite,
            x: posRef.current.x,
            y: posRef.current.y,
            drawW,
            drawH,
            frameSize: runtime.frameSize,
            dpr,
            isHdSmooth: runtime.isHdSmooth,
            liftNorm,
            showShadow,
            showHitbox,
          })
        }

        // 3. Render Pre-Baked Foreground Occlusion Layers (IN FRONT OF character!)
        if (bakedBackdrop.kind === 'scene_layers' && bakedBackdrop.frontLayers.length > 0) {
          ctx.setTransform(1, 0, 0, 1, 0, 0)
          ctx.imageSmoothingEnabled = false
          for (const item of bakedBackdrop.frontLayers) {
            const shiftPx = Math.round(
              -camShiftNorm * PLAYTEST_PARALLAX_PX * item.parallaxSpeed * dpr
            )
            ctx.drawImage(item.baked.canvas, item.baked.baseDx + shiftPx, item.baked.baseDy)
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        }

        // 3.5 Optional PPU World Ruler Overlay (0.0H ground + 1.0H adult hero height + tile unit grid)
        if (showRulerOverlay) {
          const tileStep = Math.max(
            24,
            Math.round((stdBodyStagePx / Math.max(1, resolvedMetrics.heroHeightTiles)) * charScale)
          )
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)'
          ctx.lineWidth = 1
          for (let gx = 0; gx <= STAGE_W; gx += tileStep) {
            ctx.beginPath()
            ctx.moveTo(gx + 0.5, 0)
            ctx.lineTo(gx + 0.5, STAGE_H)
            ctx.stroke()
          }
          for (let gy = 0; gy <= STAGE_H; gy += tileStep) {
            ctx.beginPath()
            ctx.moveTo(0, gy + 0.5)
            ctx.lineTo(STAGE_W, gy + 0.5)
            ctx.stroke()
          }

          const footY = posRef.current.y
          const stdCrownY = footY - stdBodyStagePx * charScale
          const x0 = Math.max(16, posRef.current.x - 120)
          const x1 = Math.min(STAGE_W - 16, posRef.current.x + 120)

          ctx.strokeStyle = 'rgba(34, 211, 238, 0.9)'
          ctx.setLineDash([5, 4])
          ctx.lineWidth = 1.25
          ctx.beginPath()
          ctx.moveTo(x0, footY)
          ctx.lineTo(x1, footY)
          ctx.stroke()

          ctx.strokeStyle = 'rgba(251, 191, 36, 0.92)'
          ctx.beginPath()
          ctx.moveTo(x0, stdCrownY)
          ctx.lineTo(x1, stdCrownY)
          ctx.stroke()
          ctx.setLineDash([])

          ctx.font = '600 10px "JetBrains Mono", monospace'
          ctx.fillStyle = 'rgba(11, 14, 20, 0.85)'
          ctx.fillRect(x1 - 78, stdCrownY - 15, 78, 14)
          ctx.fillStyle = '#FCD34D'
          ctx.fillText(`1.0H (${effSceneHeroes.toFixed(1)}H幕)`, x1 - 74, stdCrownY - 5)

          ctx.fillStyle = 'rgba(11, 14, 20, 0.85)'
          ctx.fillRect(x0, footY - 15, 76, 14)
          ctx.fillStyle = '#67E8F9'
          ctx.fillText(`1格=${resolvedMetrics.tileUnitPx}px`, x0 + 4, footY - 5)
        }

        // 4. Unified Studio HUD Readout (top-left, only when a playable character sprite is loaded)
        if (runtime.hasSprite) {
          const hudColor =
            mode === 'attack' ? '#F59E0B' : mode === 'walk' ? '#22D3EE' : '#34D399'
          const stateText = PREVIEW_STATE_LABELS_ZH[mode]
          const hudLabel = stepped.isStaticFallback
            ? `DIR:${dir.padEnd(2, ' ')}  ${stateText} · 静态8向`
            : `DIR:${dir.padEnd(2, ' ')}  ${stateText}  F${stepped.frameIndex + 1}/${runtime.frameCount}`

          ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
          ctx.fillRect(12, 12, 248, 28)
          ctx.fillStyle = hudColor
          ctx.font = '600 12px "JetBrains Mono", monospace'
          ctx.fillText(hudLabel, 20, 30)
        }
      }

      // 5. Optional WebGL2 Real-Time HD-2D PBR Relighting Pass (0 overhead when mood === 'off')
      const curMood = relightMoodRef.current
      if (curMood !== 'off' && relightRendererRef.current) {
        const tSec = ts * 0.001
        const tx = lanternTargetRef.current.inside
          ? lanternTargetRef.current.x
          : 0.5 + 0.22 * Math.cos(tSec * 0.72)
        const ty = lanternTargetRef.current.inside
          ? lanternTargetRef.current.y
          : 0.36 + 0.14 * Math.sin(tSec * 0.72)
        const smK = 1 - Math.exp(-dt * 11)
        lanternSmoothRef.current.x += (tx - lanternSmoothRef.current.x) * smK
        lanternSmoothRef.current.y += (ty - lanternSmoothRef.current.y) * smK
        try {
          relightRendererRef.current.render(canvas, STAGE_W * dpr, STAGE_H * dpr, {
            mood: curMood,
            lanternOn: lanternOnRef.current,
            lanternX: lanternSmoothRef.current.x,
            lanternY: lanternSmoothRef.current.y,
            timeSec: tSec,
            hasMaps: hasPbrMapsRef.current,
          })
        } catch {
          // Graceful fallback to raw 2D canvas if GPU context lost
        }
      }

      // Sleep at 0% CPU when completely stationary on a static frame; any input wakes immediately!
      const isStaticIdleSleep =
        curMood === 'off' &&
        mode === 'idle' &&
        stepped.isStaticFallback &&
        !stepped.shouldTranslate &&
        keysRef.current.size === 0 &&
        !autoWalkRef.current &&
        !attackPendingRef.current &&
        !forceIdlePendingRef.current

      if (!isStaticIdleSleep) {
        rafId = requestAnimationFrame(loop)
      }
    }

    wakeLoopRef.current = () => {
      lastRenderSig = ''
      scheduleFrame()
    }

    const onVisibilityChange = () => {
      pageVisible = !document.hidden
      if (!pageVisible) cancelPending()
      else scheduleFrame()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    let io: IntersectionObserver | null = null
    const box = stageBoxRef.current
    if (box && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          const visible = entries.some((e) => e.isIntersecting)
          inViewport = visible
          if (!visible) cancelPending()
          else scheduleFrame()
        },
        { rootMargin: '150px' }
      )
      io.observe(box)
    }

    scheduleFrame()
    return () => {
      wakeLoopRef.current = null
      cancelPending()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      io?.disconnect()
    }
  }, [
    active,
    runtime,
    backdrop.kind,
    bakedBackdrop,
    previewCanvasPools,
    previewLiftPools,
    previewAnimatedSets,
    charScale,
    stdCellStagePx,
    stdBodyStagePx,
    effSceneHeroes,
    resolvedMetrics,
    showShadow,
    showHitbox,
    showRulerOverlay,
    dpr,
  ])

  const triggerIdle = () => {
    autoWalkRef.current = false
    setAutoWalk(false)
    keysRef.current.clear()
    forceIdlePendingRef.current = true
    wakeLoopRef.current?.()
  }

  const toggleWalk = () => {
    setAutoWalk((prev) => {
      const next = !prev
      autoWalkRef.current = next
      if (next) {
        // Default to an animated walk direction (e.g. E) if current direction has no walk frames
        if (!previewAnimatedSets.walk.has(ctrlRef.current.direction) && runtime.pools.walk.animatedDirs.length > 0) {
          const best = runtime.pools.walk.animatedDirs[0]
          ctrlRef.current = { ...ctrlRef.current, direction: best }
          setCurrentDir(best)
        }
      } else {
        forceIdlePendingRef.current = true
      }
      wakeLoopRef.current?.()
      return next
    })
  }

  const triggerAttack = () => {
    attackPendingRef.current = true
    wakeLoopRef.current?.()
  }

  const resetPosition = () => {
    posRef.current = { x: STAGE_W / 2, y: Math.round(STAGE_H * 0.78) }
    tileScrollRef.current = { x: 0, y: 0 }
    ctrlRef.current = createInitialPreviewState('S')
    autoWalkRef.current = false
    setAutoWalk(false)
    setCurrentDir('S')
    setLiveState('idle')
    wakeLoopRef.current?.()
  }

    const faceDirection = (dir: Direction8) => {
    ctrlRef.current = { ...ctrlRef.current, direction: dir }
    setCurrentDir(dir)
    wakeLoopRef.current?.()
  }

  // Lazy-init WebGL2 Relight2DRenderer when user activates a lighting mood
  useEffect(() => {
    if (relightMood === 'off') {
      return
    }
    const glCanvas = glCanvasRef.current
    if (!glCanvas) return
    if (!relightRendererRef.current) {
      try {
        relightRendererRef.current = new Relight2DRenderer(glCanvas)
        setRelightFailed(false)
      } catch {
        setRelightFailed(true)
        return
      }
    }
    wakeLoopRef.current?.()
  }, [relightMood, lanternOn])

  useEffect(() => {
    return () => {
      relightRendererRef.current?.dispose()
      relightRendererRef.current = null
    }
  }, [])

  // Upload optional NB3 PBR maps (normals.png + depth_metal.png) into WebGL2 textures when available
  useEffect(() => {
    if (!relightNormalUrl || !relightDepthMetalUrl) {
      hasPbrMapsRef.current = false
      return
    }
    let cancelled = false
    const loadImg = (url: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image()
        im.crossOrigin = 'anonymous'
        im.onload = () => resolve(im)
        im.onerror = () => reject(new Error('load failed'))
        im.src = url
      })
    Promise.all([loadImg(relightNormalUrl), loadImg(relightDepthMetalUrl)])
      .then(([nImg, dmImg]) => {
        if (cancelled) return
        relightRendererRef.current?.uploadMaps(nImg, dmImg)
        hasPbrMapsRef.current = true
        wakeLoopRef.current?.()
      })
      .catch(() => {
        if (!cancelled) hasPbrMapsRef.current = false
      })
    return () => {
      cancelled = true
    }
  }, [relightNormalUrl, relightDepthMetalUrl, relightMood])

  return (
    <div className="space-y-2.5">
      {/* Unified 3-State + 8-Direction Interactive Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="场景内三状态切换预览"
            className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={liveState === 'idle'}
              onClick={triggerIdle}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                liveState === 'idle'
                  ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  previewAnimatedSets.idle.has(currentDir) ? 'bg-emerald-400' : 'bg-slate-600'
                }`}
              />
              <User className="h-3 w-3" aria-hidden="true" />
              <span>待机</span>
            </button>
            <button
              type="button"
              aria-pressed={liveState === 'walk'}
              onClick={toggleWalk}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                liveState === 'walk'
                  ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  previewAnimatedSets.walk.has(currentDir) ? 'bg-cyan-400' : 'bg-slate-600'
                }`}
              />
              <Footprints className="h-3 w-3" aria-hidden="true" />
              <span>{autoWalk ? '行走中' : '行走'}</span>
            </button>
            <button
              type="button"
              aria-pressed={liveState === 'attack'}
              onClick={triggerAttack}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                liveState === 'attack'
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  previewAnimatedSets.attack.has(currentDir) ? 'bg-amber-400' : 'bg-slate-600'
                }`}
              />
              <Swords className="h-3 w-3" aria-hidden="true" />
              <span>攻击</span>
              <kbd className="rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-300">J</kbd>
            </button>
          </div>

          <button
            type="button"
            onClick={resetPosition}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>复位</span>
          </button>
        </div>

        {/* 8-Direction Quick Facing Strip (green dot = animated walk ready on that angle) */}
        <div className="flex flex-wrap items-center gap-1 text-[11px]">
          <span className="mr-1 text-slate-500">朝向</span>
          {DIRECTIONS_8.map((d) => {
            const hasAnim =
              previewAnimatedSets.walk.has(d) ||
              previewAnimatedSets.idle.has(d) ||
              previewAnimatedSets.attack.has(d)
            const selected = currentDir === d
            return (
              <button
                key={d}
                type="button"
                aria-pressed={selected}
                onClick={() => faceDirection(d)}
                title={hasAnim ? `${d} 向已生成真实动画帧` : `${d} 向以静态 8 向展示`}
                className={`inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                  selected
                    ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    hasAnim ? 'bg-emerald-400' : 'bg-slate-600'
                  }`}
                />
                <span>{d}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Unified 16:9 Playable Canvas */}
      <div
        ref={stageBoxRef}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          if (!r.width || !r.height) return
          lanternTargetRef.current = {
            x: Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / r.width)),
            y: Math.max(0.02, Math.min(0.98, (e.clientY - r.top) / r.height)),
            inside: true,
          }
        }}
        onPointerLeave={() => {
          lanternTargetRef.current.inside = false
        }}
        className="pf-contain-widget relative mx-auto aspect-video w-full max-w-[854px] overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]"
      >
        <canvas
          ref={canvasRef}
          width={STAGE_W * dpr}
          height={STAGE_H * dpr}
          className="h-full w-full object-contain"
        />
        <canvas
          ref={glCanvasRef}
          width={STAGE_W * dpr}
          height={STAGE_H * dpr}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 h-full w-full object-contain ${
            relightMood !== 'off' && !relightFailed ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {stageOverlay}
        {!hideFooterHint && (
          <div className="pointer-events-none absolute right-3 bottom-3 rounded-md border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-[10px] text-slate-300 backdrop-blur-xs">
            {relightMood !== 'off' && lanternOn
              ? '移动鼠标引导提灯实时打光 · WASD 走动 · J 攻击'
              : 'WASD / 方向键 8 向跑动 · J 攻击 · 与角色工坊共用同一动画引擎'}
          </div>
        )}
      </div>
    </div>
  )
}
