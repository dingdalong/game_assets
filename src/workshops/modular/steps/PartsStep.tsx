import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, ImagePlus, Link2, Loader2, Pencil, Shirt, Trash2 } from 'lucide-react'
import {
  getModularPartSlotMeta,
  MODULAR_PART_SLOT_OPTIONS,
  type ModularPartSlot,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { EmptyState } from '@/components/EmptyState'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { VersionQuickPopover } from '@/components/VersionPanel'
import type { IconRarityFrame } from '@/lib/iconExport'
import { cn } from '@/lib/utils'
import { EquipmentIconInspector } from '../components/EquipmentIconInspector'
import { ExtractPartsStatusBanner } from '../components/ExtractPartsStatusBanner'
import type { ModularPartItem } from '../types'

export interface PartsStepProps {
  parts: readonly ModularPartItem[]
  selectedPart: ModularPartItem | null
  slotFilter: ModularPartSlot | 'all'
  onSlotFilterChange: (next: ModularPartSlot | 'all') => void
  equippedPartIds: Partial<Record<ModularPartSlot, string>>
  onToggleEquipPart: (part: ModularPartItem) => void
  isPixelStyle: boolean
  iconFillRatio?: number
  iconRarity: IconRarityFrame
  onIconRarityChange: (next: IconRarityFrame) => void
  silhouetteMode: boolean
  onSilhouetteModeChange: (next: boolean) => void
  extractJob: JobRecord | null
  apiKeyMissing?: boolean
  retryingExtract?: boolean
  onRetryExtractJob?: (jobId: string) => void | Promise<void>
  onCancelJob?: (jobId: string) => void | Promise<void>
  isJobRunning?: boolean
  uploading?: boolean
  onSelectPart: (id: string) => void
  onRenamePart: (id: string, name: string) => void | Promise<void>
  onDeletePart: (id: string) => void | Promise<void>
  onUploadPartImage: (file: File, targetPartId?: string | null) => void | Promise<void>
  onActivateVersion: (partId: string, versionId: string) => void | Promise<void>
  onToggleStarVersion: (partId: string, versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (partId: string, versionId: string) => void | Promise<void>
  onGoToCompose: () => void
  onFocusCreateForm: () => void
}

export function PartsStep({
  parts,
  selectedPart,
  slotFilter,
  onSlotFilterChange,
  equippedPartIds,
  onToggleEquipPart,
  isPixelStyle,
  iconFillRatio = 0.78,
  iconRarity,
  onIconRarityChange,
  silhouetteMode,
  onSilhouetteModeChange,
  extractJob,
  apiKeyMissing = false,
  retryingExtract = false,
  onRetryExtractJob,
  onCancelJob,
  isJobRunning = false,
  uploading = false,
  onSelectPart,
  onRenamePart,
  onDeletePart,
  onUploadPartImage,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onGoToCompose,
  onFocusCreateForm,
}: PartsStepProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const replaceFileInputRef = useRef<HTMLInputElement>(null)
  const newUploadFileInputRef = useRef<HTMLInputElement>(null)

  const filteredParts = useMemo(
    () => (slotFilter === 'all' ? parts : parts.filter((p) => p.slot === slotFilter)),
    [parts, slotFilter]
  )

  const commitRename = async (id: string) => {
    const trimmed = editingName.trim()
    setEditingId(null)
    if (!trimmed) return
    await onRenamePart(id, trimmed)
  }

  const getPartDeleteBlockReason = (part: ModularPartItem): string | null => {
    const refs = part.referencedBy ?? []
    if (refs.length === 0) return null
    return `已被 ${refs.slice(0, 3).join('、')}${refs.length > 3 ? ` 等 ${refs.length} 项` : ''} 引用，请先删除下游合成图`
  }

  return (
    <div className="space-y-4 p-4">
      <input
        ref={replaceFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f && selectedPart) void onUploadPartImage(f, selectedPart.id)
        }}
      />
      <input
        ref={newUploadFileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void onUploadPartImage(f, null)
        }}
      />

      {/* Batch Extract Parts Job Progress & Partial-Failure Recovery Banner */}
      <ExtractPartsStatusBanner
        job={extractJob}
        apiKeyMissing={apiKeyMissing}
        retrying={retryingExtract}
        onRetryFailed={onRetryExtractJob}
        onCancel={onCancelJob}
      />

      {/* Slot Filter Bar + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={slotFilter === 'all'}
            onClick={() => onSlotFilterChange('all')}
            className={cn(
              'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              slotFilter === 'all'
                ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/40'
                : 'bg-[#0D111A] text-slate-400 hover:text-slate-200'
            )}
          >
            全部 ({parts.length})
          </button>
          {MODULAR_PART_SLOT_OPTIONS.map((opt) => {
            const count = parts.filter((p) => p.slot === opt.id).length
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={slotFilter === opt.id}
                onClick={() => onSlotFilterChange(opt.id)}
                className={cn(
                  'cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  slotFilter === opt.id
                    ? 'bg-violet-500/20 text-violet-100 ring-1 ring-violet-400/40'
                    : 'bg-[#0D111A] text-slate-400 hover:text-slate-200'
                )}
              >
                {opt.shortLabel} ({count})
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={isJobRunning || uploading}
            onClick={() => newUploadFileInputRef.current?.click()}
            className="border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-white"
          >
            {uploading ? (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <ImagePlus className="size-3" aria-hidden="true" />
            )}
            <span>上传自绘装备 ($0)</span>
          </Button>
          <Button
            type="button"
            size="xs"
            onClick={onGoToCompose}
            className="bg-violet-500 font-semibold text-white hover:bg-violet-400"
          >
            <span>前往合成试穿</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Equipment Gallery */}
      {filteredParts.length === 0 ? (
        <EmptyState
          icon={<Shirt className="size-5 text-violet-300" aria-hidden="true" />}
          title={parts.length === 0 ? '尚未入库任何装备部件' : '该槽位暂无装备部件'}
          description="在右侧「参数」面板可 AI 原创生成独立服饰、武器、头饰、披风，或直接从已有角色一键批量提取装备件。"
          actionLabel="去右侧生成或提取"
          onAction={onFocusCreateForm}
          secondaryActionLabel="上传自绘装备 PNG"
          onSecondaryAction={() => newUploadFileInputRef.current?.click()}
          className="my-6"
        />
      ) : (
        <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
          {selectedPart && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate text-xs font-semibold text-white">
                  当前选中：{selectedPart.name}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                  {getModularPartSlotMeta(selectedPart.slot).label}
                </span>
                {getPartDeleteBlockReason(selectedPart) && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex items-center gap-1 rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
                        <Link2 className="size-2.5" aria-hidden="true" />
                        被引用保护
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      {getPartDeleteBlockReason(selectedPart)}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {selectedPart.versions && selectedPart.versions.length > 0 && (
                  <VersionQuickPopover
                    entries={selectedPart.versions}
                    activeVersionId={selectedPart.activeVersionId}
                    triggerLabel="装备版本"
                    panelTitle={`${selectedPart.name} · 版本`}
                    showQuickCompare
                    disabled={isJobRunning}
                    onActivate={(entry) => onActivateVersion(selectedPart.id, entry.id)}
                    onToggleStar={(entry, starred) =>
                      onToggleStarVersion(selectedPart.id, entry.id, starred)
                    }
                    onDelete={(entry) => onDeleteVersion(selectedPart.id, entry.id)}
                  />
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={isJobRunning || uploading}
                  onClick={() => replaceFileInputRef.current?.click()}
                  className="border-slate-700 bg-[#0D111A] text-slate-300 hover:border-cyan-400/50 hover:text-white"
                >
                  <ImagePlus className="size-3" aria-hidden="true" />
                  <span>上传替换图</span>
                </Button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
            {filteredParts.map((part) => {
              const isSelected = selectedPart?.id === part.id
              const isEquipped = equippedPartIds[part.slot] === part.id
              const blockReason = getPartDeleteBlockReason(part)
              return (
                <div
                  key={part.id}
                  className={cn(
                    'flex flex-col rounded-lg border bg-[#0D111A] p-2 transition-colors',
                    isSelected
                      ? 'border-cyan-400/75 ring-1 ring-cyan-400/30'
                      : 'border-slate-800 hover:border-slate-700'
                  )}
                >
                  <button
                    type="button"
                    aria-label={`查看装备与图标 ${part.name}`}
                    onClick={() => {
                      onSelectPart(part.id)
                      setConfirmDeleteId(null)
                    }}
                    className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded border border-slate-800/80 pixel-checker-sm"
                  >
                    {part.imageUrl ? (
                      <img
                        src={part.imageUrl}
                        alt={part.name}
                        className={cn('size-full object-contain p-1.5', isPixelStyle && 'pixel-crisp')}
                      />
                    ) : (
                      <Shirt className="size-7 text-slate-600" aria-hidden="true" />
                    )}
                    <span className="absolute top-1 left-1 rounded bg-slate-950/85 px-1.5 py-0.5 text-[9px] font-semibold text-slate-200">
                      {getModularPartSlotMeta(part.slot).shortLabel}
                    </span>
                    {isEquipped && (
                      <span className="absolute right-1 bottom-1 rounded bg-emerald-500/90 px-1 py-0.5 text-[9px] font-bold text-slate-950">
                        试穿中
                      </span>
                    )}
                  </button>

                  <div className="mt-1.5 flex items-center justify-between gap-1">
                    {editingId === part.id ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <input
                          type="text"
                          autoFocus
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitRename(part.id)
                            if (e.key === 'Escape') setEditingId(null)
                          }}
                          className="w-full rounded border border-cyan-400/70 bg-slate-950 px-1 py-0.5 text-[10px] text-white outline-none"
                        />
                        <button
                          type="button"
                          aria-label="保存装备名称"
                          onClick={() => void commitRename(part.id)}
                          className="cursor-pointer rounded bg-cyan-500 p-0.5 text-slate-950"
                        >
                          <Check className="size-2.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <span className="truncate text-[11px] font-semibold text-slate-100">
                        {part.name}
                      </span>
                    )}

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`重命名装备 ${part.name}`}
                        title="重命名装备"
                        onClick={() => {
                          setEditingId(part.id)
                          setEditingName(part.name)
                        }}
                        className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <Pencil className="size-2.5" aria-hidden="true" />
                      </button>

                      {blockReason ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              tabIndex={0}
                              className="cursor-not-allowed rounded p-0.5 text-slate-700"
                            >
                              <Trash2 className="size-3" aria-hidden="true" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top">{blockReason}</TooltipContent>
                        </Tooltip>
                      ) : confirmDeleteId === part.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            void onDeletePart(part.id)
                          }}
                          onBlur={() => setConfirmDeleteId(null)}
                          className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-rose-400"
                        >
                          删?
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`删除装备 ${part.name}`}
                          title="删除装备"
                          onClick={() => setConfirmDeleteId(part.id)}
                          className="cursor-pointer rounded p-0.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onToggleEquipPart(part)}
                    className={cn(
                      'mt-1.5 w-full cursor-pointer rounded border py-1 text-[10px] font-medium transition-colors',
                      isEquipped
                        ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-violet-400/50 hover:text-violet-200'
                    )}
                  >
                    {isEquipped ? '已加入合成清单 ✓' : '+ 加入合成清单'}
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      )}

      {/* L-013 Retina-Compliant Multi-Size RPG Inventory Icon Inspector ($0) */}
      {selectedPart && (
        <EquipmentIconInspector
          part={selectedPart}
          isPixelStyle={isPixelStyle}
          iconFillRatio={iconFillRatio}
          rarity={iconRarity}
          onRarityChange={onIconRarityChange}
          silhouetteMode={silhouetteMode}
          onSilhouetteModeChange={onSilhouetteModeChange}
        />
      )}
    </div>
  )
}
