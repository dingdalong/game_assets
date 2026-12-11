import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, UserRound } from 'lucide-react'
import {
  resolveWorldMetrics,
  type ColorGradeConfig,
  type ModularEquipmentPart,
  type PropIconAsset,
  type SavedProjectSummary,
  type SceneProject,
  type SceneProjectSummary,
  type StylePack,
  type UiAsset,
} from '@shared/types'
import {
  PlayableCharacterCanvas,
  type PlayableSceneBackdrop,
} from '@/components/PlayableCharacterCanvas'
import { useCharacterRuntime } from '@/workshops/character/hooks/useCharacterRuntime'
import {
  buildPlayableCharacterRuntime,
  type PlayableCharacterRuntime,
} from '@/lib/characterRuntime'
import { buildCssFilterFromGrade } from '@/lib/colorGrading'
import { DEMO_PRESETS, generateDemoPack } from '@/lib/demoSprites'
import { NineSliceBox } from '@/workshops/ui/components/NineSliceBox'

export interface LiveGradeStageCanvasProps {
  gameId: string | null
  activeStylePack: StylePack | null
  effectiveColorGrade: ColorGradeConfig
  characters: readonly SavedProjectSummary[]
  preferredCharacterId?: string | null
  scenes: readonly SceneProjectSummary[]
  activeScene: SceneProject | null
  onSelectScene: (sceneId: string) => void
  props: readonly PropIconAsset[]
  modularParts: readonly ModularEquipmentPart[]
  uiAssets: readonly UiAsset[]
  active: boolean
}

const DEMO_CHAR_PREFIX = '__demo__:'

/**
 * Full-Category Same-Screen Live Composite & Color-Grading Preview Stage (Step ②):
 * - Retina-sharp `PlayableCharacterCanvas` (L-013 DPR) running real `useCharacterRuntime`
 *   over the selected Scene (parallax layers / master / seamless tile)
 * - Retina-sharp `NineSliceBox` HUD overlay (panel, button, HP bar, 6-slot action hotbar with real Prop/Part icons)
 * - Real-time GPU LUT filter + shadow/highlight split-toning + vignette + before/after split-wipe comparison
 */
export function LiveGradeStageCanvas({
  gameId,
  activeStylePack,
  effectiveColorGrade,
  characters,
  preferredCharacterId = null,
  scenes,
  activeScene,
  onSelectScene,
  props,
  modularParts,
  uiAssets,
  active,
}: LiveGradeStageCanvasProps) {
  const playableCharacters = useMemo(
    () => characters.filter((c) => Boolean(c.masterUrl || c.previewUrl)),
    [characters]
  )
  const defaultDemoId = `${DEMO_CHAR_PREFIX}${DEMO_PRESETS[0]?.id ?? 'pixel_knight'}`
  // Null means automatic selection (prefers project's real character as soon as charactersQuery loads;
  // only stays on demo if the user explicitly picks a demo preset from the dropdown).
  const [userSelectedChar, setUserSelectedChar] = useState<string | null>(null)
  const [splitPct, setSplitPct] = useState(50)
  const [enableSplitCompare, setEnableSplitCompare] = useState(true)
  const [showHudDialog, setShowHudDialog] = useState(true)
  const [heroHp, setHeroHp] = useState(82)
  const [heroHpTrail, setHeroHpTrail] = useState(82)
  const hpTrailTimerRef = useRef<number | null>(null)

  useEffect(() => {
    setUserSelectedChar(null)
  }, [gameId])

  useEffect(() => {
    return () => {
      if (hpTrailTimerRef.current !== null) {
        window.clearTimeout(hpTrailTimerRef.current)
      }
    }
  }, [])

  const selectedCharValue = useMemo(() => {
    if (userSelectedChar) {
      if (userSelectedChar.startsWith(DEMO_CHAR_PREFIX)) return userSelectedChar
      if (playableCharacters.some((c) => c.id === userSelectedChar)) return userSelectedChar
    }
    if (preferredCharacterId && playableCharacters.some((c) => c.id === preferredCharacterId)) {
      return preferredCharacterId
    }
    if (playableCharacters.length > 0) {
      return playableCharacters[0].id
    }
    return defaultDemoId
  }, [userSelectedChar, playableCharacters, preferredCharacterId, defaultDemoId])

  const isDemoSelection = selectedCharValue.startsWith(DEMO_CHAR_PREFIX)
  const selectedRealCharId = !isDemoSelection && selectedCharValue ? selectedCharValue : null
  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'
  const worldMetrics = useMemo(
    () => resolveWorldMetrics(activeStylePack, isPixelStyle),
    [activeStylePack, isPixelStyle]
  )

  const charRuntimeQuery = useCharacterRuntime(gameId, selectedRealCharId, activeStylePack)

  const demoFallbackRuntime = useMemo<PlayableCharacterRuntime>(() => {
    const presetId = isDemoSelection
      ? selectedCharValue.slice(DEMO_CHAR_PREFIX.length)
      : (DEMO_PRESETS[0]?.id ?? 'pixel_knight')
    const preset = DEMO_PRESETS.find((p) => p.id === presetId) ?? DEMO_PRESETS[0]
    const pack = generateDemoPack(preset.id, preset.recommendedFrames, preset.recommendedSize)
    return buildPlayableCharacterRuntime({
      projectId: null,
      name: `${preset.title}（示例）`,
      config: {
        directionMode: 'mirror_5',
        walkFrameCount: preset.recommendedFrames,
        heightScale: 1.0,
      },
      processConfig: {
        outputMode: 'pixel',
        removeBackground: true,
        chromaHex: 'auto',
        chromaTolerance: 55,
        despillStrength: 45,
        quantizeToGrid: true,
        targetSize: preset.recommendedSize,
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
  }, [isDemoSelection, selectedCharValue, worldMetrics])

  const activeCharacterRuntime =
    selectedRealCharId && charRuntimeQuery.hasCharacter
      ? charRuntimeQuery.runtime
      : demoFallbackRuntime
  const activeCharacterPreviewUrl = selectedRealCharId ? charRuntimeQuery.previewUrl : null

  const hudPanel = useMemo(
    () => uiAssets.find((u) => u.category === 'panel') ?? null,
    [uiAssets]
  )
  const hudButton = useMemo(
    () => uiAssets.find((u) => u.category === 'button') ?? null,
    [uiAssets]
  )
  const hudBar = useMemo(
    () => uiAssets.find((u) => u.category === 'bar_frame') ?? null,
    [uiAssets]
  )
  const hudSlot = useMemo(
    () => uiAssets.find((u) => u.category === 'slot_frame') ?? null,
    [uiAssets]
  )

  const hotbarIcons = useMemo(() => {
    const icons: Array<{ id: string; name: string; imageUrl: string; isPixel: boolean }> = []
    for (const p of props) {
      if (p.category !== 'world_prop' && p.imageUrl) {
        icons.push({ id: p.id, name: p.name, imageUrl: p.imageUrl, isPixel: Boolean(p.isPixelStyle) })
      }
    }
    for (const part of modularParts) {
      if (part.imageUrl) {
        icons.push({
          id: part.id,
          name: part.name,
          imageUrl: part.imageUrl,
          isPixel: Boolean(isPixelStyle),
        })
      }
    }
    return icons.slice(0, 6)
  }, [props, modularParts, isPixelStyle])

  const lutCssFilter = useMemo(
    () => buildCssFilterFromGrade(effectiveColorGrade),
    [effectiveColorGrade]
  )

  const hudBackdrop: PlayableSceneBackdrop = useMemo(() => {
    if (activeScene && activeScene.layers.length > 0) {
      return {
        kind: 'scene_layers',
        layers: activeScene.layers,
        isPixelStyle,
      }
    }
    if (activeScene?.masterUrl) {
      return {
        kind: 'master_image',
        imageUrl: activeScene.masterUrl,
        isPixelStyle,
      }
    }
    if (activeScene?.tileUrl) {
      return {
        kind: 'tile',
        tileUrl: activeScene.tileUrl,
        isPixelStyle,
      }
    }
    return { kind: 'scene_layers', layers: [], isPixelStyle }
  }, [activeScene, isPixelStyle])

  const handleHitDamage = () => {
    setHeroHp((prev) => {
      const next = Math.max(12, prev - 22)
      if (hpTrailTimerRef.current !== null) window.clearTimeout(hpTrailTimerRef.current)
      hpTrailTimerRef.current = window.setTimeout(() => setHeroHpTrail(next), 420)
      return next
    })
  }

  const handleHealFull = () => {
    if (hpTrailTimerRef.current !== null) window.clearTimeout(hpTrailTimerRef.current)
    setHeroHp(100)
    setHeroHpTrail(100)
  }

  const showGradedOverlay = effectiveColorGrade.enabled
  const overlayLeftPct = enableSplitCompare ? splitPct : 0

  return (
    <div className="min-w-0 space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
      {/* Stage Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {/* Character selector */}
          <div className="inline-flex items-center gap-1.5">
            <UserRound className="size-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
            <select
              aria-label="切换合体试玩角色"
              value={selectedCharValue}
              onChange={(e) => setUserSelectedChar(e.target.value)}
              className="max-w-[180px] cursor-pointer rounded-lg border border-slate-700 bg-[#0D111A] px-2 py-1 text-xs text-slate-200 outline-none focus-visible:border-teal-400"
            >
              {playableCharacters.length > 0 && (
                <optgroup label="本项目角色">
                  {playableCharacters.map((c) => (
                    <option key={c.id} value={c.id}>
                      角色：{c.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="演示角色兜底">
                {DEMO_PRESETS.slice(0, 3).map((preset) => (
                  <option key={preset.id} value={`${DEMO_CHAR_PREFIX}${preset.id}`}>
                    示例：{preset.title}
                  </option>
                ))}
              </optgroup>
            </select>
            {charRuntimeQuery.isLoading && (
              <Loader2 className="size-3.5 animate-spin text-cyan-300" aria-hidden="true" />
            )}
          </div>

          {/* Scene selector */}
          {scenes.length > 0 && (
            <select
              aria-label="切换预览场景"
              value={activeScene?.id ?? ''}
              onChange={(e) => onSelectScene(e.target.value)}
              className="max-w-[180px] cursor-pointer rounded-lg border border-slate-700 bg-[#0D111A] px-2 py-1 text-xs text-slate-200 outline-none focus-visible:border-teal-400"
            >
              {scenes.map((s) => (
                <option key={s.id} value={s.id}>
                  场景：{s.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={handleHitDamage}
            className="cursor-pointer rounded-lg border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition-colors hover:bg-rose-500/20"
          >
            受击掉血 (-22%)
          </button>
          <button
            type="button"
            onClick={handleHealFull}
            className="cursor-pointer rounded-lg border border-emerald-500/35 bg-emerald-500/12 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/20"
          >
            喝药回满
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
            <input
              type="checkbox"
              checked={showHudDialog}
              onChange={(e) => setShowHudDialog(e.target.checked)}
              className="accent-teal-400"
            />
            <span>NPC 对话框</span>
          </label>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-amber-200">
          <input
            type="checkbox"
            checked={enableSplitCompare}
            onChange={(e) => setEnableSplitCompare(e.target.checked)}
            className="accent-amber-400"
          />
          <span>原片 / 调色分屏对比</span>
        </label>
      </div>

      {/* Live 16:9 Retina Composite Canvas + Real NineSliceBox HUD + GPU LUT Overlay (mounted strictly inside 16:9 stageBoxRef) */}
      <div className="w-full select-none">
        <PlayableCharacterCanvas
          runtime={activeCharacterRuntime}
          backdrop={hudBackdrop}
          worldMetrics={worldMetrics}
          active={active}
          hideFooterHint
          stageOverlay={
            <>
              {/* Generated HUD Overlay anchored tightly inside the 16:9 canvas */}
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-3">
                {/* Top-Left Hero Status HUD */}
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5 rounded-xl bg-slate-950/60 px-2.5 py-1.5 backdrop-blur-[2px]">
                    <div className="relative size-12 shrink-0">
                      {hudSlot?.imageUrl ? (
                        <NineSliceBox
                          imageUrl={hudSlot.imageUrl}
                          margins={hudSlot.sliceMargins}
                          width={48}
                          height={48}
                          pixelCrisp={Boolean(hudSlot.isPixelStyle)}
                        />
                      ) : (
                        <div className="h-full w-full rounded-lg border border-slate-600/80 bg-slate-900" />
                      )}
                      {activeCharacterPreviewUrl && (
                        <img
                          src={activeCharacterPreviewUrl}
                          alt={activeCharacterRuntime.name}
                          className={`absolute inset-1.5 h-[calc(100%-12px)] w-[calc(100%-12px)] object-contain ${
                            isPixelStyle ? 'pixel-crisp' : ''
                          }`}
                        />
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <div className="text-[11px] font-bold tracking-wide text-slate-100 drop-shadow">
                        {activeCharacterRuntime.name} · Lv.24
                      </div>
                      <div className="relative h-5 w-44">
                        <div className="absolute inset-x-3 inset-y-1.5 overflow-hidden rounded-sm bg-slate-950/90">
                          <div
                            className="absolute inset-y-0 left-0 bg-amber-100/85 transition-[width] duration-500"
                            style={{ width: `${heroHpTrail}%` }}
                          />
                          <div
                            className="absolute inset-y-0 left-0 bg-gradient-to-r from-rose-600 to-rose-400 transition-[width] duration-150"
                            style={{ width: `${heroHp}%` }}
                          />
                        </div>
                        {hudBar?.imageUrl && (
                          <NineSliceBox
                            imageUrl={hudBar.imageUrl}
                            margins={hudBar.sliceMargins}
                            width={176}
                            height={20}
                            pixelCrisp={Boolean(hudBar.isPixelStyle)}
                            className="absolute inset-0"
                          />
                        )}
                        <span className="absolute inset-0 flex items-center justify-center font-mono text-[9px] font-bold text-white tabular-nums drop-shadow">
                          HP {heroHp}%
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Bottom HUD Stack: Optional NPC Dialog + 6-Slot Action Bar */}
                <div className="flex flex-col items-center gap-2">
                  {showHudDialog && (
                    <div className="relative h-[78px] w-full max-w-[520px]">
                      {hudPanel?.imageUrl ? (
                        <NineSliceBox
                          imageUrl={hudPanel.imageUrl}
                          margins={hudPanel.sliceMargins}
                          width={520}
                          height={78}
                          pixelCrisp={Boolean(hudPanel.isPixelStyle)}
                          className="h-full w-full"
                        />
                      ) : (
                        <div className="h-full w-full rounded-xl border border-slate-600/80 bg-slate-950/85" />
                      )}
                      <div className="absolute inset-0 flex items-center justify-between gap-3 px-5 py-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-bold text-amber-200">
                            {activeCharacterRuntime.name}
                          </div>
                          <p className="truncate text-[11px] text-slate-100/95">
                            「全品类美术已通过 LUT 统一调色合体，可一键导出 Godot 4 / Unity 整包！」
                          </p>
                        </div>
                        <div className="relative h-8 w-24 shrink-0">
                          {hudButton?.imageUrl ? (
                            <NineSliceBox
                              imageUrl={hudButton.imageUrl}
                              margins={hudButton.sliceMargins}
                              width={96}
                              height={32}
                              pixelCrisp={Boolean(hudButton.isPixelStyle)}
                            />
                          ) : (
                            <div className="h-full w-full rounded border border-cyan-400/50 bg-cyan-900/80" />
                          )}
                          <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-white drop-shadow">
                            继续探索
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5 rounded-xl bg-slate-950/60 px-2.5 py-1.5 backdrop-blur-[2px]">
                    {Array.from({ length: 6 }, (_, idx) => {
                      const icon = hotbarIcons[idx]
                      return (
                        <div key={idx} className="relative size-10">
                          {hudSlot?.imageUrl ? (
                            <NineSliceBox
                              imageUrl={hudSlot.imageUrl}
                              margins={hudSlot.sliceMargins}
                              width={40}
                              height={40}
                              pixelCrisp={Boolean(hudSlot.isPixelStyle)}
                            />
                          ) : (
                            <div className="h-full w-full rounded border border-slate-700 bg-slate-900/90" />
                          )}
                          {icon && (
                            <img
                              src={icon.imageUrl}
                              alt={icon.name}
                              className={`absolute inset-1.5 h-[calc(100%-12px)] w-[calc(100%-12px)] object-contain ${
                                icon.isPixel ? 'pixel-crisp' : ''
                              }`}
                            />
                          )}
                          <span className="absolute top-0.5 left-1 font-mono text-[8px] font-bold text-slate-300/90 drop-shadow">
                            {idx + 1}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>

              {/* GPU-Accelerated LUT Grading Overlay (Full 16:9 Stage OR Right Split-Wipe Half) */}
              {showGradedOverlay && (
                <div
                  className="pointer-events-none absolute inset-y-0 right-0 z-20 overflow-hidden"
                  style={{
                    left: `${overlayLeftPct}%`,
                    backdropFilter: lutCssFilter !== 'none' ? lutCssFilter : undefined,
                    WebkitBackdropFilter: lutCssFilter !== 'none' ? lutCssFilter : undefined,
                  }}
                >
                  {effectiveColorGrade.shadowTintStrength > 0 && (
                    <div
                      className="absolute inset-0 mix-blend-soft-light"
                      style={{
                        background: `linear-gradient(to top, ${effectiveColorGrade.shadowTintHex}, transparent 68%)`,
                        opacity: Math.min(0.42, (effectiveColorGrade.shadowTintStrength / 100) * 0.45),
                      }}
                    />
                  )}
                  {effectiveColorGrade.highlightTintStrength > 0 && (
                    <div
                      className="absolute inset-0 mix-blend-screen"
                      style={{
                        background: `radial-gradient(circle at 50% 22%, ${effectiveColorGrade.highlightTintHex}, transparent 72%)`,
                        opacity: Math.min(0.24, (effectiveColorGrade.highlightTintStrength / 100) * 0.25),
                      }}
                    />
                  )}
                  {effectiveColorGrade.vignette > 0 && (
                    <div
                      className="absolute inset-0"
                      style={{
                        background: `radial-gradient(circle at 50% 50%, transparent 48%, rgba(4, 7, 14, ${(
                          (effectiveColorGrade.vignette / 100) *
                          0.72
                        ).toFixed(2)}) 100%)`,
                      }}
                    />
                  )}
                </div>
              )}

              {/* Split-Wipe Divider Bar */}
              {showGradedOverlay && enableSplitCompare && (
                <div
                  className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-amber-300 shadow-[0_0_10px_rgba(251,191,36,0.9)]"
                  style={{ left: `${splitPct}%` }}
                >
                  <span className="absolute top-2.5 -left-12 rounded bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
                    原片
                  </span>
                  <span className="absolute top-2.5 left-2 rounded bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-slate-950">
                    LUT 调色后
                  </span>
                </div>
              )}
            </>
          }
        />
      </div>

      {/* Split Compare Slider */}
      {enableSplitCompare && showGradedOverlay && (
        <div className="flex items-center gap-3">
          <span className="shrink-0 text-[11px] text-slate-400">分屏滑块</span>
          <input
            type="range"
            aria-label="原片与调色分屏对比位置"
            min={5}
            max={95}
            value={splitPct}
            onChange={(e) => setSplitPct(Number(e.target.value))}
            className="flex-1 accent-amber-400"
          />
          <span className="w-10 shrink-0 text-right font-mono text-[11px] text-amber-200 tabular-nums">
            {splitPct}%
          </span>
        </div>
      )}

      <p className="text-[11px] text-slate-400">
        提示：点击画布可用 <kbd className="rounded bg-slate-800 px-1 font-mono">WASD</kbd> / 方向键自由 8 向跑动、
        <kbd className="rounded bg-slate-800 px-1 font-mono">J</kbd> 挥击；右侧「调色」页实时微调 LUT 参数并自动保存到当前游戏项目。
      </p>
    </div>
  )
}
