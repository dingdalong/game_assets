import { useMemo, useState } from 'react'
import { ArrowRight, Eye, Frame, Layers } from 'lucide-react'
import type { CharacterSummary } from '@shared/character'
import type {
  NineSliceMargins,
  SceneRecord,
  SceneSummary,
  StylePack,
  UiAsset,
  UiHudThemeBinding,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { AuditBanner, adaptUiReadabilityAudit } from '@/components/AuditBanner'
import {
  InteractiveNineSliceEditor,
  type UiCanvasBackdrop,
} from '../components/InteractiveNineSliceEditor'
import { LiveHudPreview } from '../components/LiveHudPreview'
import {
  NineSliceStretchCanvas,
  type HudHotbarIconItem,
} from '../components/NineSliceStretchCanvas'

export interface PreviewStepProps {
  gameId: string | null
  activeStylePack: StylePack | null
  asset: UiAsset
  allUiAssets: readonly UiAsset[]
  margins: NineSliceMargins
  marginsDirty: boolean
  savingMargins: boolean
  onMarginsChange: (next: NineSliceMargins) => void
  onSaveMargins: () => void | Promise<void>
  onImageDimensions: (dims: { width: number; height: number }) => void
  previewKind: 'png' | 'svg'
  onPreviewKindChange: (kind: 'png' | 'svg') => void
  backdrop: UiCanvasBackdrop
  onBackdropChange: (backdrop: UiCanvasBackdrop) => void
  showGuides: boolean
  onShowGuidesChange: (show: boolean) => void
  stretchW: number
  stretchH: number
  onStretchWChange: (w: number) => void
  onStretchHChange: (h: number) => void
  hotbarIcons: readonly HudHotbarIconItem[]
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  scenes: readonly SceneSummary[]
  activeScene: SceneRecord | null
  selectedSceneId: string | null
  onSelectSceneId: (sceneId: string) => void
  hudBinding?: UiHudThemeBinding | null
  onHudBindingChange: (next: UiHudThemeBinding) => void
  auditJob: JobRecord | null
  submitting: boolean
  apiKeyMissing: boolean
  onAudit: () => void | Promise<void>
  onGoToExport: () => void
}

export function PreviewStep({
  gameId,
  activeStylePack,
  asset,
  allUiAssets,
  margins,
  marginsDirty,
  savingMargins,
  onMarginsChange,
  onSaveMargins,
  onImageDimensions,
  previewKind,
  onPreviewKindChange,
  backdrop,
  onBackdropChange,
  showGuides,
  onShowGuidesChange,
  stretchW,
  stretchH,
  onStretchWChange,
  onStretchHChange,
  hotbarIcons,
  characters,
  preferredCharacterId,
  scenes,
  activeScene,
  selectedSceneId,
  onSelectSceneId,
  hudBinding,
  onHudBindingChange,
  auditJob,
  submitting,
  apiKeyMissing,
  onAudit,
  onGoToExport,
}: PreviewStepProps) {
  const [subTab, setSubTab] = useState<'nine_slice' | 'live_hud'>('nine_slice')

  const unifiedAudit = useMemo(
    () => (asset.lastAudit ? adaptUiReadabilityAudit(asset.lastAudit) : null),
    [asset.lastAudit]
  )

  const defaultHeroName = useMemo(() => {
    const matched = characters.find((c) => c.id === preferredCharacterId) ?? characters[0]
    return matched?.name || '星辉冒险者'
  }, [characters, preferredCharacterId])

  return (
    <div className="space-y-4 p-4">
      {/* Top Preview Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Eye className="size-4 text-sky-300" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-white">
              Retina 9-Slice 交互切线、多尺寸拉伸 & 深色 HUD 实景验收（本地 $0）
            </h1>
          </div>
          <p className="text-[11px] text-slate-400">
            拖动标线实时微调九宫格安全边，验证 Retina 高分屏无糊化、深色 HUD 无白框（L-015）以及全工坊可玩画面合体效果。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="UI 预览模式"
            className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-1 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'nine_slice'}
              onClick={() => setSubTab('nine_slice')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors ${
                subTab === 'nine_slice'
                  ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/45'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Frame className="size-3.5" aria-hidden="true" />
              <span>9-Slice 与多尺寸拉伸</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'live_hud'}
              onClick={() => setSubTab('live_hud')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors ${
                subTab === 'live_hud'
                  ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/45'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="size-3.5" aria-hidden="true" />
              <span>深色 HUD 与实景试玩</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onGoToExport}
            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/25"
          >
            <span>下一步：批量导出 UI 套件</span>
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Integrated Readability & 9-Slice AuditBanner */}
      <AuditBanner
        report={unifiedAudit}
        title="UI 可读性与 9-Slice 质量体检"
        emptyText="尚未对该 UI 组件执行 AI 可读性与九宫格拉伸体检。"
        onReaudit={onAudit}
        reauditLabel="执行 UI 体检"
        isReauditRunning={Boolean(auditJob) || submitting}
        reauditCostUsd={0.001}
        apiKeyMissing={apiKeyMissing}
      />

      {subTab === 'nine_slice' ? (
        <div className="space-y-4">
          <InteractiveNineSliceEditor
            asset={asset}
            margins={margins}
            onMarginsChange={onMarginsChange}
            onSaveMargins={onSaveMargins}
            savingMargins={savingMargins}
            marginsDirty={marginsDirty}
            previewKind={previewKind}
            onPreviewKindChange={onPreviewKindChange}
            backdrop={backdrop}
            onBackdropChange={onBackdropChange}
            showGuides={showGuides}
            onShowGuidesChange={onShowGuidesChange}
            onImageDimensions={onImageDimensions}
            compact
          />

          <NineSliceStretchCanvas
            asset={asset}
            margins={margins}
            characterName={defaultHeroName}
            hotbarIcons={hotbarIcons}
            backdrop={backdrop}
            stretchW={stretchW}
            stretchH={stretchH}
            onStretchWChange={onStretchWChange}
            onStretchHChange={onStretchHChange}
          />
        </div>
      ) : (
        <LiveHudPreview
          gameId={gameId}
          activeStylePack={activeStylePack}
          uiAssets={allUiAssets}
          selectedAsset={asset}
          hotbarIcons={hotbarIcons}
          characters={characters}
          preferredCharacterId={preferredCharacterId}
          scenes={scenes}
          activeScene={activeScene}
          selectedSceneId={selectedSceneId}
          onSelectSceneId={onSelectSceneId}
          hudBinding={hudBinding}
          onHudBindingChange={onHudBindingChange}
          active={subTab === 'live_hud'}
        />
      )}
    </div>
  )
}
