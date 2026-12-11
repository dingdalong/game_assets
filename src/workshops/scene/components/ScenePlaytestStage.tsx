import { useEffect, useMemo, useState } from 'react'
import {
  Box,
  Loader2,
  Lock,
  Palette,
  Ruler,
  Sparkles,
  UserRound,
} from 'lucide-react'
import {
  type RelightMoodId,
  type SavedProjectSummary,
  type SceneProject,
  type StylePack,
  type WorldMetricsSpec,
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
import { DEMO_PRESETS, generateDemoPack } from '@/lib/demoSprites'
import { RELIGHT_MOOD_ORDER, RELIGHT_MOOD_PRESETS } from '@/lib/relight2d'
import { cn } from '@/lib/utils'

export type PlaytestBgMode = 'layers' | 'tile' | 'master'

export interface ScenePlaytestStageProps {
  gameId: string | null
  scene: SceneProject
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  characters: readonly SavedProjectSummary[]
  preferredCharacterId?: string | null
  allowSceneRelight: boolean
  relightMood: RelightMoodId
  onRelightMoodChange: (mood: RelightMoodId) => void
  lanternOn: boolean
  onLanternChange: (next: boolean) => void
  showRulerOverlay: boolean
  onShowRulerOverlayChange: (next: boolean) => void
  showHitbox: boolean
  onShowHitboxChange: (next: boolean) => void
  showShadow: boolean
  onShowShadowChange: (next: boolean) => void
  charScale: number
  onCharScaleChange: (next: number) => void
  active: boolean
  onOpenStyleLab?: () => void
  onGenerateRelightMaps?: () => void
  canGenerateRelight?: boolean
}

const DEMO_CHAR_PREFIX = '__demo__:'

/**
 * Step 3 Playtest Canvas Wrapper:
 * - Hosts WebGL2 `PlayableCharacterCanvas` (Retina DPR, multi-layer parallax, foreground occlusion,
 *   dynamic lighting moods + pointer lantern, walkable bounds + collision hitbox, 1.0H ruler)
 * - Built-in Character Selector listing current game characters via `trpc.character.list` +
 *   dynamic compilation through `useCharacterRuntime`, with pure-browser demo fallback when empty.
 */
export function ScenePlaytestStage({
  gameId,
  scene,
  activeStylePack,
  worldMetrics,
  characters,
  preferredCharacterId = null,
  allowSceneRelight,
  relightMood,
  onRelightMoodChange,
  lanternOn,
  onLanternChange,
  showRulerOverlay,
  onShowRulerOverlayChange,
  showHitbox,
  onShowHitboxChange,
  showShadow,
  onShowShadowChange,
  charScale,
  onCharScaleChange,
  active,
  onOpenStyleLab,
  onGenerateRelightMaps,
  canGenerateRelight = false,
}: ScenePlaytestStageProps) {
  const playableCharacters = useMemo(
    () => characters.filter((c) => Boolean(c.masterUrl || c.previewUrl)),
    [characters]
  )

  const defaultDemoId = `${DEMO_CHAR_PREFIX}${DEMO_PRESETS[0]?.id ?? 'pixel_knight'}`

  const [selectedCharValue, setSelectedCharValue] = useState<string>('')
  const [playtestBgMode, setPlaytestBgMode] = useState<PlaytestBgMode>('layers')

  // Sync default selected character whenever game characters arrive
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

  // Auto-select best backdrop mode for current scene assets
  useEffect(() => {
    if (scene.layers.length > 0) setPlaytestBgMode('layers')
    else if (scene.tileUrl) setPlaytestBgMode('tile')
    else if (scene.masterUrl) setPlaytestBgMode('master')
  }, [scene.id, scene.layers.length, scene.tileUrl, scene.masterUrl])

  const isDemoSelection = !selectedCharValue || selectedCharValue.startsWith(DEMO_CHAR_PREFIX)
  const realCharacterId = isDemoSelection ? null : selectedCharValue

  // Load real character via shared React Query `useCharacterRuntime` hook
  const realRuntimeResult = useCharacterRuntime(gameId, realCharacterId, activeStylePack)

  // Procedural pure-browser demo character fallback (instant, $0, works even with 0 saved characters)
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

  const effectiveRuntime: PlayableCharacterRuntime =
    !isDemoSelection && realRuntimeResult.hasCharacter ? realRuntimeResult.runtime : demoRuntime

  const isPixelStyle = activeStylePack?.fusion.artRoute === 'pixel'

  const playtestBackdrop = useMemo<PlayableSceneBackdrop>(() => {
    if (playtestBgMode === 'tile' && scene.tileUrl) {
      return { kind: 'tile', tileUrl: scene.tileUrl, isPixelStyle }
    }
    if (playtestBgMode === 'master' && scene.masterUrl) {
      return { kind: 'master_image', imageUrl: scene.masterUrl, isPixelStyle }
    }
    if (scene.layers.length > 0) {
      return { kind: 'scene_layers', layers: scene.layers, isPixelStyle }
    }
    if (scene.tileUrl) {
      return { kind: 'tile', tileUrl: scene.tileUrl, isPixelStyle }
    }
    return { kind: 'master_image', imageUrl: scene.masterUrl || '', isPixelStyle }
  }, [playtestBgMode, scene.tileUrl, scene.masterUrl, scene.layers, isPixelStyle])

  return (
    <div className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
      {/* Top toolbar: Backdrop mode + Character selector + Scale + Hitbox & Ruler toggles */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="试跑背景模式"
            className="inline-flex items-center gap-0.5 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
          >
            <button
              type="button"
              disabled={scene.layers.length === 0}
              aria-pressed={playtestBgMode === 'layers'}
              onClick={() => setPlaytestBgMode('layers')}
              className={cn(
                'cursor-pointer rounded px-2.5 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                playtestBgMode === 'layers'
                  ? 'bg-emerald-500/20 text-emerald-100'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              多图层视差 ({scene.layers.length})
            </button>
            <button
              type="button"
              disabled={!scene.tileUrl}
              aria-pressed={playtestBgMode === 'tile'}
              onClick={() => setPlaytestBgMode('tile')}
              className={cn(
                'cursor-pointer rounded px-2.5 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                playtestBgMode === 'tile'
                  ? 'bg-cyan-500/20 text-cyan-100'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              无缝地砖无限平铺
            </button>
            <button
              type="button"
              disabled={!scene.masterUrl}
              aria-pressed={playtestBgMode === 'master'}
              onClick={() => setPlaytestBgMode('master')}
              className={cn(
                'cursor-pointer rounded px-2.5 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                playtestBgMode === 'master'
                  ? 'bg-violet-500/20 text-violet-100'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              整张定调图
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {/* Built-in Character Selector (Game Characters + Demo Fallback) */}
          <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
            <UserRound className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>试跑角色</span>
            <select
              aria-label="选择入景试跑角色"
              value={selectedCharValue}
              onChange={(e) => setSelectedCharValue(e.target.value)}
              className="max-w-[180px] cursor-pointer rounded-md border border-slate-700 bg-[#0D111A] px-2 py-1 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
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
              <optgroup label="内置演示角色 ($0)">
                {DEMO_PRESETS.map((preset) => (
                  <option key={preset.id} value={`${DEMO_CHAR_PREFIX}${preset.id}`}>
                    [演示] {preset.title}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>

          {/* Character Scale */}
          <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span>比例</span>
            <input
              type="range"
              aria-label="角色比例缩放"
              min={0.6}
              max={1.6}
              step={0.1}
              value={charScale}
              onChange={(e) => onCharScaleChange(Number(e.target.value))}
              className="w-18 cursor-pointer accent-cyan-400"
            />
            <span className="font-mono text-cyan-300 tabular-nums">{charScale.toFixed(1)}x</span>
          </label>

          {/* Collision Boundary / Hitbox toggle */}
          <button
            type="button"
            aria-pressed={showHitbox}
            onClick={() => onShowHitboxChange(!showHitbox)}
            title="显示角色碰撞框与脚底世界坐标锚点"
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
              showHitbox
                ? 'border-cyan-400/65 bg-cyan-500/18 text-cyan-200'
                : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:text-white'
            )}
          >
            <Box className="size-3" aria-hidden="true" />
            <span>碰撞边界</span>
          </button>

          {/* 1.0H Ruler & Grid toggle */}
          <button
            type="button"
            aria-pressed={showRulerOverlay}
            onClick={() => onShowRulerOverlayChange(!showRulerOverlay)}
            title="在场景画布上叠加 1.0H 标准成人身高线与 PPU 世界地砖网格"
            className={cn(
              'inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
              showRulerOverlay
                ? 'border-amber-400/65 bg-amber-500/18 text-amber-200'
                : 'border-slate-700 bg-[#0D111A] text-slate-300 hover:text-white'
            )}
          >
            <Ruler className="size-3" aria-hidden="true" />
            <span>1.0H 标尺</span>
          </button>

          {/* Contact shadow toggle */}
          <label className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-400">
            <input
              type="checkbox"
              checked={showShadow}
              onChange={(e) => onShowShadowChange(e.target.checked)}
              className="cursor-pointer accent-cyan-400"
            />
            <span>脚底阴影</span>
          </label>
        </div>
      </div>

      {/* Loading banner when switching game characters */}
      {!isDemoSelection && realRuntimeResult.isLoading && (
        <div className="flex items-center gap-2 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-200">
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          <span>正在加载所选角色的 8 向锚点与行走/待机/攻击动画帧…</span>
        </div>
      )}

      {/* WebGL2 Multi-layer Parallax + Dynamic Relighting + WASD/J Playtest Canvas (L-013 Retina DPR) */}
      <PlayableCharacterCanvas
        runtime={effectiveRuntime}
        backdrop={playtestBackdrop}
        charScale={charScale}
        worldMetrics={worldMetrics}
        sceneHeightHeroes={scene.sceneHeightHeroes}
        tileSpanUnits={scene.tileSpanUnits}
        showShadow={showShadow}
        showHitbox={showHitbox}
        showRulerOverlay={showRulerOverlay}
        relightMood={allowSceneRelight ? relightMood : 'off'}
        lanternOn={allowSceneRelight ? lanternOn : false}
        relightNormalUrl={allowSceneRelight ? (scene.relightMaps?.normalUrl ?? null) : null}
        relightDepthMetalUrl={
          allowSceneRelight ? (scene.relightMaps?.depthMetalUrl ?? null) : null
        }
        active={active}
      />

      {/* Bottom Real-Time HD-2D WebGL2 Lighting Mood Bar */}
      {!allowSceneRelight ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <Lock className="size-3.5 text-slate-500" aria-hidden="true" />
            <span>当前风格包未开放「场景 2.5D 法线与实时打光」能力。</span>
          </span>
          {onOpenStyleLab && (
            <button
              type="button"
              onClick={onOpenStyleLab}
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-amber-300 hover:text-amber-200"
            >
              <Palette className="size-3" aria-hidden="true" />
              <span>去风格实验室开启 →</span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-amber-500/25 bg-[#0D111A] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-amber-200">HD-2D 实时打光</span>
            <div
              role="group"
              aria-label="试跑实时光照氛围预设"
              className="inline-flex items-center gap-0.5 rounded-full border border-slate-700/80 bg-[#111622] p-0.5 text-[11px]"
            >
              {RELIGHT_MOOD_ORDER.map((mId) => {
                const m = RELIGHT_MOOD_PRESETS[mId]
                const activeMood = relightMood === mId
                return (
                  <button
                    key={mId}
                    type="button"
                    aria-pressed={activeMood}
                    title={m.shortDesc}
                    onClick={() => onRelightMoodChange(mId)}
                    className={cn(
                      'cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors',
                      activeMood
                        ? 'bg-amber-500/25 text-amber-100 ring-1 ring-amber-400/60'
                        : 'text-slate-400 hover:text-slate-100'
                    )}
                  >
                    {mId === 'off' ? '昼/原画' : m.labelZh}
                  </button>
                )
              })}
              <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-slate-700" />
              <button
                type="button"
                aria-pressed={lanternOn}
                title="开启跟随鼠标的暖色提灯点光源（开启后自动切入打光模式）"
                onClick={() => {
                  const next = !lanternOn
                  onLanternChange(next)
                  if (next && relightMood === 'off') onRelightMoodChange('candle')
                }}
                className={cn(
                  'cursor-pointer rounded-full px-2.5 py-0.5 font-medium transition-colors',
                  lanternOn
                    ? 'bg-orange-500/25 text-orange-100 ring-1 ring-orange-400/65'
                    : 'text-slate-300 hover:text-white'
                )}
              >
                🏮 提灯
              </button>
            </div>
            <span className="text-[10px] text-slate-400">
              {scene.relightMaps?.normalUrl && scene.relightMaps?.depthMetalUrl
                ? '已挂载真实 PBR 法线 + 深度/金属贴图'
                : '当前为 $0 程序化浮雕预览（可生成真实 PBR 贴图获得精确 3D 阴影）'}
            </span>
          </div>

          {canGenerateRelight && onGenerateRelightMaps && (
            <button
              type="button"
              onClick={onGenerateRelightMaps}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/22"
            >
              <Sparkles className="size-3" aria-hidden="true" />
              <span>
                {scene.relightMaps?.normalUrl ? '重生成 PBR 贴图' : '生成 PBR 光照贴图'}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  )
}
