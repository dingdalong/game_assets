import { useEffect, useMemo, useState } from 'react'
import { Contrast, Eye, Film, Grid } from 'lucide-react'
import type { JobRecord } from '@shared/jobs'
import type { CharacterSummary } from '@shared/character'
import type {
  PropIconAsset,
  StylePack,
  WorldMetricsSpec,
} from '@shared/types'
import { adaptPropSilhouetteAudit, AuditBanner } from '@/components/AuditBanner'
import { cn } from '@/lib/utils'
import { BackpackGridInspector } from '../components/BackpackGridInspector'
import { VfxLoopPlayer } from '../components/VfxLoopPlayer'
import {
  WorldScaleChecker,
  type ScaleBackdropChoice,
} from '../components/WorldScaleChecker'
import type { ScenePropSourceEntry, UnifiedIconEntry } from '../propHelpers'

export type PropInspectMode = 'grid' | 'world_scale' | 'vfx'

export interface InspectStepProps {
  gameId: string | null
  activeProp: PropIconAsset | null
  propsList: readonly PropIconAsset[]
  unifiedIcons: readonly UnifiedIconEntry[]
  sceneProps: readonly ScenePropSourceEntry[]
  backdropChoices: readonly ScaleBackdropChoice[]
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  activeStylePack: StylePack | null
  worldMetrics: WorldMetricsSpec
  isPixelStyle: boolean
  demoMode: boolean
  auditJob: JobRecord | null
  generateJob: JobRecord | null
  savingRatio?: boolean
  onSelectPropId: (propId: string) => void
  onSaveHeightRatio: (propId: string, ratio: number) => Promise<void>
  onUpdateVfxFps: (propId: string, fps: number) => void
  onTriggerAudit: () => Promise<void>
}

/**
 * Step 2 (`inspect` — 剪影与实景):
 * - Sub-tabs:
 *   1. `grid`: RPG Backpack Grid + 1-6 Skill Hotbar + Pure-Black Silhouette Blind Test + Retina L-013 Focus Card
 *   2. `world_scale`: Scene Backdrop × Character Height Ruler × World Prop Scale Comparator (`useCharacterRuntime`)
 *   3. `vfx`: Retina DPR VFX Sprite Sheet Loop Player (with scene overlay & frame scrubber)
 * - Integrates shared `AuditBanner` (`adaptPropSilhouetteAudit`) + `prop.audit` trigger.
 */
export function InspectStep({
  gameId,
  activeProp,
  propsList,
  unifiedIcons,
  sceneProps,
  backdropChoices,
  characters,
  preferredCharacterId = null,
  activeStylePack,
  worldMetrics,
  isPixelStyle,
  demoMode,
  auditJob,
  generateJob,
  savingRatio = false,
  onSelectPropId,
  onSaveHeightRatio,
  onUpdateVfxFps,
  onTriggerAudit,
}: InspectStepProps) {
  const vfxProps = useMemo(
    () => propsList.filter((p) => p.category === 'vfx_sheet' && Boolean(p.imageUrl)),
    [propsList]
  )

  const [mode, setMode] = useState<PropInspectMode>(() => {
    if (activeProp?.category === 'vfx_sheet') return 'vfx'
    if (activeProp?.category === 'world_prop') return 'world_scale'
    return 'grid'
  })

  const [selectedVfxId, setSelectedVfxId] = useState<string>('')
  const [selectedVfxVariantId, setSelectedVfxVariantId] = useState<string | null>(null)
  const [vfxSceneIdx, setVfxSceneIdx] = useState<number>(0)

  // Auto-align default tab when user explicitly switches to a VFX prop
  useEffect(() => {
    if (activeProp?.category === 'vfx_sheet' && activeProp.imageUrl) {
      setSelectedVfxId(activeProp.id)
      setSelectedVfxVariantId(null)
    }
  }, [activeProp?.id, activeProp?.category, activeProp?.imageUrl])

  useEffect(() => {
    if (selectedVfxId && vfxProps.some((p) => p.id === selectedVfxId)) return
    setSelectedVfxId(vfxProps[0]?.id ?? '')
    setSelectedVfxVariantId(null)
  }, [selectedVfxId, vfxProps])

  const selectedVfxProp = useMemo(
    () => vfxProps.find((p) => p.id === selectedVfxId) ?? vfxProps[0] ?? null,
    [vfxProps, selectedVfxId]
  )

  const selectedVfxImageUrl = useMemo(() => {
    if (!selectedVfxProp) return null
    if (selectedVfxVariantId) {
      const found = selectedVfxProp.variants.find((v) => v.id === selectedVfxVariantId)
      if (found?.imageUrl) return found.imageUrl
    }
    return selectedVfxProp.imageUrl ?? null
  }, [selectedVfxProp, selectedVfxVariantId])

  const auditReport = useMemo(
    () => (activeProp?.lastAudit ? adaptPropSilhouetteAudit(activeProp.lastAudit) : null),
    [activeProp?.lastAudit]
  )

  const vfxBackdropUrl = backdropChoices[vfxSceneIdx]?.url ?? null

  return (
    <div className="space-y-4 p-4">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Contrast className="size-4 text-rose-300" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-white">
              剪影盲测、RPG 背包模拟与实景比例比对（本地 $0）
            </h1>
          </div>
          <p className="text-[11px] text-slate-400">
            汇集当前游戏全部道具/变体、体模装备拆件与场景提取物件，按高分屏 1:1 物理像素验收辨识度与实景比例。
          </p>
        </div>

        <div
          role="tablist"
          aria-label="剪影与实景检验模式"
          className="inline-flex flex-wrap rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'grid'}
            onClick={() => setMode('grid')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors',
              mode === 'grid'
                ? 'bg-rose-500/20 text-rose-100 ring-1 ring-rose-400/40'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Grid className="size-3.5" aria-hidden="true" />
            <span>背包与剪影盲测 ({unifiedIcons.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={mode === 'world_scale'}
            onClick={() => setMode('world_scale')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors',
              mode === 'world_scale'
                ? 'bg-amber-500/20 text-amber-100 ring-1 ring-amber-400/40'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Eye className="size-3.5" aria-hidden="true" />
            <span>场景实景与身高标尺</span>
          </button>

          {vfxProps.length > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'vfx'}
              onClick={() => setMode('vfx')}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors',
                mode === 'vfx'
                  ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/40'
                  : 'text-slate-400 hover:text-slate-200'
              )}
            >
              <Film className="size-3.5" aria-hidden="true" />
              <span>VFX 特效循环 ({vfxProps.length})</span>
            </button>
          )}
        </div>
      </div>

      {/* Active Prop AI Silhouette Readability Audit Banner */}
      {activeProp?.imageUrl && (
        <AuditBanner
          report={auditReport}
          title={`当前资产 AI 剪影体检：${activeProp.name}`}
          emptyText="可调用 Gemini 视觉质检评估 32px 小图剪影辨识度与画风契合度。"
          onReaudit={onTriggerAudit}
          reauditLabel={auditReport ? '重新体检' : '执行 AI 剪影体检'}
          isReauditRunning={Boolean(auditJob)}
          reauditCostUsd={0.001}
          reauditDisabled={Boolean(generateJob)}
          demoMode={demoMode}
        />
      )}

      {/* Sub-mode Views */}
      {mode === 'grid' && (
        <BackpackGridInspector
          unifiedIcons={unifiedIcons}
          iconFillRatio={worldMetrics.iconFillRatio}
          activePropId={activeProp?.id ?? null}
          onSelectPropId={onSelectPropId}
        />
      )}

      {mode === 'world_scale' && (
        <WorldScaleChecker
          gameId={gameId}
          activeProp={activeProp}
          propsList={propsList}
          sceneProps={sceneProps}
          backdropChoices={backdropChoices}
          characters={characters}
          preferredCharacterId={preferredCharacterId}
          activeStylePack={activeStylePack}
          worldMetrics={worldMetrics}
          isPixelStyle={isPixelStyle}
          savingRatio={savingRatio}
          onSaveHeightRatio={onSaveHeightRatio}
        />
      )}

      {mode === 'vfx' && (
        <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
          {selectedVfxProp && selectedVfxImageUrl ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="pf-vfx-select" className="text-xs text-slate-300">
                    检验特效资产
                  </label>
                  <select
                    id="pf-vfx-select"
                    value={selectedVfxProp.id}
                    onChange={(e) => {
                      setSelectedVfxId(e.target.value)
                      setSelectedVfxVariantId(null)
                    }}
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-xs text-slate-100"
                  >
                    {vfxProps.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}（{v.frameCount || 6} 帧）
                      </option>
                    ))}
                  </select>

                  {selectedVfxProp.variants.length > 0 && (
                    <div className="inline-flex items-center gap-1 text-[11px]">
                      <button
                        type="button"
                        aria-pressed={selectedVfxVariantId === null}
                        onClick={() => setSelectedVfxVariantId(null)}
                        className={cn(
                          'cursor-pointer rounded border px-2 py-0.5',
                          selectedVfxVariantId === null
                            ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400'
                        )}
                      >
                        默认态
                      </button>
                      {selectedVfxProp.variants.map((vr) => (
                        <button
                          key={vr.id}
                          type="button"
                          aria-pressed={selectedVfxVariantId === vr.id}
                          onClick={() => setSelectedVfxVariantId(vr.id)}
                          className={cn(
                            'cursor-pointer rounded border px-2 py-0.5',
                            selectedVfxVariantId === vr.id
                              ? 'border-cyan-400/70 bg-cyan-500/20 text-cyan-100'
                              : 'border-slate-800 bg-[#0D111A] text-slate-400'
                          )}
                        >
                          {vr.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {backdropChoices.length > 0 && (
                  <select
                    aria-label="叠加实景背景"
                    value={vfxSceneIdx}
                    onChange={(e) => setVfxSceneIdx(Number(e.target.value))}
                    className="cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-200"
                  >
                    {backdropChoices.map((b, idx) => (
                      <option key={b.id} value={idx}>
                        叠加场景：{b.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <VfxLoopPlayer
                propId={selectedVfxProp.id}
                propName={selectedVfxProp.name}
                imageUrl={selectedVfxImageUrl}
                sheetCols={selectedVfxProp.sheetCols}
                sheetRows={selectedVfxProp.sheetRows}
                frameCount={selectedVfxProp.frameCount}
                fps={selectedVfxProp.fps ?? 10}
                onFpsChange={(nextFps) => onUpdateVfxFps(selectedVfxProp.id, nextFps)}
                isPixelStyle={selectedVfxProp.isPixelStyle}
                sceneBackdropUrl={vfxBackdropUrl}
                displaySize={240}
                showStripOverview
              />
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-6 text-center text-xs text-slate-500">
              当前游戏还没有 2D 特效序列帧（`vfx_sheet`）资产，可在第 1 步切换到「特效序列帧」分类生成。
            </div>
          )}
        </section>
      )}
    </div>
  )
}
