import { useEffect, useRef } from 'react'
import {
  DIRECTIONS_8,
  type Direction8,
  type MotionClipMeta,
  type MotionLoopMode,
  type MotionRenderStyle,
  type PerspectiveMode,
} from '@shared/types'
import {
  parseSkeletonFile,
  projectSkeletonFrame,
  type PuppetDrawCommand,
  type SkeletonClip,
} from '@shared/skeletonCore'
import type { LoadedMannequinMesh } from '@shared/mannequinMesh'
import {
  getCachedBrowserMannequinMesh,
  getCachedRigMatch,
  loadBrowserMannequinMesh,
  renderMannequinWebGLFrame,
} from '@/lib/mannequinWebGL'

const skeletonClipCache = new Map<string, SkeletonClip>()

/**
 * Fetch and parse a `.glb` / `.bvh` 3D motion file once in the browser and cache it in memory
 * so switching between the 3D Motion Library modal and Step 3 live 3D preview is 0ms instant.
 */
export async function loadCachedSkeletonClip(motion: MotionClipMeta): Promise<SkeletonClip> {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  const cached = skeletonClipCache.get(cacheKey)
  if (cached) return cached

  const resp = await fetch(motion.assetUrl)
  if (!resp.ok) throw new Error(`下载动作骨骼失败 (${resp.status})`)
  const arr = await resp.arrayBuffer()
  const parsed = parseSkeletonFile(new Uint8Array(arr), `${motion.id}.${motion.format}`)
  const clip =
    (motion.clipName ? parsed.clips.find((c) => c.name === motion.clipName) : undefined) ||
    parsed.clips[0]
  if (!clip) throw new Error('动作文件内无有效动画片段')
  skeletonClipCache.set(cacheKey, clip)
  return clip
}

export function primeCachedSkeletonClip(motion: MotionClipMeta, clip: SkeletonClip): void {
  const cacheKey = `${motion.id}::${motion.clipName || ''}`
  skeletonClipCache.set(cacheKey, clip)
}

function drawTaperedLimb2D(
  ctx: CanvasRenderingContext2D,
  cmd: Extract<PuppetDrawCommand, { kind: 'limb' }>,
  isOpenPose: boolean
) {
  const { x1, y1, r1, x2, y2, r2, color, highlightColor, shadeColor, outline, alpha = 1 } = cmd
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)

  ctx.save()
  ctx.globalAlpha = alpha
  if (len < 0.5) {
    const r = Math.max(r1, r2)
    ctx.beginPath()
    ctx.arc(x1, y1, r, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
    if (!isOpenPose) {
      ctx.lineWidth = 1.2
      ctx.strokeStyle = outline
      ctx.stroke()
    }
    ctx.restore()
    return
  }

  let nx = -dy / len
  let ny = dx / len
  if (nx * -0.5 + ny * -0.7 < 0) {
    nx = -nx
    ny = -ny
  }
  const angle = Math.atan2(dy, dx)

  ctx.beginPath()
  ctx.arc(x1, y1, r1, angle + Math.PI / 2, angle + (3 * Math.PI) / 2)
  ctx.arc(x2, y2, r2, angle - Math.PI / 2, angle + Math.PI / 2)
  ctx.closePath()

  if (!isOpenPose && highlightColor && shadeColor) {
    const midX = (x1 + x2) * 0.5
    const midY = (y1 + y2) * 0.5
    const maxR = Math.max(r1, r2)
    const grad = ctx.createLinearGradient(
      midX + nx * maxR,
      midY + ny * maxR,
      midX - nx * maxR,
      midY - ny * maxR
    )
    grad.addColorStop(0, highlightColor)
    grad.addColorStop(0.48, color)
    grad.addColorStop(1, shadeColor)
    ctx.fillStyle = grad
  } else {
    ctx.fillStyle = color
  }
  ctx.fill()

  if (!isOpenPose) {
    ctx.lineWidth = 1.15
    ctx.strokeStyle = outline
    ctx.stroke()
  }
  ctx.restore()
}

function drawShadedSphere2D(
  ctx: CanvasRenderingContext2D,
  cmd: Extract<PuppetDrawCommand, { kind: 'sphere' }>,
  isOpenPose: boolean
) {
  const { cx, cy, rx, ry, color, highlightColor, shadeColor, outline, alpha = 1 } = cmd
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(cx, cy)
  ctx.scale(rx, ry)
  ctx.beginPath()
  ctx.arc(0, 0, 1, 0, Math.PI * 2)
  if (!isOpenPose && highlightColor && shadeColor) {
    const grad = ctx.createRadialGradient(-0.32, -0.38, 0.08, 0, 0, 1.05)
    grad.addColorStop(0, highlightColor)
    grad.addColorStop(0.55, color)
    grad.addColorStop(1, shadeColor)
    ctx.fillStyle = grad
  } else {
    ctx.fillStyle = color
  }
  ctx.fill()
  ctx.restore()

  if (!isOpenPose) {
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
    ctx.lineWidth = 1.15
    ctx.strokeStyle = outline
    ctx.stroke()
    ctx.restore()
  }
}

function drawStudioFloorAndShadow(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  groundY: number,
  floorRx: number,
  floorRy: number,
  shadowRx: number,
  shadowRy: number,
  shadowOpacity: number
) {
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)'
  ctx.lineWidth = 1.35
  ctx.beginPath()
  ctx.ellipse(centerX, groundY + 3, floorRx, floorRy, 0, 0, Math.PI * 2)
  ctx.stroke()

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)'
  ctx.beginPath()
  ctx.moveTo(centerX - floorRx, groundY + 3)
  ctx.lineTo(centerX + floorRx, groundY + 3)
  ctx.stroke()

  if (shadowOpacity > 0.01) {
    ctx.save()
    ctx.translate(centerX, groundY + 4)
    ctx.scale(shadowRx, shadowRy)
    const grad = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1)
    grad.addColorStop(0, `rgba(58, 72, 92, ${shadowOpacity.toFixed(3)})`)
    grad.addColorStop(0.65, `rgba(58, 72, 92, ${(shadowOpacity * 0.48).toFixed(3)})`)
    grad.addColorStop(1, 'rgba(58, 72, 92, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.arc(0, 0, 1, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }
}

export interface Puppet3DCanvasProps {
  clip: SkeletonClip | null
  direction: Direction8
  perspective: PerspectiveMode
  renderStyle: MotionRenderStyle
  yawOffsetDeg: number
  loopMode: MotionLoopMode
  playing: boolean
  speed: number
  autoTurntable: boolean
  width?: number
  height?: number
  /** Optional normalized manual timeline scrub position in [0, 1] (overrides internal clock when provided) */
  scrubNorm?: number | null
  /** Optional periodic callback reporting normalized playhead [0, 1] for external timeline sliders */
  onTimeUpdate?: (timeSec: number, durationSec: number) => void
  className?: string
}

export function Puppet3DCanvas({
  clip,
  direction,
  perspective,
  renderStyle,
  yawOffsetDeg,
  loopMode,
  playing,
  speed,
  autoTurntable,
  width = 640,
  height = 380,
  scrubNorm = null,
  onTimeUpdate,
  className = 'block h-auto w-full rounded-xl border border-slate-700/80 shadow-inner',
}: Puppet3DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const timeRef = useRef(0)
  const dirIdxRef = useRef(DIRECTIONS_8.indexOf(direction))
  const scrubRef = useRef<number | null>(scrubNorm)
  const onTimeUpdateRef = useRef(onTimeUpdate)
  const meshRef = useRef<LoadedMannequinMesh | null>(getCachedBrowserMannequinMesh())
  const meshSettledRef = useRef<boolean>(getCachedBrowserMannequinMesh() !== null)

  useEffect(() => {
    if (meshRef.current) return
    let cancelled = false
    void loadBrowserMannequinMesh().then((loaded) => {
      if (cancelled) return
      meshRef.current = loaded
      meshSettledRef.current = true
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    scrubRef.current = scrubNorm
    if (scrubNorm !== null && clip) {
      timeRef.current = Math.max(0, Math.min(1, scrubNorm)) * Math.max(0.1, clip.durationSec)
    }
  }, [scrubNorm, clip])

  useEffect(() => {
    onTimeUpdateRef.current = onTimeUpdate
  }, [onTimeUpdate])

  useEffect(() => {
    timeRef.current = 0
  }, [clip])

  useEffect(() => {
    dirIdxRef.current = Math.max(0, DIRECTIONS_8.indexOf(direction))
  }, [direction])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let turnAccum = 0
    let reportAccum = 0

    const drawFrame = (ts: number) => {
      const dt = Math.min(0.05, (ts - lastTs) / 1000)
      lastTs = ts

      const w = canvas.width
      const h = canvas.height
      const isOpenPose = renderStyle === 'openpose'

      if (isOpenPose) {
        ctx.fillStyle = '#000000'
        ctx.fillRect(0, 0, w, h)
      } else {
        const bgGrad = ctx.createLinearGradient(0, 0, 0, h)
        bgGrad.addColorStop(0, '#EEF2F7')
        bgGrad.addColorStop(1, '#D4DDE8')
        ctx.fillStyle = bgGrad
        ctx.fillRect(0, 0, w, h)
      }

      if (!clip) {
        ctx.fillStyle = isOpenPose ? '#94A3B8' : '#64748B'
        ctx.font = `500 ${Math.round(Math.max(12, h * 0.036))}px system-ui, sans-serif`
        ctx.textAlign = 'center'
        ctx.fillText('正在载入 3D 骨骼数据...', w / 2, h / 2)
        rafId = requestAnimationFrame(drawFrame)
        return
      }

      const dur = Math.max(0.1, clip.durationSec)
      const holdPad = loopMode === 'loop' ? 0 : 0.45
      if (scrubRef.current !== null) {
        timeRef.current = Math.max(0, Math.min(1, scrubRef.current)) * dur
      } else if (playing) {
        timeRef.current = (timeRef.current + dt * speed) % (dur + holdPad)
      }
      if (autoTurntable) {
        turnAccum += dt
        if (turnAccum >= 0.9) {
          turnAccum = 0
          dirIdxRef.current = (dirIdxRef.current + 1) % DIRECTIONS_8.length
        }
      }

      const activeDir = autoTurntable ? DIRECTIONS_8[dirIdxRef.current] : direction
      const sampleT = Math.min(dur, timeRef.current)
      reportAccum += dt
      if (onTimeUpdateRef.current && (reportAccum >= 0.06 || scrubRef.current !== null)) {
        reportAccum = 0
        onTimeUpdateRef.current(sampleT, dur)
      }

      let hudTag = isOpenPose ? 'OPENPOSE' : 'CLAY-3D'
      let drewWebGL = false

      if (!isOpenPose) {
        const mesh = meshRef.current
        if (!mesh && !meshSettledRef.current) {
          ctx.fillStyle = '#64748B'
          ctx.font = `500 ${Math.round(Math.max(12, h * 0.036))}px system-ui, sans-serif`
          ctx.textAlign = 'center'
          ctx.fillText('正在载入 3D 素模网格...', w / 2, h / 2)
          rafId = requestAnimationFrame(drawFrame)
          return
        }
        if (mesh) {
          const jointToNode = getCachedRigMatch(mesh, clip)
          const glResult = renderMannequinWebGLFrame({
            mesh,
            clip,
            jointToNode,
            timeSec: sampleT,
            width: w,
            height: h,
            direction: activeDir,
            perspective,
            yawOffsetDeg,
          })
          if (glResult) {
            const { canvas: glCanvas, frame } = glResult
            drawStudioFloorAndShadow(
              ctx,
              frame.centerX,
              frame.groundY,
              frame.floorRx,
              frame.floorRy,
              frame.shadowRx,
              frame.shadowRy,
              frame.shadowOpacity
            )
            ctx.drawImage(glCanvas, 0, 0, w, h)
            hudTag = '3D素模 · 60fps'
            drewWebGL = true
          }
        }
      }

      if (!drewWebGL) {
        const frame = projectSkeletonFrame(clip, sampleT, {
          width: w,
          height: h,
          direction: activeDir,
          perspective,
          style: renderStyle,
          yawOffsetDeg,
          lockRootXZ: true,
          heightFill: 0.68,
        })

        if (!isOpenPose) {
          const floorRx = Math.max(66, h * 0.26)
          const floorRy = Math.max(14, floorRx * 0.22)
          drawStudioFloorAndShadow(
            ctx,
            frame.centerX,
            frame.groundY,
            floorRx,
            floorRy,
            frame.shadowRadiusX,
            frame.shadowRadiusY,
            frame.shadowOpacity
          )
          hudTag = '通用骨骼 · 60fps'
        }

        for (const cmd of frame.commands) {
          if (cmd.kind === 'poly') {
            if (cmd.points.length < 3) continue
            ctx.save()
            ctx.globalAlpha = cmd.alpha ?? 1
            ctx.beginPath()
            ctx.moveTo(cmd.points[0][0], cmd.points[0][1])
            for (let i = 1; i < cmd.points.length; i++) {
              ctx.lineTo(cmd.points[i][0], cmd.points[i][1])
            }
            ctx.closePath()
            ctx.fillStyle = cmd.color
            ctx.fill()
            ctx.lineWidth = 1
            ctx.strokeStyle = cmd.outline
            ctx.stroke()
            ctx.restore()
          } else if (cmd.kind === 'limb') {
            drawTaperedLimb2D(ctx, cmd, isOpenPose)
          } else {
            drawShadedSphere2D(ctx, cmd, isOpenPose)
          }
        }
      }

      const uiScale = Math.max(1, h / 360)
      const pad = Math.round(10 * uiScale)
      const pillH = Math.round(24 * uiScale)
      const fontSize = Math.round(11 * uiScale)
      const hudText = `LIVE 3D · ${hudTag} · ${activeDir.padEnd(2, ' ')}  ${sampleT.toFixed(2)}s/${dur.toFixed(2)}s`
      ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`
      const pillW = Math.ceil(ctx.measureText(hudText).width + 18 * uiScale)
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)'
      ctx.fillRect(pad, pad, pillW, pillH)
      ctx.fillStyle = isOpenPose ? '#A78BFA' : '#38BDF8'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(hudText, pad + Math.round(9 * uiScale), pad + pillH / 2)
      ctx.textBaseline = 'alphabetic'

      rafId = requestAnimationFrame(drawFrame)
    }

    rafId = requestAnimationFrame(drawFrame)
    return () => cancelAnimationFrame(rafId)
  }, [clip, direction, perspective, renderStyle, yawOffsetDeg, loopMode, playing, speed, autoTurntable])

  const dpr =
    typeof window !== 'undefined'
      ? Math.min(2, Math.max(1, Math.round(window.devicePixelRatio || 1)))
      : 1

  return (
    <canvas
      ref={canvasRef}
      width={Math.round(width * dpr)}
      height={Math.round(height * dpr)}
      className={className}
    />
  )
}
