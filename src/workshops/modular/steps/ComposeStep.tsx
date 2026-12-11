import { useState } from 'react'
import {
  ArrowRight,
  BookMarked,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Layers,
  Pencil,
  Sliders,
  Trash2,
} from 'lucide-react'
import {
  MODULAR_PART_SLOTS,
  type ModularComposeMode,
  type ModularPartSlot,
  type PaperDollRigConfig,
} from '@shared/types'
import { adaptModularFusionAudit, AuditBanner } from '@/components/AuditBanner'
import {
  CanvasMarkupMaskOverlay,
  type CanvasOverlayExport,
} from '@/components/CanvasMarkupMaskOverlay'
import { Button } from '@/components/ui/button'
import { VersionQuickPopover } from '@/components/VersionPanel'
import { downloadEquipmentIconPng } from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import { PaperDollRigEditor } from '../components/PaperDollRigEditor'
import type {
  CharacterOptionSummary,
  ModularBodyItem,
  ModularCompositeItem,
  ModularPartItem,
} from '../types'

export interface ComposeStepProps {
  bodies: readonly ModularBodyItem[]
  parts: readonly ModularPartItem[]
  composites: readonly ModularCompositeItem[]
  characters: readonly CharacterOptionSummary[]
  selectedBody: ModularBodyItem | null
  equippedPartIds: Partial<Record<ModularPartSlot, string>>
  activeComposite: ModularCompositeItem | null
  composeMode: ModularComposeMode
  swapMaskOpen: boolean
  onSwapMaskChange: (payload: CanvasOverlayExport) => void
  onCloseSwapMask: () => void
  stageView: 'fusion' | 'paper_doll'
  onStageViewChange: (view: 'fusion' | 'paper_doll') => void
  paperDollRig: PaperDollRigConfig
  savingPaperDoll?: boolean
  onPaperDollRigChange: (next: PaperDollRigConfig) => void
  isPixelStyle: boolean
  isJobRunning?: boolean
  onSelectComposite: (comp: ModularCompositeItem, opts?: { loadRecipe?: boolean; swapMode?: boolean }) => void
  onRenameComposite: (id: string, name: string) => void | Promise<void>
  onDeleteComposite: (id: string) => void | Promise<void>
  onActivateVersion: (compositeId: string, versionId: string) => void | Promise<void>
  onToggleStarVersion: (
    compositeId: string,
    versionId: string,
    starred: boolean
  ) => void | Promise<void>
  onDeleteVersion: (compositeId: string, versionId: string) => void | Promise<void>
  onSendToCharacterWorkshop: (composite: ModularCompositeItem) => void
  onOpenLinkedCharacter: (characterId: string) => void
}

export function ComposeStep({
  bodies,
  parts,
  composites,
  characters,
  selectedBody,
  equippedPartIds,
  activeComposite,
  composeMode,
  swapMaskOpen,
  onSwapMaskChange,
  onCloseSwapMask,
  stageView,
  onStageViewChange,
  paperDollRig,
  savingPaperDoll = false,
  onPaperDollRigChange,
  isPixelStyle,
  isJobRunning = false,
  onSelectComposite,
  onRenameComposite,
  onDeleteComposite,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onSendToCharacterWorkshop,
  onOpenLinkedCharacter,
}: ComposeStepProps) {
  const [compareWithBody, setCompareWithBody] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const equippedPartsList = MODULAR_PART_SLOTS.map((slot) => {
    const pid = equippedPartIds[slot]
    return pid ? parts.find((p) => p.id === pid) ?? null : null
  }).filter((p): p is ModularPartItem => p !== null)

  const activeAuditReport = activeComposite?.audit
    ? adaptModularFusionAudit(activeComposite.audit)
    : null

  const linkedChar = activeComposite?.linkedCharacterId
    ? characters.find((c) => c.id === activeComposite.linkedCharacterId) ?? null
    : null

  const commitRename = async (id: string) => {
    const trimmed = editingName.trim()
    setEditingId(null)
    if (!trimmed) return
    await onRenameComposite(id, trimmed)
  }

  const handleBatchDownloadEquippedIcons = async () => {
    for (const part of equippedPartsList) {
      if (!part.imageUrl) continue
      await downloadEquipmentIconPng({
        imageUrl: part.imageUrl,
        filename: `${part.id}_icon_128px.png`,
        size: 128,
        rarity: 'none',
        pixelCrisp: isPixelStyle,
      })
    }
  }

  return (
    <div className="space-y-4 p-4">
      {/* Stage Mode Switch: AI Secondary Fusion vs 2D PaperDoll Rig ($0) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-3.5 py-2">
        <div
          role="group"
          aria-label="合成工作区模式"
          className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={stageView === 'fusion'}
            onClick={() => onStageViewChange('fusion')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors',
              stageView === 'fusion'
                ? 'bg-violet-500/22 text-violet-100 ring-1 ring-violet-400/45'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Layers className="size-3.5" aria-hidden="true" />
            <span>AI 二次穿戴融合</span>
          </button>
          <button
            type="button"
            aria-pressed={stageView === 'paper_doll'}
            onClick={() => onStageViewChange('paper_doll')}
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 font-semibold transition-colors',
              stageView === 'paper_doll'
                ? 'bg-cyan-500/20 text-cyan-100 ring-1 ring-cyan-400/45'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            <Sliders className="size-3.5" aria-hidden="true" />
            <span>PaperDoll 纸娃娃挂点 ($0)</span>
          </button>
        </div>

        {stageView === 'fusion' && activeComposite && (
          <div className="flex items-center gap-1.5">
            {activeComposite.versions && activeComposite.versions.length > 0 && (
              <VersionQuickPopover
                entries={activeComposite.versions}
                activeVersionId={activeComposite.activeVersionId}
                triggerLabel="合成版本"
                panelTitle={`${activeComposite.name} · 版本`}
                showQuickCompare
                disabled={isJobRunning}
                onActivate={(entry) => onActivateVersion(activeComposite.id, entry.id)}
                onToggleStar={(entry, starred) =>
                  onToggleStarVersion(activeComposite.id, entry.id, starred)
                }
                onDelete={(entry) => onDeleteVersion(activeComposite.id, entry.id)}
              />
            )}
            <Button
              type="button"
              size="xs"
              onClick={() => onSendToCharacterWorkshop(activeComposite)}
              className="bg-cyan-400 font-bold text-slate-950 hover:bg-cyan-300"
            >
              <span>送去角色工坊</span>
              <ArrowRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {stageView === 'paper_doll' ? (
        <PaperDollRigEditor
          rig={paperDollRig}
          bodies={bodies}
          parts={parts}
          isPixelStyle={isPixelStyle}
          saving={savingPaperDoll}
          onChange={onPaperDollRigChange}
        />
      ) : (
        <>
          {/* Live Visual Recipe Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              {selectedBody ? (
                <div className="flex items-center gap-1.5 rounded-md border border-violet-500/35 bg-violet-500/10 px-2 py-1">
                  {selectedBody.imageUrl && (
                    <img
                      src={selectedBody.imageUrl}
                      alt={selectedBody.name}
                      className={cn(
                        'size-7 rounded object-contain pixel-checker-sm',
                        isPixelStyle && 'pixel-crisp'
                      )}
                    />
                  )}
                  <span className="text-[11px] font-semibold text-violet-100">
                    {selectedBody.name}
                  </span>
                </div>
              ) : (
                <span className="text-xs text-slate-500">请先在右侧选择一个素体</span>
              )}

              {equippedPartsList.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center gap-1.5 rounded-md border border-slate-700/90 bg-[#0D111A] px-2 py-1"
                >
                  <span className="text-[10px] text-slate-500">+</span>
                  {p.imageUrl && (
                    <img
                      src={p.imageUrl}
                      alt={p.name}
                      className={cn(
                        'size-7 rounded object-contain pixel-checker-sm',
                        isPixelStyle && 'pixel-crisp'
                      )}
                    />
                  )}
                  <span className="text-[11px] font-medium text-slate-200">{p.name}</span>
                </div>
              ))}
            </div>

            {equippedPartsList.length > 0 && (
              <button
                type="button"
                onClick={() => void handleBatchDownloadEquippedIcons()}
                className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-1 text-[11px] text-slate-300 transition-colors hover:border-cyan-400/50 hover:text-cyan-200"
              >
                <Download className="size-3" aria-hidden="true" />
                <span>下载全套装备图标 (128px)</span>
              </button>
            )}
          </div>

          {/* Optional Hard Mask Canvas for Localized Single-Slot Swap */}
          {composeMode === 'swap_slot' && swapMaskOpen && activeComposite?.imageUrl && (
            <div className="space-y-2 rounded-xl border border-cyan-500/35 bg-[#111622] p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-cyan-200">
                  局部换件硬遮罩画板（未涂区域 100% 锁定原图）
                </span>
                <button
                  type="button"
                  onClick={onCloseSwapMask}
                  className="cursor-pointer rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 hover:text-white"
                >
                  收起画板
                </button>
              </div>
              <CanvasMarkupMaskOverlay
                imageUrl={activeComposite.imageUrl}
                allowedModes={['mask']}
                initialMode="mask"
                pixelCrisp={isPixelStyle}
                maxHeightClass="max-h-[280px]"
                hintText="涂蓝要替换的部位（如手部武器或头盔），其余未涂区域将在服务端 100% 锁定原像素不变。"
                onChange={onSwapMaskChange}
              />
            </div>
          )}

          {/* Fusion Result Preview Stage */}
          <section className="relative flex min-h-[340px] flex-col items-center justify-center rounded-xl border border-slate-800/90 p-4 pixel-checker-sm">
            {activeComposite?.imageUrl ? (
              <>
                <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-100 backdrop-blur-xs">
                    <CheckCircle2 className="size-3" aria-hidden="true" />
                    <span>{activeComposite.name}</span>
                  </span>
                </div>

                <div className="absolute top-3 right-3 flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={!compareWithBody}
                    onClick={() => setCompareWithBody(false)}
                    className={cn(
                      'cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold',
                      !compareWithBody
                        ? 'bg-violet-500 text-white'
                        : 'bg-slate-950/85 text-slate-300 hover:text-white'
                    )}
                  >
                    融合定妆成品
                  </button>
                  <button
                    type="button"
                    aria-pressed={compareWithBody}
                    disabled={!selectedBody?.imageUrl}
                    onClick={() => setCompareWithBody(true)}
                    className={cn(
                      'cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-semibold disabled:opacity-45',
                      compareWithBody
                        ? 'bg-cyan-500 text-slate-950'
                        : 'bg-slate-950/85 text-slate-300 hover:text-white'
                    )}
                  >
                    并排对比原素体
                  </button>
                </div>

                {compareWithBody && selectedBody?.imageUrl ? (
                  <div className="flex flex-wrap items-end justify-center gap-8 pt-8">
                    <div className="flex flex-col items-center">
                      <img
                        src={selectedBody.imageUrl}
                        alt="原素体"
                        className={cn(
                          'size-64 object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.45)]',
                          isPixelStyle && 'pixel-crisp'
                        )}
                      />
                      <span className="mt-2 rounded bg-slate-950/85 px-2.5 py-0.5 text-[11px] text-slate-300">
                        原标准素体
                      </span>
                    </div>
                    <div className="flex flex-col items-center">
                      <img
                        src={activeComposite.imageUrl}
                        alt="融合定妆成品"
                        className={cn(
                          'size-64 object-contain drop-shadow-[0_6px_10px_rgba(0,0,0,0.45)]',
                          isPixelStyle && 'pixel-crisp'
                        )}
                      />
                      <span className="mt-2 rounded bg-violet-500/90 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                        AI 二次融合定妆
                      </span>
                    </div>
                  </div>
                ) : (
                  <img
                    src={activeComposite.imageUrl}
                    alt={activeComposite.name}
                    className={cn(
                      'mt-4 size-80 object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.5)]',
                      isPixelStyle && 'pixel-crisp'
                    )}
                  />
                )}
              </>
            ) : (
              <div className="flex max-w-md flex-col items-center text-center">
                <Layers className="size-10 text-slate-600" aria-hidden="true" />
                <p className="mt-2 text-xs font-medium text-slate-200">
                  在右侧选好标准素体 + 勾选装备件后，点击「AI 二次融合定妆」
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  自动复用角色定妆融合引擎，完成衣物贴合、披风垂落、右手握持与接触阴影，生成后可一键送去角色工坊做 8 向与动画。
                </p>
              </div>
            )}
          </section>

          {/* Unified AuditBanner powered by adaptModularFusionAudit */}
          {activeComposite && (
            <AuditBanner
              report={activeAuditReport}
              title="AI 穿戴融合体检"
              hideWhenEmpty
            />
          )}

          {/* Handoff CTA to Character Workshop */}
          {activeComposite && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/30 bg-cyan-500/8 px-4 py-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-cyan-100">
                  已就绪：将「{activeComposite.name}」送去角色工坊继续生成 8 向锚点与动作
                </div>
                <p className="mt-0.5 text-[11px] text-slate-300">
                  自动继承本融合图的设定圣经、色键底色、体型身高与装备配方
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {linkedChar && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenLinkedCharacter(linkedChar.id)}
                    className="border-cyan-400/50 bg-[#0D111A] text-cyan-100 hover:bg-cyan-500/15"
                  >
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    <span>查看已关联角色「{linkedChar.name}」</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={isJobRunning}
                  onClick={() => onSendToCharacterWorkshop(activeComposite)}
                  className="bg-cyan-400 font-bold text-slate-950 hover:bg-cyan-300"
                >
                  <span>送去角色工坊</span>
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          {/* Persistent Fusion Lookbook Gallery */}
          <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <BookMarked className="size-4 text-violet-300" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-white">
                  融合定妆画廊（{composites.length}）
                </h3>
              </div>
              <span className="text-[10px] text-slate-400">
                每次融合自动存入版本库，切页或刷新永不丢失
              </span>
            </div>

            {composites.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] px-3 py-5 text-center text-[11px] text-slate-500">
                暂无融合定妆记录。完成一次「AI 二次融合定妆」后会自动出现在此处，可随时回看对比、切换版本或送去角色工坊。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                {composites.map((comp) => {
                  const isViewing = activeComposite?.id === comp.id
                  const linked = comp.linkedCharacterId
                    ? characters.find((c) => c.id === comp.linkedCharacterId)
                    : null
                  return (
                    <div
                      key={comp.id}
                      className={cn(
                        'flex flex-col rounded-lg border bg-[#0D111A] p-2 transition-colors',
                        isViewing
                          ? 'border-violet-400/75 ring-1 ring-violet-400/30'
                          : 'border-slate-800 hover:border-slate-700'
                      )}
                    >
                      <button
                        type="button"
                        aria-label={`查看融合定妆 ${comp.name}`}
                        onClick={() => onSelectComposite(comp, { loadRecipe: true })}
                        className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker-sm"
                      >
                        {comp.imageUrl && (
                          <img
                            src={comp.imageUrl}
                            alt={comp.name}
                            className={cn('size-full object-contain p-1', isPixelStyle && 'pixel-crisp')}
                          />
                        )}
                        {comp.audit && (
                          <span
                            className={cn(
                              'absolute top-1 left-1 rounded px-1.5 py-0.5 font-mono text-[9px] font-bold',
                              comp.audit.passed
                                ? 'bg-emerald-500/85 text-slate-950'
                                : 'bg-amber-500/85 text-slate-950'
                            )}
                          >
                            {comp.audit.fusionNaturalnessScore}分
                          </span>
                        )}
                        {linked && (
                          <span className="absolute right-1 bottom-1 rounded bg-cyan-500/90 px-1.5 py-0.5 text-[9px] font-bold text-slate-950">
                            已入角色库
                          </span>
                        )}
                      </button>

                      <div className="mt-1.5 flex items-center justify-between gap-1">
                        {editingId === comp.id ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <input
                              type="text"
                              autoFocus
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitRename(comp.id)
                                if (e.key === 'Escape') setEditingId(null)
                              }}
                              className="w-full rounded border border-violet-400/70 bg-slate-950 px-1 py-0.5 text-[10px] text-white outline-none"
                            />
                            <button
                              type="button"
                              aria-label="保存融合名称"
                              onClick={() => void commitRename(comp.id)}
                              className="cursor-pointer rounded bg-violet-500 p-0.5 text-white"
                            >
                              <Check className="size-2.5" aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <span className="truncate text-[11px] font-semibold text-slate-100">
                            {comp.name}
                          </span>
                        )}

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            aria-label={`重命名融合定妆 ${comp.name}`}
                            title="重命名"
                            onClick={() => {
                              setEditingId(comp.id)
                              setEditingName(comp.name)
                            }}
                            className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                          >
                            <Pencil className="size-2.5" aria-hidden="true" />
                          </button>
                          {confirmDeleteId === comp.id ? (
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null)
                                void onDeleteComposite(comp.id)
                              }}
                              onBlur={() => setConfirmDeleteId(null)}
                              className="cursor-pointer rounded bg-rose-500 px-1 py-0.5 text-[9px] font-semibold text-white"
                            >
                              删?
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label={`删除融合定妆 ${comp.name}`}
                              title="删除融合定妆"
                              onClick={() => setConfirmDeleteId(comp.id)}
                              className="cursor-pointer rounded p-0.5 text-slate-500 hover:text-rose-300"
                            >
                              <Trash2 className="size-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="mt-1.5 flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            onSelectComposite(comp, { loadRecipe: true, swapMode: true })
                          }
                          className="flex-1 cursor-pointer rounded border border-slate-700 bg-[#111622] py-0.5 text-[10px] font-medium text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                        >
                          载入局部换件
                        </button>
                        {comp.imageUrl && (
                          <button
                            type="button"
                            aria-label={`下载融合定妆 ${comp.name}`}
                            title="下载透明原图"
                            onClick={() =>
                              void downloadEquipmentIconPng({
                                imageUrl: comp.imageUrl!,
                                filename: `${comp.id}.png`,
                                size: 1024,
                                rarity: 'none',
                                pixelCrisp: isPixelStyle,
                              })
                            }
                            className="cursor-pointer rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-slate-400 hover:border-cyan-400/50 hover:text-cyan-200"
                          >
                            <Download className="size-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
