import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Loader2, Ruler, UserRound } from 'lucide-react'
import {
  PROP_ICON_CATEGORY_META,
  WORLD_PROP_HEIGHT_PRESETS,
  type PropIconAsset,
  type SavedProjectSummary,
  type StylePack,
  type WorldMetricsSpec,
} from '@shared/types'
import { useCharacterRuntime } from '@/workshops/character/hooks/useCharacterRuntime'
import {
  buildPlayableCharacterRuntime,
  compileRuntimeCanvases,
  drawCharacterFrameOnCanvas,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import { DEMO_PRESETS, generateDemoPack } from '@/lib/demoSprites'
import { cn } from '@/lib/utils'
import { clampDevicePixelRatio, type ScenePropSourceEntry } from '../propHelpers'

export interface ScaleBackdropChoice {
  id: string
  label: string
  url: string
  kind: 'master' | 'tile'
}

export interface WorldScaleCheckerProps {
  gameId: string | null
  activeProp: PropIconAsset | null
  propsList: readonly PropIconAsset[]
  sceneProps: readonly ScenePropSourceEntry[]
  backdropChoices: readonly ScaleBackdropChoice[]
  characters: readonly SavedProjectSummary[]
  preferredCharacterId?: string | null
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  isPixelStyle: boolean
  savingRatio?: boolean
  onSaveHeightRatio: (propId: string, ratio: number) => Promise<void>
}

const STAGE_W = 854
const STAGE_H = 480
const DEMO_CHAR_PREFIX = '__demo__:'

/**
 * Step 2B: Retina-DPR Scene × Character (with 1.0H/0.5H/2.0H height ruler) × World Prop Scale Checker (`$0`).
 * Reads real game scenes & real game characters via `useCharacterRuntime` with pure-browser demo fallback.
 */
export function WorldScaleChecker({
  gameId,
  activeProp,
  propsList,
  sceneProps,
  backdropChoices,
  characters,
  preferredCharacterId = null,
  activeStylePack,
  worldMetrics,
  isPixelStyle,
  savingRatio = false,
  onSaveHeightRatio,
}: WorldScaleCheckerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const playableCharacters = useMemo(
    () => characters.filter((c) => Boolean(c.masterUrl || c.previewUrl)),
    [characters]
  )
  const defaultDemoId = `${DEMO_CHAR_PREFIX}${DEMO_PRESETS[0]?.id ?? 'pixel_knight'}`

  const [selectedCharValue, setSelectedCharValue] = useState<string>('')
  const [scaleBackdropUrl, setScaleBackdropUrl] = useState<string>('')
  const [scalePropId, setScalePropId] = useState<string>('')
  const [scaleVariantId, setScaleVariantId] = useState<string | null>(null)
  const [propScaleMult, setPropScaleMult] = useState<number>(0.55)
  const [charScaleMult, setCharScaleMult] = useState<number>(1.0)
  const [propOffsetX, setPropOffsetX] = useState<number>(115)
  const [showGroundShadows, setShowGroundShadows] = useState<boolean>(true)
  const [showHeightRuler, setShowHeightRuler] = useState<boolean>(true)

  // Sync default character selection
  useEffect(() => {
    if (selectedCharValue) {
      if (selectedCharValue.startsWith(DEMO_CHAR_PREFIX)) return
      if (playableCharacters.some((c) => c.id === selectedCharValue)) return
    }
    if (
      preferredCharacterId &&
      playableCharacters.some((c) => c.id === preferredCharacterId)
    ) {
      setSelectedCharValue(preferredCharacterId)
    } else if (playableCharacters.length > 0) {
      setSelectedCharValue(playableCharacters[0].id)
    } else {
      setSelectedCharValue(defaultDemoId)
    }
  }, [selectedCharValue, playableCharacters, preferredCharacterId, defaultDemoId])

  const isDemoSelection = !selectedCharValue || selectedCharValue.startsWith(DEMO_CHAR_PREFIX)
  const realCharacterId = isDemoSelection ? null : selectedCharValue
  const realRuntimeResult = useCharacterRuntime(gameId, realCharacterId, activeStylePack)

  const demoPresetId = isDemoSelection
    ? selectedCharValue.replace(DEMO_CHAR_PREFIX, '') || DEMO_PRESETS[0]?.id || 'pixel_knight'
    : DEMO_PRESETS[0]?.id || 'pixel_knight'

  const demoRuntime = useMemo<PlayableCharacterRuntime>(() => {
    const preset = DEMO_PRESETS.find((p) => p.id === demoPresetId) ?? DEMO_PRESETS[0]
    const pack = generateDemoPack(preset.id, preset.recommendedFrames, preset.recommendedSize)
    return buildPlayableCharacterRuntime({
      projectId: `demo:${preset.id}`,
      name: `${preset.title}（演示）`,
      config: {
        directionMode: 'mirror_5',
        walkFrameCount: preset.recommendedFrames,
        heightScale: 1.0,
      },
      processConfig: {
        outputMode: 'pixel',
        removeBackground: true,
        targetSize: preset.recommendedSize,
        chromaHex: 'auto',
        chromaTolerance: 55,
        despillStrength: 45,
        quantizeToGrid: true,
        sampleMethod: 'majority',
        lockGlobalPalette: true,
        maxColors: preset.recommendedMaxColors,
        alignFeetBaseline: true,
        footMarginPx: 3,
        addOutline: false,
        outlineColor: '#1a1c2c',
      },
      chromaHex: preset.bible.recommendedChromaHex,
      worldMetrics,
      rawMasterBuf: pack.rawMaster,
      rawAnchors: pack.rawAnchors,
      rawActionFrames: { walk: pack.rawWalkFrames },
    })
  }, [demoPresetId, worldMetrics])

  const activeCharacterRuntime: PlayableCharacterRuntime =
    !isDemoSelection && realRuntimeResult.hasCharacter ? realRuntimeResult.runtime : demoRuntime

  // Auto-pick default scene backdrop
  useEffect(() => {
    if (scaleBackdropUrl && backdropChoices.some((b) => b.url === scaleBackdropUrl)) return
    if (backdropChoices.length > 0) {
      setScaleBackdropUrl(backdropChoices[0].url)
    } else {
      setScaleBackdropUrl('')
    }
  }, [scaleBackdropUrl, backdropChoices])

  const propCandidates = useMemo(() => {
    const list: {
      id: string
      name: string
      imageUrl: string
      variants: PropIconAsset['variants']
      worldHeightRatio?: number
      isLibraryProp: boolean
    }[] = []

    for (const p of propsList) {
      if (p.category === 'world_prop' && p.imageUrl) {
        list.push({
          id: p.id,
          name: p.name,
          imageUrl: p.imageUrl,
          variants: p.variants,
          worldHeightRatio: p.worldHeightRatio ?? 0.55,
          isLibraryProp: true,
        })
      }
    }
    for (const p of propsList) {
      if (p.category !== 'world_prop' && p.category !== 'vfx_sheet' && p.imageUrl) {
        list.push({
          id: p.id,
          name: `${p.name}（${PROP_ICON_CATEGORY_META[p.category].shortLabel}）`,
          imageUrl: p.imageUrl,
          variants: p.variants,
          worldHeightRatio: p.worldHeightRatio ?? 0.55,
          isLibraryProp: true,
        })
      }
    }
    for (const sp of sceneProps) {
      if (sp.prop.imageUrl) {
        list.push({
          id: `scene:${sp.sceneId}:${sp.prop.id}`,
          name: `${sp.prop.name}（场景：${sp.sceneName}）`,
          imageUrl: sp.prop.imageUrl,
          variants: [],
          worldHeightRatio: 0.55,
          isLibraryProp: false,
        })
      }
    }
    return list
  }, [propsList, sceneProps])

  // Prefer the currently selected workshop prop when opening scale checker
  useEffect(() => {
    if (scalePropId && propCandidates.some((p) => p.id === scalePropId)) return
    const preferred =
      (activeProp && propCandidates.find((p) => p.id === activeProp.id)) || propCandidates[0]
    if (preferred) {
      setScalePropId(preferred.id)
      setScaleVariantId(null)
      if (typeof preferred.worldHeightRatio === 'number') {
        setPropScaleMult(preferred.worldHeightRatio)
      }
    }
  }, [scalePropId, propCandidates, activeProp])

  const selectedScaleProp = useMemo(
    () => propCandidates.find((p) => p.id === scalePropId) ?? null,
    [propCandidates, scalePropId]
  )

  const selectedScalePropUrl = useMemo(() => {
    if (!selectedScaleProp) return null
    if (scaleVariantId) {
      const found = selectedScaleProp.variants.find((v) => v.id === scaleVariantId)
      if (found?.imageUrl) return found.imageUrl
    }
    return selectedScaleProp.imageUrl
  }, [selectedScaleProp, scaleVariantId])

  const compiledChar = useMemo(
    () => compileRuntimeCanvases(activeCharacterRuntime.pools, activeCharacterRuntime.footMarginPx),
    [activeCharacterRuntime.pools, activeCharacterRuntime.footMarginPx]
  )

  // Draw Retina DPR Scene × Character × World Prop + Height Ruler
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let cancelled = false
    const loadImg = (src: string | null): Promise<HTMLImageElement | null> =>
      src
        ? new Promise((resolve) => {
            const img = new Image()
            img.crossOrigin = 'anonymous'
            img.onload = () => resolve(img)
            img.onerror = () => resolve(null)
            img.src = src
          })
        : Promise.resolve(null)

    const backdropMeta = backdropChoices.find((b) => b.url === scaleBackdropUrl)

    void Promise.all([loadImg(scaleBackdropUrl || null), loadImg(selectedScalePropUrl)]).then(
      ([bgImg, propImg]) => {
        if (cancelled) return
        const dpr = clampDevicePixelRatio(typeof window !== 'undefined' ? window.devicePixelRatio : 1)
        canvas.width = Math.round(STAGE_W * dpr)
        canvas.height = Math.round(STAGE_H * dpr)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.fillStyle = '#0D121C'
        ctx.fillRect(0, 0, STAGE_W, STAGE_H)

        // 1. Scene backdrop or studio floor grid
        if (bgImg) {
          ctx.imageSmoothingEnabled = !isPixelStyle
          if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
          if (backdropMeta?.kind === 'tile') {
            const tileSz = 192
            for (let ty = 0; ty < STAGE_H; ty += tileSz) {
              for (let tx = 0; tx < STAGE_W; tx += tileSz) {
                ctx.drawImage(bgImg, tx, ty, tileSz, tileSz)
              }
            }
          } else {
            const scale = Math.max(
              STAGE_W / Math.max(1, bgImg.naturalWidth),
              STAGE_H / Math.max(1, bgImg.naturalHeight)
            )
            const dw = bgImg.naturalWidth * scale
            const dh = bgImg.naturalHeight * scale
            ctx.drawImage(bgImg, (STAGE_W - dw) / 2, (STAGE_H - dh) / 2, dw, dh)
          }
        } else {
          const step = 32
          ctx.strokeStyle = 'rgba(148,163,184,0.12)'
          ctx.lineWidth = 1
          for (let x = 0; x <= STAGE_W; x += step) {
            ctx.beginPath()
            ctx.moveTo(x + 0.5, 0)
            ctx.lineTo(x + 0.5, STAGE_H)
            ctx.stroke()
          }
          for (let y = 0; y <= STAGE_H; y += step) {
            ctx.beginPath()
            ctx.moveTo(0, y + 0.5)
            ctx.lineTo(STAGE_W, y + 0.5)
            ctx.stroke()
          }
        }

        const groundY = Math.round(STAGE_H * 0.8)
        const baseHeroPx = Math.round(168 * charScaleMult)

        // 2. Character height ruler overlay (0.0H / 0.5H / 1.0H / 2.0H)
        if (showHeightRuler) {
          const rulerLevels = [
            { mult: 0, label: '0.0H 地面基线', color: 'rgba(56, 189, 248, 0.72)' },
            { mult: 0.5, label: '0.5H 腰部/宝箱', color: 'rgba(251, 191, 36, 0.55)' },
            { mult: 1.0, label: '1.0H 成人角色身高', color: 'rgba(52, 211, 153, 0.72)' },
            { mult: 2.0, label: '2.0H 建筑地标', color: 'rgba(244, 114, 182, 0.55)' },
          ]
          ctx.save()
          ctx.font = '600 10px "JetBrains Mono", monospace'
          for (const lvl of rulerLevels) {
            const y = Math.round(groundY - baseHeroPx * lvl.mult) + 0.5
            if (y < 14 || y > STAGE_H - 8) continue
            ctx.strokeStyle = lvl.color
            ctx.lineWidth = lvl.mult === 0 || lvl.mult === 1 ? 1.5 : 1
            ctx.setLineDash(lvl.mult === 0 ? [] : [5, 4])
            ctx.beginPath()
            ctx.moveTo(16, y)
            ctx.lineTo(STAGE_W - 16, y)
            ctx.stroke()

            ctx.setLineDash([])
            ctx.fillStyle = 'rgba(11, 14, 20, 0.82)'
            const textW = ctx.measureText(lvl.label).width + 10
            ctx.fillRect(STAGE_W - textW - 18, y - 14, textW, 14)
            ctx.fillStyle = lvl.color
            ctx.fillText(lvl.label, STAGE_W - textW - 13, y - 4)
          }
          ctx.restore()
        }

        // 3. Reference Character
        const charSprite =
          compiledChar?.canvases.idle.S?.[0] || compiledChar?.canvases.walk.S?.[0]
        const charX = Math.round(STAGE_W * 0.42)
        drawCharacterFrameOnCanvas(ctx, {
          sprite: charSprite,
          x: charX,
          y: groundY,
          drawW: baseHeroPx,
          drawH: baseHeroPx,
          frameSize: activeCharacterRuntime.frameSize,
          dpr,
          isHdSmooth: activeCharacterRuntime.isHdSmooth,
          showShadow: showGroundShadows,
          showHitbox: false,
        })

        // 4. World Prop standing beside character on same baseline
        const propDrawPx = Math.round(168 * propScaleMult)
        const propX = Math.round(charX + propOffsetX)
        if (showGroundShadows) {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.34)'
          ctx.beginPath()
          ctx.ellipse(propX, groundY - 2, propDrawPx * 0.34, propDrawPx * 0.1, 0, 0, Math.PI * 2)
          ctx.fill()
        }
        if (propImg) {
          ctx.imageSmoothingEnabled = !isPixelStyle
          if (!isPixelStyle) ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(
            propImg,
            Math.round(propX - propDrawPx / 2),
            Math.round(groundY - propDrawPx * 0.92),
            propDrawPx,
            propDrawPx
          )
        }

        // HUD Readout pill
        ctx.fillStyle = 'rgba(11, 14, 20, 0.84)'
        ctx.fillRect(12, 12, 360, 26)
        ctx.fillStyle = '#FDA4AF'
        ctx.font = '600 11px "JetBrains Mono", monospace'
        ctx.fillText(
          `角色 ${charScaleMult.toFixed(2)}× (${baseHeroPx}px)  ·  物件 ${propScaleMult.toFixed(2)}H (${propDrawPx}px)`,
          20,
          29
        )
      }
    )

    return () => {
      cancelled = true
    }
  }, [
    backdropChoices,
    scaleBackdropUrl,
    selectedScalePropUrl,
    compiledChar,
    activeCharacterRuntime.frameSize,
    activeCharacterRuntime.isHdSmooth,
    charScaleMult,
    propScaleMult,
    propOffsetX,
    showGroundShadows,
    showHeightRuler,
    isPixelStyle,
  ])

  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left 8 cols: Retina 16:9 Stage */}
        <section className="min-w-0 space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
            <Ruler className="size-3.5 text-amber-300" aria-hidden="true" />
            <span>角色身高标尺 × 地图物件 实景同屏比例比对</span>
          </span>

          {selectedScaleProp && selectedScaleProp.variants.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span className="text-slate-400">切换变体：</span>
              <button
                type="button"
                aria-pressed={scaleVariantId === null}
                onClick={() => setScaleVariantId(null)}
                className={cn(
                  'cursor-pointer rounded border px-2 py-0.5 transition-colors',
                  scaleVariantId === null
                    ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                默认态
              </button>
              {selectedScaleProp.variants.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={scaleVariantId === v.id}
                  onClick={() => setScaleVariantId(v.id)}
                  className={cn(
                    'cursor-pointer rounded border px-2 py-0.5 transition-colors',
                    scaleVariantId === v.id
                      ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  )}
                >
                  {v.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="pf-contain-widget overflow-hidden rounded-lg border border-slate-800 bg-[#090C12]">
          <canvas
            ref={canvasRef}
            className="block aspect-video w-full object-contain"
          />
        </div>
      </section>

      {/* Right 4 cols: Scale & Reference Controls */}
      <section className="min-w-0 space-y-3.5 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-4">
        <h2 className="text-xs font-semibold text-white">实景与标尺参数</h2>

        <div className="space-y-1">
          <label htmlFor="pf-scale-prop-select" className="text-[11px] text-slate-300">
            检验物件
          </label>
          <select
            id="pf-scale-prop-select"
            value={scalePropId}
            onChange={(e) => {
              const nextId = e.target.value
              setScalePropId(nextId)
              setScaleVariantId(null)
              const found = propCandidates.find((p) => p.id === nextId)
              if (found && typeof found.worldHeightRatio === 'number') {
                setPropScaleMult(found.worldHeightRatio)
              }
            }}
            className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
          >
            {propCandidates.length === 0 ? (
              <option value="">（请先在第 1 步生成道具或物件）</option>
            ) : (
              propCandidates.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="pf-scale-scene-select" className="text-[11px] text-slate-300">
            实景背景（当前游戏场景）
          </label>
          <select
            id="pf-scale-scene-select"
            value={scaleBackdropUrl}
            onChange={(e) => setScaleBackdropUrl(e.target.value)}
            className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">纯色网格参考地</option>
            {backdropChoices.map((b) => (
              <option key={b.id} value={b.url}>
                {b.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="pf-scale-char-select"
            className="flex items-center justify-between text-[11px] text-slate-300"
          >
            <span className="inline-flex items-center gap-1">
              <UserRound className="size-3 text-cyan-300" aria-hidden="true" />
              <span>身高标尺参照角色</span>
            </span>
            {realRuntimeResult.isLoading && (
              <Loader2 className="size-3 animate-spin text-cyan-400" aria-hidden="true" />
            )}
          </label>
          <select
            id="pf-scale-char-select"
            value={selectedCharValue}
            onChange={(e) => setSelectedCharValue(e.target.value)}
            className="w-full cursor-pointer rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100"
          >
            {playableCharacters.length > 0 && (
              <optgroup label="当前游戏角色">
                {playableCharacters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="内置标准身高标尺（演示角色）">
              {DEMO_PRESETS.map((p) => (
                <option key={p.id} value={`${DEMO_CHAR_PREFIX}${p.id}`}>
                  {p.title}（演示）
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="space-y-2.5 border-t border-slate-800/80 pt-3 text-xs">
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">物件相对成人身高 (1.0H)</span>
              <span className="font-mono text-rose-300 tabular-nums">
                {propScaleMult.toFixed(2)}H · 约{' '}
                {Math.round((activeCharacterRuntime.canonicalBodyPx || 160) * propScaleMult)}px
              </span>
            </div>
            <input
              type="range"
              min={0.2}
              max={2.5}
              step={0.05}
              value={propScaleMult}
              onChange={(e) => setPropScaleMult(Number(e.target.value))}
              className="w-full cursor-pointer accent-rose-400"
            />
          </label>

          <div className="flex flex-wrap items-center gap-1">
            {WORLD_PROP_HEIGHT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setPropScaleMult(preset.ratio)}
                className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:border-amber-400/50 hover:text-amber-200"
              >
                {preset.label.split(' ')[0]} {preset.ratio}H
              </button>
            ))}
          </div>

          {selectedScaleProp?.isLibraryProp && (
            <button
              type="button"
              disabled={savingRatio}
              onClick={() =>
                void onSaveHeightRatio(selectedScaleProp.id, Number(propScaleMult.toFixed(2)))
              }
              className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 py-1.5 text-[11px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              {savingRatio ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="size-3.5" aria-hidden="true" />
              )}
              <span>保存 {propScaleMult.toFixed(2)}H 为该物件标准比例</span>
            </button>
          )}

          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">角色缩放（{activeCharacterRuntime.name}）</span>
              <span className="font-mono text-cyan-300 tabular-nums">
                {charScaleMult.toFixed(2)}×
              </span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.5}
              step={0.05}
              value={charScaleMult}
              onChange={(e) => setCharScaleMult(Number(e.target.value))}
              className="w-full cursor-pointer accent-cyan-400"
            />
          </label>

          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">物件水平间距</span>
              <span className="font-mono text-slate-300 tabular-nums">{propOffsetX}px</span>
            </div>
            <input
              type="range"
              min={-200}
              max={260}
              step={5}
              value={propOffsetX}
              onChange={(e) => setPropOffsetX(Number(e.target.value))}
              className="w-full cursor-pointer accent-slate-400"
            />
          </label>

          <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-slate-300">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={showHeightRuler}
                onChange={(e) => setShowHeightRuler(e.target.checked)}
                className="accent-emerald-400"
              />
              <span>显示身高标尺线</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={showGroundShadows}
                onChange={(e) => setShowGroundShadows(e.target.checked)}
                className="accent-rose-400"
              />
              <span>脚底接触阴影</span>
            </label>
          </div>
        </div>
      </section>
      </div>
    </div>
  )
}
