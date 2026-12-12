import { Download, Layers, Sparkles } from 'lucide-react'
import type { CharacterSummary } from '@shared/character'
import type {
  RelightMoodId,
  SceneRecord,
  StylePack,
  WorldMetricsSpec,
} from '@shared/types'
import { ScenePlaytestStage } from '../components/ScenePlaytestStage'

export interface PlaytestStepProps {
  gameId: string | null
  scene: SceneRecord
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  characters: readonly CharacterSummary[]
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
  apiKeyMissing: boolean
  onOpenStyleLab?: () => void
  onOpenExportTab: () => void
  onTriggerRelightMaps?: () => void
}

export function PlaytestStep({
  gameId,
  scene,
  activeStylePack,
  worldMetrics,
  characters,
  preferredCharacterId,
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
  apiKeyMissing,
  onOpenStyleLab,
  onOpenExportTab,
  onTriggerRelightMaps,
}: PlaytestStepProps) {
  const occluderCount = scene.layers.filter((l) => l.visible && l.inFrontOfCharacter).length

  return (
    <div className="space-y-4 p-4">
      <ScenePlaytestStage
        gameId={gameId}
        scene={scene}
        activeStylePack={activeStylePack}
        worldMetrics={worldMetrics}
        characters={characters}
        preferredCharacterId={preferredCharacterId}
        allowSceneRelight={allowSceneRelight}
        relightMood={relightMood}
        onRelightMoodChange={onRelightMoodChange}
        lanternOn={lanternOn}
        onLanternChange={onLanternChange}
        showRulerOverlay={showRulerOverlay}
        onShowRulerOverlayChange={onShowRulerOverlayChange}
        showHitbox={showHitbox}
        onShowHitboxChange={onShowHitboxChange}
        showShadow={showShadow}
        onShowShadowChange={onShowShadowChange}
        charScale={charScale}
        onCharScaleChange={onCharScaleChange}
        active={active}
        onOpenStyleLab={onOpenStyleLab}
        onGenerateRelightMaps={onTriggerRelightMaps}
        canGenerateRelight={Boolean(!apiKeyMissing && scene.masterUrl && onTriggerRelightMaps)}
      />

      {/* Scene Readiness Summary & Quick Export CTA */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-slate-300">
          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
            <Layers className="size-3.5 text-emerald-300" aria-hidden="true" />
            <span>场景资产就绪概览</span>
          </span>
          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] tabular-nums">
            图层 {scene.layers.length}（前景遮挡 {occluderCount}）
          </span>
          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] tabular-nums">
            无缝地砖 {scene.tileUrl ? '✓' : '—'}
          </span>
          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] tabular-nums">
            自动砖 {scene.autoTile?.imageUrl ? '✓' : '—'}
          </span>
          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] tabular-nums">
            物件 {scene.props.length}
          </span>
          <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-amber-200">
            <Sparkles className="size-3" aria-hidden="true" />
            <span>PBR {scene.relightMaps?.normalUrl ? '已挂载' : '程序化'}</span>
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenExportTab}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-300"
        >
          <Download className="size-3.5" aria-hidden="true" />
          <span>打开右侧「导出」面板</span>
        </button>
      </div>
    </div>
  )
}
