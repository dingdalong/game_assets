/**
 * Shared Playable 8-Direction Animated Character Canvas.
 * Uses the exact same `PlayableCharacterRuntime`, `stepPreviewController`, `compileRuntimeCanvases`,
 * and `drawCharacterFrameOnCanvas` core as `AnimationStudioStage` so character walk/idle/attack
 * animations behave identically across `角色工坊`, `场景工坊`, and future `UI 工坊`.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Footprints, RotateCcw, Swords, User } from 'lucide-react'
import { DIRECTIONS_8, type Direction8, type SceneLayerAsset } from '@shared/types'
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
  /** Character display multiplier (1.0 = default ~168px tall on 960x540 stage) */
  charScale?: number
  showShadow?: boolean
  showHitbox?: boolean
  /** Disable keyboard listeners when not visible */
  active?: boolean
}

const STAGE_W = 960
const STAGE_H = 540

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  shiftX = 0,
  bleedScale = 1
) {
  const iw = img.naturalWidth || img.width
  const ih = img.naturalHeight || img.height
  if (!iw || !ih) return
  const baseScale = Math.max(targetW / iw, targetH / ih) * bleedScale
  const dw = iw * baseScale
  const dh = ih * baseScale
  const dx = (targetW - dw) / 2 + shiftX
  const dy = (targetH - dh) / 2
  ctx.drawImage(img, dx, dy, dw, dh)
}

export function PlayableCharacterCanvas({
  runtime,
  backdrop,
  charScale = 1.0,
  showShadow = true,
  showHitbox = false,
  active = true,
}: PlayableCharacterCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dpr = useMemo(() => Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1))), [])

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

  // Real-time 60fps controller refs
  const keysRef = useRef<Set<string>>(new Set())
  const autoWalkRef = useRef(false)
  const attackPendingRef = useRef(false)
  const forceIdlePendingRef = useRef(false)
  const ctrlRef = useRef<PreviewControllerState>(createInitialPreviewState('S'))
  const posRef = useRef({ x: STAGE_W / 2, y: Math.round(STAGE_H * 0.78) })
  const tileScrollRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    autoWalkRef.current = autoWalk
  }, [autoWalk])

  // Keyboard listener (WASD / Arrows + J/Space Attack) — identical ergonomics to AnimationStudioStage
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
        return
      }

      if (key === 'j' && !e.repeat) {
        attackPendingRef.current = true
        return
      }

      if (key === ' ' && !e.repeat) {
        if (target?.closest('button, a, [role="tab"], [role="button"], input, textarea, select')) {
          return
        }
        e.preventDefault()
        attackPendingRef.current = true
      }
    }
    const onKeyUp = (e: KeyboardEvent) => keysRef.current.delete(e.key.toLowerCase())
    const onBlur = () => keysRef.current.clear()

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

  // Main 60fps animation & compositing loop
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let lastMode: PreviewActionState = ctrlRef.current.mode
    let lastDir: Direction8 = ctrlRef.current.direction

    const fpsByState: Record<PreviewActionState, number> = {
      idle: runtime.pools.idle.fps,
      walk: runtime.pools.walk.fps,
      attack: runtime.pools.attack.fps,
    }
    const hasRealFrames = (state: PreviewActionState, dir: Direction8) =>
      previewAnimatedSets[state].has(dir)

    const loop = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000)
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

      const baseDrawPx = Math.round(176 * charScale)
      const drawW = baseDrawPx
      const drawH = baseDrawPx

      if (stepped.shouldTranslate) {
        const speed = 185 * dt
        if (backdrop.kind === 'tile') {
          // Infinite smooth ground scrolling for seamless tiles!
          tileScrollRef.current.x -= stepped.moveVx * speed
          tileScrollRef.current.y -= stepped.moveVy * speed
          // Subtle positional response within center zone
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
            // Bounce smoothly between left & right edges during auto-walk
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
      const dirFrames = previewCanvasPools[mode][dir] || []
      const sprite =
        dirFrames[stepped.frameIndex] ??
        dirFrames[0] ??
        previewCanvasPools.idle[dir]?.[0] ??
        previewCanvasPools.idle.S?.[0]
      const liftNorm = stepped.isStaticFallback
        ? 0
        : (previewLiftPools[mode][dir]?.[stepped.frameIndex] ?? 0)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#090C12'
      ctx.fillRect(0, 0, STAGE_W, STAGE_H)

      const camShiftNorm = (posRef.current.x - STAGE_W / 2) / (STAGE_W / 2)
      const bgSmooth = !(backdrop.isPixelStyle ?? false)

      // 1. Render Background Layers (behind character)
      ctx.imageSmoothingEnabled = bgSmooth
      if (bgSmooth) ctx.imageSmoothingQuality = 'high'

      if (backdrop.kind === 'tile') {
        const tileImg = loadedImages[backdrop.tileUrl]
        if (tileImg) {
          const tileSz = 220
          const ox = ((tileScrollRef.current.x % tileSz) + tileSz) % tileSz
          const oy = ((tileScrollRef.current.y % tileSz) + tileSz) % tileSz
          for (let ty = oy - tileSz; ty < STAGE_H + tileSz; ty += tileSz) {
            for (let tx = ox - tileSz; tx < STAGE_W + tileSz; tx += tileSz) {
              ctx.drawImage(tileImg, Math.round(tx), Math.round(ty), tileSz, tileSz)
            }
          }
        }
      } else if (backdrop.kind === 'master_image') {
        const img = loadedImages[backdrop.imageUrl]
        if (img) drawCoverImage(ctx, img, STAGE_W, STAGE_H, 0, 1)
      } else {
        for (const layer of backdrop.layers) {
          if (!layer.visible || layer.inFrontOfCharacter || !layer.imageUrl) continue
          const img = loadedImages[layer.imageUrl]
          if (!img) continue
          const shiftX = Math.round(-camShiftNorm * 34 * layer.parallaxSpeed)
          drawCoverImage(ctx, img, STAGE_W, STAGE_H, shiftX, 1.09)
        }
      }

      // 2. Render Playable 8-Direction Animated Character (EXACT shared renderer!)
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

      // 3. Render Foreground Occlusion Layers (IN FRONT OF character!)
      if (backdrop.kind === 'scene_layers') {
        ctx.imageSmoothingEnabled = bgSmooth
        if (bgSmooth) ctx.imageSmoothingQuality = 'high'
        for (const layer of backdrop.layers) {
          if (!layer.visible || !layer.inFrontOfCharacter || !layer.imageUrl) continue
          const img = loadedImages[layer.imageUrl]
          if (!img) continue
          const shiftX = Math.round(-camShiftNorm * 42 * layer.parallaxSpeed)
          drawCoverImage(ctx, img, STAGE_W, STAGE_H, shiftX, 1.09)
        }
      }

      // 4. Unified Studio HUD Readout (top-left)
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

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [
    runtime,
    backdrop,
    loadedImages,
    previewCanvasPools,
    previewLiftPools,
    previewAnimatedSets,
    charScale,
    showShadow,
    showHitbox,
    dpr,
  ])

  const triggerIdle = () => {
    autoWalkRef.current = false
    setAutoWalk(false)
    keysRef.current.clear()
    forceIdlePendingRef.current = true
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
      return next
    })
  }

  const triggerAttack = () => {
    attackPendingRef.current = true
  }

  const resetPosition = () => {
    posRef.current = { x: STAGE_W / 2, y: Math.round(STAGE_H * 0.78) }
    tileScrollRef.current = { x: 0, y: 0 }
    ctrlRef.current = createInitialPreviewState('S')
    autoWalkRef.current = false
    setAutoWalk(false)
    setCurrentDir('S')
    setLiveState('idle')
  }

  const faceDirection = (dir: Direction8) => {
    ctrlRef.current = { ...ctrlRef.current, direction: dir }
    setCurrentDir(dir)
  }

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
      <div className="relative mx-auto aspect-video w-full max-w-[854px] overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]">
        <canvas
          ref={canvasRef}
          width={STAGE_W * dpr}
          height={STAGE_H * dpr}
          className="h-full w-full object-contain"
        />
        <div className="pointer-events-none absolute right-3 bottom-3 rounded-md border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-[10px] text-slate-300 backdrop-blur-xs">
          WASD / 方向键 8 向跑动 · J 攻击 · 与角色工坊共用同一动画引擎
        </div>
      </div>
    </div>
  )
}
