import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  Code2,
  Download,
  FileImage,
  Film,
  Gamepad2,
  Keyboard,
  Loader2,
  RotateCcw,
} from 'lucide-react'
import {
  DIRECTIONS_8,
  DIRECTION_LABELS_ZH,
  type CharacterBible,
  type Direction8,
} from '@shared/types'
import type { PixelBuffer } from '@/lib/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'
import {
  buildAtlasJson,
  buildGodot4SpriteFramesTres,
  encodeAnimatedGifBlob,
  exportFullAssetBundleZip,
  pixelBufferToPngBlob,
  slugifyName,
  triggerDownloadBlob,
} from '@/lib/exporters'

interface SandboxStageProps {
  characterName: string
  bible: CharacterBible | null
  framesByDir: Record<Direction8, PixelBuffer[]>
  masterSheet: PixelBuffer
  frameSize: number
  frameCount: number
  fps: number
  onFpsChange: (fps: number) => void
  paletteCount: number
}

type ArenaTheme = 'meadow' | 'dungeon' | 'checker' | 'darkgrid'

const VECTOR_TO_DIR = (dx: number, dy: number): Direction8 | null => {
  if (dx === 0 && dy === 0) return null
  if (dx === 0 && dy > 0) return 'S'
  if (dx < 0 && dy > 0) return 'SW'
  if (dx < 0 && dy === 0) return 'W'
  if (dx < 0 && dy < 0) return 'NW'
  if (dx === 0 && dy < 0) return 'N'
  if (dx > 0 && dy < 0) return 'NE'
  if (dx > 0 && dy === 0) return 'E'
  return 'SE'
}

const DIR_TO_VEC: Record<Direction8, { dx: number; dy: number }> = {
  S: { dx: 0, dy: 1 },
  SW: { dx: -1, dy: 1 },
  W: { dx: -1, dy: 0 },
  NW: { dx: -1, dy: -1 },
  N: { dx: 0, dy: -1 },
  NE: { dx: 1, dy: -1 },
  E: { dx: 1, dy: 0 },
  SE: { dx: 1, dy: 1 },
}

const PAD_LAYOUT: (Direction8 | 'STOP')[] = ['NW', 'N', 'NE', 'W', 'STOP', 'E', 'SW', 'S', 'SE']

export function SandboxStage({
  characterName,
  bible,
  framesByDir,
  masterSheet,
  frameSize,
  frameCount,
  fps,
  onFpsChange,
  paletteCount,
}: SandboxStageProps) {
  const [theme, setTheme] = useState<ArenaTheme>('meadow')
  const [scale, setScale] = useState<number>(() =>
    frameSize >= 96 ? 2 : frameSize >= 48 ? 3 : 4
  )
  const [showShadow, setShowShadow] = useState(true)

  useEffect(() => {
    setScale(frameSize >= 96 ? 2 : frameSize >= 48 ? 3 : 4)
  }, [frameSize])
  const [showHitbox, setShowHitbox] = useState(false)
  const [currentDir, setCurrentDir] = useState<Direction8>('S')
  const [isMoving, setIsMoving] = useState(false)
  const [padDir, setPadDir] = useState<Direction8 | null>(null)
  const [gifDir, setGifDir] = useState<Direction8>('S')
  const [exporting, setExporting] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const sheetPreviewRef = useRef<HTMLCanvasElement>(null)

  // Pre-convert frames to offscreen canvases for 60fps zero-allocation drawing
  const frameCanvases = useMemo(() => {
    const map = {} as Record<Direction8, HTMLCanvasElement[]>
    for (const dir of DIRECTIONS_8) {
      map[dir] = (framesByDir[dir] || []).map((b) => pixelBufferToCanvas(b))
    }
    return map
  }, [framesByDir])

  // Render Master Sheet Preview canvas
  useEffect(() => {
    const c = sheetPreviewRef.current
    if (!c || !masterSheet) return
    c.width = masterSheet.width
    c.height = masterSheet.height
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(masterSheet.data), masterSheet.width, masterSheet.height),
      0,
      0
    )
  }, [masterSheet])

  // Interactive 60fps 8-direction WASD / Arrow sandbox loop
  const keysRef = useRef<Set<string>>(new Set())
  const padDirRef = useRef<Direction8 | null>(null)
  const posRef = useRef({ x: 320, y: 210 })
  const dirRef = useRef<Direction8>('S')
  const animTimeRef = useRef(0)

  useEffect(() => {
    padDirRef.current = padDir
  }, [padDir])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const key = e.key.toLowerCase()
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) {
        if (key.startsWith('arrow')) e.preventDefault()
        keysRef.current.add(key)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase())
    }
    const onBlur = () => keysRef.current.clear()

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let rafId = 0
    let lastTs = performance.now()
    let lastMovingState = false
    let lastDirState: Direction8 = dirRef.current

    const drawArenaBg = (w: number, h: number) => {
      if (theme === 'meadow') {
        ctx.fillStyle = '#2d4c2b'
        ctx.fillRect(0, 0, w, h)
        const tile = 32
        for (let y = 0; y < h; y += tile) {
          for (let x = 0; x < w; x += tile) {
            const checker = ((x / tile) + (y / tile)) % 2 === 0
            ctx.fillStyle = checker ? '#345832' : '#2e4f2c'
            ctx.fillRect(x, y, tile, tile)
            // Pixel grass tufts
            if ((x * 7 + y * 13) % 5 === 0) {
              ctx.fillStyle = '#477640'
              ctx.fillRect(x + 8, y + 10, 4, 4)
              ctx.fillRect(x + 12, y + 14, 4, 4)
            }
            if ((x * 11 + y * 3) % 17 === 0) {
              ctx.fillStyle = '#e8c468'
              ctx.fillRect(x + 20, y + 18, 4, 4)
            }
          }
        }
        // Cobblestone path cross
        ctx.fillStyle = '#6f6556'
        ctx.fillRect(w / 2 - 44, 0, 88, h)
        ctx.fillRect(0, h / 2 - 36, w, 72)
        ctx.fillStyle = '#857a69'
        for (let y = 8; y < h; y += 24) {
          ctx.fillRect(w / 2 - 34, y, 28, 16)
          ctx.fillRect(w / 2 + 4, y + 8, 28, 14)
        }
      } else if (theme === 'dungeon') {
        ctx.fillStyle = '#1b1d29'
        ctx.fillRect(0, 0, w, h)
        const tile = 32
        for (let y = 0; y < h; y += tile) {
          for (let x = 0; x < w; x += tile) {
            ctx.fillStyle = ((x / tile + y / tile) % 2 === 0) ? '#232736' : '#1f2331'
            ctx.fillRect(x + 1, y + 1, tile - 2, tile - 2)
          }
        }
      } else if (theme === 'checker') {
        const tile = 16
        for (let y = 0; y < h; y += tile) {
          for (let x = 0; x < w; x += tile) {
            ctx.fillStyle = ((x / tile + y / tile) % 2 === 0) ? '#1e2432' : '#151a24'
            ctx.fillRect(x, y, tile, tile)
          }
        }
      } else {
        ctx.fillStyle = '#0b0f17'
        ctx.fillRect(0, 0, w, h)
        ctx.strokeStyle = 'rgba(34,211,238,0.12)'
        ctx.lineWidth = 1
        for (let x = 0; x <= w; x += 32) {
          ctx.beginPath()
          ctx.moveTo(x + 0.5, 0)
          ctx.lineTo(x + 0.5, h)
          ctx.stroke()
        }
        for (let y = 0; y <= h; y += 32) {
          ctx.beginPath()
          ctx.moveTo(0, y + 0.5)
          ctx.lineTo(w, y + 0.5)
          ctx.stroke()
        }
      }
    }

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

      if (dx === 0 && dy === 0 && padDirRef.current) {
        dx = DIR_TO_VEC[padDirRef.current].dx
        dy = DIR_TO_VEC[padDirRef.current].dy
      }

      const moving = dx !== 0 || dy !== 0
      const nextDir = VECTOR_TO_DIR(dx, dy)
      if (nextDir) dirRef.current = nextDir

      if (moving !== lastMovingState) {
        lastMovingState = moving
        setIsMoving(moving)
      }
      if (dirRef.current !== lastDirState) {
        lastDirState = dirRef.current
        setCurrentDir(dirRef.current)
      }

      const speed = (k.has('shift') ? 210 : 125) * dt
      if (moving) {
        const len = Math.hypot(dx, dy) || 1
        posRef.current.x += (dx / len) * speed
        posRef.current.y += (dy / len) * speed
        animTimeRef.current += dt * (k.has('shift') ? fps * 1.45 : fps)
      } else {
        animTimeRef.current = 1 // Neutral idle frame
      }

      // Wrap-clamp inside arena
      const pad = Math.round((frameSize * scale) / 2)
      posRef.current.x = Math.max(pad, Math.min(canvas.width - pad, posRef.current.x))
      posRef.current.y = Math.max(pad + 12, Math.min(canvas.height - 18, posRef.current.y))

      drawArenaBg(canvas.width, canvas.height)

      const dirFrames = frameCanvases[dirRef.current] || []
      const frameIdx = moving
        ? Math.floor(animTimeRef.current) % Math.max(1, dirFrames.length)
        : Math.min(1, Math.max(0, dirFrames.length - 1))
      const sprite = dirFrames[frameIdx]

      const drawW = frameSize * scale
      const drawH = frameSize * scale
      const drawX = Math.round(posRef.current.x - drawW / 2)
      const drawY = Math.round(posRef.current.y - drawH + 4 * scale)

      if (showShadow) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.36)'
        ctx.beginPath()
        ctx.ellipse(
          posRef.current.x,
          posRef.current.y - 2,
          drawW * 0.27,
          drawH * 0.09,
          0,
          0,
          Math.PI * 2
        )
        ctx.fill()
      }

      if (sprite) {
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(sprite, drawX, drawY, drawW, drawH)
      }

      if (showHitbox) {
        ctx.strokeStyle = '#22D3EE'
        ctx.lineWidth = 1.5
        ctx.strokeRect(drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1)
        ctx.fillStyle = '#F59E0B'
        ctx.fillRect(posRef.current.x - 2, posRef.current.y - 2, 4, 4)
      }

      // HUD overlay
      ctx.fillStyle = 'rgba(11, 14, 20, 0.72)'
      ctx.fillRect(10, 10, 178, 28)
      ctx.fillStyle = '#22D3EE'
      ctx.font = '600 12px "JetBrains Mono", monospace'
      ctx.fillText(
        `DIR:${dirRef.current.padEnd(2, ' ')}  ${moving ? 'WALK' : 'IDLE'}  F${frameIdx + 1}/${frameCount}`,
        18,
        28
      )

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [frameCanvases, frameSize, frameCount, fps, scale, theme, showShadow, showHitbox])

  const slug = slugifyName(characterName)

  const handleExportPng = async () => {
    setExporting('png')
    try {
      const blob = await pixelBufferToPngBlob(masterSheet)
      triggerDownloadBlob(blob, `${slug}_8dir_${frameSize}px.png`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportJson = () => {
    const atlas = buildAtlasJson({
      characterName,
      sheetFilename: `${slug}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
    })
    triggerDownloadBlob(
      new Blob([JSON.stringify(atlas, null, 2)], { type: 'application/json' }),
      `${slug}_atlas.json`
    )
  }

  const handleExportGodot = () => {
    const tres = buildGodot4SpriteFramesTres({
      sheetFilename: `${slug}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
    })
    triggerDownloadBlob(new Blob([tres], { type: 'text/plain;charset=utf-8' }), `${slug}_godot4.tres`)
  }

  const handleExportGif = () => {
    setExporting('gif')
    try {
      const blob = encodeAnimatedGifBlob(framesByDir[gifDir] || [], fps, 4)
      triggerDownloadBlob(blob, `${slug}_walk_${gifDir.toLowerCase()}.gif`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportZip = async () => {
    setExporting('zip')
    try {
      const blob = await exportFullAssetBundleZip({
        characterName,
        bible,
        masterSheet,
        framesByDir,
        frameSize,
        frameCount,
        fps,
      })
      triggerDownloadBlob(blob, `${slug}_8dir_bundle.zip`)
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      {/* Left: Live 8-Dir Playable Sandbox */}
      <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#111622] p-5 xl:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gamepad2 className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-sm font-semibold text-white">4. 8 方位实时操控试玩沙盒</h2>
              <p className="text-xs text-slate-400">
                使用键盘 <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">WASD</kbd> / 方向键自由 8 方位行走，按住{' '}
                <kbd className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">Shift</kbd> 疾跑测试
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              posRef.current = { x: 320, y: 210 }
              dirRef.current = 'S'
              setCurrentDir('S')
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            角色复位
          </button>
        </div>

        {/* Arena Canvas */}
        <div className="overflow-hidden rounded-xl border border-slate-700/80 bg-black shadow-inner">
          <canvas
            ref={canvasRef}
            width={640}
            height={400}
            className="pixel-crisp block h-auto w-full"
          />
        </div>

        {/* Controls + Virtual 8-Dir D-Pad */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
          {/* Sandbox Settings */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#0B0E14] p-3.5 sm:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-400">测试场景</span>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'meadow', label: '像素草地' },
                    { id: 'dungeon', label: '地下城石砖' },
                    { id: 'checker', label: '透明棋盘' },
                    { id: 'darkgrid', label: '科技网格' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={`cursor-pointer rounded border px-2 py-1 text-[11px] transition ${
                      theme === t.id
                        ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">行走帧率 (FPS)</span>
                  <span className="font-mono text-cyan-300">{fps}</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={16}
                  value={fps}
                  onChange={(e) => onFpsChange(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-400">画面像素缩放</span>
                  <span className="font-mono text-cyan-300">{scale}x</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={6}
                  value={scale}
                  onChange={(e) => setScale(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>
            </div>

            <div className="flex items-center gap-5 pt-1 text-xs text-slate-300">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showShadow}
                  onChange={(e) => setShowShadow(e.target.checked)}
                  className="accent-cyan-400"
                />
                脚底椭圆阴影
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showHitbox}
                  onChange={(e) => setShowHitbox(e.target.checked)}
                  className="accent-cyan-400"
                />
                边框与脚底锚点
              </label>
            </div>
          </div>

          {/* Virtual 8-Direction D-Pad (click/hold to test) */}
          <div className="flex flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0B0E14] p-3 sm:col-span-5">
            <div className="mb-2 flex items-center gap-1.5 text-[11px] text-slate-400">
              <Keyboard className="h-3.5 w-3.5 text-cyan-400" />
              <span>鼠标按住或切换测试方向</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {PAD_LAYOUT.map((slot) => {
                if (slot === 'STOP') {
                  return (
                    <button
                      key="STOP"
                      type="button"
                      onClick={() => setPadDir(null)}
                      className="flex h-9 w-11 cursor-pointer items-center justify-center rounded-lg border border-slate-700 bg-slate-900 font-mono text-[10px] text-slate-400 hover:text-white"
                      title="停止持续行走"
                    >
                      {isMoving ? '●' : 'IDLE'}
                    </button>
                  )
                }
                const active = currentDir === slot && isMoving
                return (
                  <button
                    key={slot}
                    type="button"
                    onPointerDown={() => setPadDir(slot)}
                    onPointerUp={() => setPadDir(null)}
                    onPointerLeave={() => {
                      if (padDir === slot) setPadDir(null)
                    }}
                    className={`flex h-9 w-11 cursor-pointer items-center justify-center rounded-lg border font-mono text-xs font-bold transition ${
                      active
                        ? 'border-cyan-400 bg-cyan-500/25 text-cyan-100'
                        : 'border-slate-800 bg-slate-900/90 text-slate-300 hover:border-cyan-500/40 hover:text-white'
                    }`}
                  >
                    {slot}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Right: Final Sprite Sheet Preview & Engine Exporters */}
      <section className="flex flex-col gap-5 xl:col-span-5">
        {/* Final Master Sheet Card */}
        <div className="rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-white">最终 8×{frameCount} 透明精灵图总表</h3>
              <p className="font-mono text-[11px] text-slate-400">
                {masterSheet.width}×{masterSheet.height}px · 单帧 {frameSize}×{frameSize}px ·{' '}
                {paletteCount} 色 · 无损 RGBA PNG
              </p>
            </div>
          </div>

          <div className="flex max-h-[300px] items-center justify-center overflow-auto rounded-xl border border-slate-800 pixel-checker p-4">
            {(() => {
              const previewScale = Math.min(
                260 / Math.max(1, masterSheet.height),
                360 / Math.max(1, masterSheet.width),
                2
              )
              return (
                <canvas
                  ref={sheetPreviewRef}
                  className="pixel-crisp block rounded border border-white/10"
                  style={{
                    width: Math.round(masterSheet.width * previewScale),
                    height: Math.round(masterSheet.height * previewScale),
                  }}
                />
              )
            })()}
          </div>
        </div>

        {/* One-Click Game Engine Exporters */}
        <div className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#111622] p-5">
          <h3 className="text-sm font-semibold text-white">游戏引擎一键导出</h3>

          {/* Primary Bundle ZIP */}
          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportZip()}
            className="flex w-full cursor-pointer items-center justify-between rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-4 py-3 text-left text-slate-950 shadow-[0_0_24px_rgba(34,211,238,0.2)] transition hover:brightness-110 disabled:opacity-60"
          >
            <div className="flex items-center gap-3">
              {exporting === 'zip' ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Archive className="h-5 w-5" />
              )}
              <div>
                <div className="text-xs font-extrabold">下载完整游戏资产包 (.ZIP)</div>
                <div className="text-[11px] font-medium text-slate-900/80">
                  含 8×{frameCount} 透明总表 + 分方向单帧 PNG + 8 方向 GIF + Godot 4 .tres + Unity/Phaser JSON
                </div>
              </div>
            </div>
            <Download className="h-4 w-4 shrink-0" />
          </button>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={Boolean(exporting)}
              onClick={() => void handleExportPng()}
              className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3.5 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
            >
              <FileImage className="h-4 w-4 text-cyan-400" />
              <div>
                <div className="font-semibold">Sprite Sheet PNG</div>
                <div className="text-[10px] text-slate-400">透明通道总表</div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleExportGodot}
              className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3.5 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
            >
              <Code2 className="h-4 w-4 text-indigo-400" />
              <div>
                <div className="font-semibold">Godot 4 (.tres)</div>
                <div className="text-[10px] text-slate-400">含 walk_* / idle_* 动画</div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleExportJson}
              className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3.5 py-2.5 text-left text-xs text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-900"
            >
              <Code2 className="h-4 w-4 text-emerald-400" />
              <div>
                <div className="font-semibold">Unity / Phaser JSON</div>
                <div className="text-[10px] text-slate-400">TexturePacker 标准索引</div>
              </div>
            </button>

            <div className="flex items-center gap-1.5 rounded-xl border border-slate-700/80 bg-[#0B0E14] px-3 py-2">
              <Film className="h-4 w-4 shrink-0 text-amber-400" />
              <select
                value={gifDir}
                onChange={(e) => setGifDir(e.target.value as Direction8)}
                aria-label="选择导出 GIF 的方向"
                className="min-w-0 flex-1 bg-transparent font-mono text-xs text-slate-200 focus:outline-none"
              >
                {DIRECTIONS_8.map((d) => (
                  <option key={d} value={d} className="bg-slate-900">
                    {d} · {DIRECTION_LABELS_ZH[d].split(' ')[0]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={Boolean(exporting)}
                onClick={handleExportGif}
                className="cursor-pointer rounded-lg bg-amber-500/20 px-2 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30"
              >
                导出 GIF
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
