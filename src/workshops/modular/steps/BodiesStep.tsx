import { useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ImagePlus,
  Link2,
  Loader2,
  Pencil,
  PersonStanding,
  Ruler,
  Trash2,
} from 'lucide-react'
import {
  defaultScaleClassForBodyType,
  getModularBodyTypeMeta,
  type ModularBodyType,
  type StylePack,
} from '@shared/types'
import { EmptyState } from '@/components/EmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
import { cn } from '@/lib/utils'
import { BodyLineupPreview } from '../components/BodyLineupPreview'
import type { ModularBodyItem } from '../types'

export interface BodiesStepProps {
  bodies: readonly ModularBodyItem[]
  selectedBody: ModularBodyItem | null
  activeStylePack: StylePack | null
  isPixelStyle: boolean
  isJobRunning?: boolean
  uploading?: boolean
  onSelectBody: (id: string) => void
  onRenameBody: (id: string, name: string) => void | Promise<void>
  onDeleteBody: (id: string) => void | Promise<void>
  onUploadBodyImage: (file: File, targetBodyId?: string | null) => void | Promise<void>
  onPromoteStyleAnchor?: (params: {
    name: string
    bodyType: ModularBodyType
  }) => void | Promise<void>
  onActivateVersion: (bodyId: string, versionId: string) => void | Promise<void>
  onToggleStarVersion: (bodyId: string, versionId: string, starred: boolean) => void | Promise<void>
  onDeleteVersion: (bodyId: string, versionId: string) => void | Promise<void>
  onGoToCompose: (bodyId: string) => void
  onFocusCreateForm: () => void
}

export function BodiesStep({
  bodies,
  selectedBody,
  activeStylePack,
  isPixelStyle,
  isJobRunning = false,
  uploading = false,
  onSelectBody,
  onRenameBody,
  onDeleteBody,
  onUploadBodyImage,
  onPromoteStyleAnchor,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onGoToCompose,
  onFocusCreateForm,
}: BodiesStepProps) {
  const [viewMode, setViewMode] = useState<'single' | 'lineup'>('single')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const replaceFileInputRef = useRef<HTMLInputElement>(null)
  const newUploadFileInputRef = useRef<HTMLInputElement>(null)

  const neutralAnchorUrl = activeStylePack?.benchmarks.neutral_char?.imageUrl ?? null
  const activeVersions: readonly VersionPanelEntry[] = selectedBody?.versions ?? []

  const commitRename = async (id: string) => {
    const trimmed = editingName.trim()
    setEditingId(null)
    if (!trimmed) return
    await onRenameBody(id, trimmed)
  }

  const getBodyDeleteBlockReason = (body: ModularBodyItem): string | null => {
    const refs = body.referencedBy ?? []
    if (refs.length === 0) return null
    return `已被 ${refs.slice(0, 3).join('、')}${refs.length > 3 ? ` 等 ${refs.length} 项` : ''} 引用，请先解除或删除下游资产`
  }

  const selectedHeightScale = selectedBody
    ? typeof selectedBody.heightScale === 'number' && Number.isFinite(selectedBody.heightScale)
      ? selectedBody.heightScale
      : defaultScaleClassForBodyType(selectedBody.bodyType).heightScale
    : 1.0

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
          if (f && selectedBody) void onUploadBodyImage(f, selectedBody.id)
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
          if (f) void onUploadBodyImage(f, null)
        }}
      />

      {/* Quick $0 Reuse Banner from StylePack Neutral Benchmark */}
      {activeStylePack && neutralAnchorUrl && onPromoteStyleAnchor && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/8 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src={neutralAnchorUrl}
              alt={activeStylePack.name}
              className={cn(
                'size-10 shrink-0 rounded-md border border-emerald-500/30 object-contain pixel-checker-sm',
                isPixelStyle && 'pixel-crisp'
              )}
            />
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-emerald-200">
                快捷复用「{activeStylePack.name}」中立标杆角色
              </div>
              <div className="text-[11px] text-slate-400">
                无需再次生成，直接零成本（$0）入库为本游戏项目的标准可穿戴素体
              </div>
            </div>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={isJobRunning}
            onClick={() =>
              void onPromoteStyleAnchor({
                name: `${activeStylePack.name}·标准素体`,
                bodyType: 'male_standard',
              })
            }
            className="shrink-0 border-emerald-400/50 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
          >
            直接入库 ($0)
          </Button>
        </div>
      )}

      {/* Main Stage Card */}
      {bodies.length === 0 ? (
        <EmptyState
          icon={<PersonStanding className="size-5 text-violet-300" aria-hidden="true" />}
          title="当前项目还没有标准素体（Base Body）"
          description="素体是全游戏角色身高、比例与站姿的统一底座。在右侧「参数」面板点击生成标准素体，或直接上传自绘透明素体 PNG。"
          actionLabel="前往右侧参数生成"
          onAction={onFocusCreateForm}
          secondaryActionLabel={uploading ? '上传中…' : '上传自绘素体 PNG'}
          onSecondaryAction={() => newUploadFileInputRef.current?.click()}
          className="my-8"
        />
      ) : (
        <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-white">
                  {viewMode === 'lineup'
                    ? `素体并排身高比对（${bodies.length} 个）`
                    : selectedBody
                      ? `素体预览 · ${selectedBody.name}`
                      : '标准素体预览'}
                </h2>
                {selectedBody && viewMode === 'single' && (
                  <>
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                      {getModularBodyTypeMeta(selectedBody.bodyType).label}
                    </Badge>
                    <Badge
                      variant="outline"
                      className="h-5 border-amber-500/35 bg-amber-500/10 px-1.5 font-mono text-[10px] text-amber-200 tabular-nums"
                    >
                      <Ruler className="mr-1 size-2.5" aria-hidden="true" />
                      {selectedHeightScale.toFixed(2)}H
                    </Badge>
                    {getBodyDeleteBlockReason(selectedBody) && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge
                            variant="outline"
                            className="h-5 border-cyan-500/35 bg-cyan-500/10 px-1.5 text-[10px] text-cyan-200"
                          >
                            <Link2 className="mr-1 size-2.5" aria-hidden="true" />
                            被引用保护中
                          </Badge>
                        </TooltipTrigger>
                        <TooltipContent side="bottom">
                          {getBodyDeleteBlockReason(selectedBody)}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">
                同一个素体可反复搭配多套服饰与武器合成新角色，保证全游戏角色头身比与站姿对齐
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {bodies.length >= 2 && (
                <div className="inline-flex rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
                  <button
                    type="button"
                    aria-pressed={viewMode === 'single'}
                    onClick={() => setViewMode('single')}
                    className={cn(
                      'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                      viewMode === 'single'
                        ? 'bg-violet-500/20 text-violet-100'
                        : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    单素体检视
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === 'lineup'}
                    onClick={() => setViewMode('lineup')}
                    className={cn(
                      'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                      viewMode === 'lineup'
                        ? 'bg-cyan-500/20 text-cyan-100'
                        : 'text-slate-400 hover:text-slate-200'
                    )}
                  >
                    并排身高比对 ($0)
                  </button>
                </div>
              )}

              {selectedBody && activeVersions.length > 0 && viewMode === 'single' && (
                <VersionQuickPopover
                  entries={activeVersions}
                  activeVersionId={selectedBody.activeVersionId}
                  triggerLabel="素体版本"
                  panelTitle={`${selectedBody.name} · 版本`}
                  showQuickCompare
                  disabled={isJobRunning}
                  onActivate={(entry) => onActivateVersion(selectedBody.id, entry.id)}
                  onToggleStar={(entry, starred) =>
                    onToggleStarVersion(selectedBody.id, entry.id, starred)
                  }
                  onDelete={(entry) => onDeleteVersion(selectedBody.id, entry.id)}
                />
              )}

              {selectedBody && viewMode === 'single' && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={isJobRunning || uploading}
                    onClick={() => replaceFileInputRef.current?.click()}
                    className="border-slate-700 bg-[#0D111A] text-slate-200 hover:border-violet-400/50 hover:text-white"
                  >
                    {uploading ? (
                      <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <ImagePlus className="size-3" aria-hidden="true" />
                    )}
                    <span>上传新版本图</span>
                  </Button>

                  <Button
                    type="button"
                    size="xs"
                    onClick={() => onGoToCompose(selectedBody.id)}
                    className="bg-violet-500 font-semibold text-white hover:bg-violet-400"
                  >
                    <span>用此素体去合成</span>
                    <ArrowRight className="size-3" aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
          </div>

          {viewMode === 'lineup' && bodies.length >= 2 ? (
            <BodyLineupPreview
              bodies={bodies}
              selectedBodyId={selectedBody?.id ?? null}
              isPixelStyle={isPixelStyle}
              onSelectBody={(id) => {
                onSelectBody(id)
                setViewMode('single')
              }}
            />
          ) : selectedBody ? (
            <div className="relative flex min-h-[300px] flex-col items-center justify-center rounded-lg border border-slate-800 p-4 pixel-checker-sm">
              {selectedBody.imageUrl ? (
                <img
                  src={selectedBody.imageUrl}
                  alt={selectedBody.name}
                  className={cn(
                    'h-72 w-72 object-contain drop-shadow-[0_8px_14px_rgba(0,0,0,0.45)]',
                    isPixelStyle && 'pixel-crisp'
                  )}
                />
              ) : (
                <div className="text-xs text-slate-500">素体图片正在生成或尚未上传</div>
              )}

              {selectedBody.sourceSummary && (
                <span className="absolute bottom-2.5 left-3 rounded bg-slate-950/80 px-2 py-0.5 text-[10px] text-slate-300">
                  {selectedBody.sourceSummary}
                </span>
              )}
            </div>
          ) : null}
        </section>
      )}

      {/* Saved Base Body Gallery */}
      {bodies.length > 0 && (
        <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-200">
              已保存素体库（{bodies.length}）
            </h3>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isJobRunning || uploading}
              onClick={() => newUploadFileInputRef.current?.click()}
              className="border-slate-700 bg-[#0D111A] text-slate-300 hover:border-violet-400/50 hover:text-white"
            >
              <ImagePlus className="size-3" aria-hidden="true" />
              <span>上传自绘素体 ($0)</span>
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {bodies.map((b) => {
              const isSelected = selectedBody?.id === b.id
              const blockReason = getBodyDeleteBlockReason(b)
              const hs =
                typeof b.heightScale === 'number' && Number.isFinite(b.heightScale)
                  ? b.heightScale
                  : defaultScaleClassForBodyType(b.bodyType).heightScale
              return (
                <div
                  key={b.id}
                  className={cn(
                    'group flex flex-col rounded-lg border bg-[#0D111A] p-2.5 transition-colors',
                    isSelected
                      ? 'border-violet-400/75 ring-1 ring-violet-400/25'
                      : 'border-slate-800 hover:border-slate-700'
                  )}
                >
                  <button
                    type="button"
                    aria-label={`选择素体 ${b.name}`}
                    onClick={() => {
                      onSelectBody(b.id)
                      setConfirmDeleteId(null)
                    }}
                    className="relative flex aspect-square w-full cursor-pointer items-center justify-center overflow-hidden rounded-md border border-slate-800/80 pixel-checker-sm"
                  >
                    {b.imageUrl ? (
                      <img
                        src={b.imageUrl}
                        alt={b.name}
                        className={cn('size-full object-contain p-1', isPixelStyle && 'pixel-crisp')}
                      />
                    ) : (
                      <PersonStanding className="size-8 text-slate-600" aria-hidden="true" />
                    )}
                    {isSelected && (
                      <span className="absolute top-1.5 left-1.5 rounded bg-violet-500/90 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                        当前选中
                      </span>
                    )}
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-slate-950/85 px-1.5 py-0.5 font-mono text-[9px] text-amber-300 tabular-nums">
                      {hs.toFixed(2)}H
                    </span>
                  </button>

                  <div className="mt-2 flex items-start justify-between gap-1">
                    <div className="min-w-0 flex-1">
                      {editingId === b.id ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            autoFocus
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commitRename(b.id)
                              if (e.key === 'Escape') setEditingId(null)
                            }}
                            className="w-full rounded border border-violet-400/70 bg-slate-950 px-1.5 py-0.5 text-[11px] text-white outline-none"
                          />
                          <button
                            type="button"
                            aria-label="保存素体名称"
                            onClick={() => void commitRename(b.id)}
                            className="cursor-pointer rounded bg-violet-500 p-0.5 text-white hover:bg-violet-400"
                          >
                            <Check className="size-3" aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <div className="truncate text-xs font-semibold text-slate-100">
                          {b.name}
                        </div>
                      )}
                      <div className="mt-0.5 truncate text-[10px] text-slate-400">
                        {getModularBodyTypeMeta(b.bodyType).label}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`重命名素体 ${b.name}`}
                        title="重命名素体"
                        onClick={() => {
                          setEditingId(b.id)
                          setEditingName(b.name)
                        }}
                        className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <Pencil className="size-3" aria-hidden="true" />
                      </button>

                      {blockReason ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              tabIndex={0}
                              className="cursor-not-allowed rounded p-1 text-slate-700"
                            >
                              <Trash2 className="size-3" aria-hidden="true" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top">{blockReason}</TooltipContent>
                        </Tooltip>
                      ) : confirmDeleteId === b.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null)
                            void onDeleteBody(b.id)
                          }}
                          onBlur={() => setConfirmDeleteId(null)}
                          className="cursor-pointer rounded bg-rose-500 px-1.5 py-0.5 text-[9px] font-semibold text-white hover:bg-rose-400"
                        >
                          确认删?
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`删除素体 ${b.name}`}
                          title="删除素体"
                          onClick={() => setConfirmDeleteId(b.id)}
                          className="cursor-pointer rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onGoToCompose(b.id)}
                    className="mt-2 w-full cursor-pointer rounded border border-slate-800 bg-[#111622] py-1 text-[10px] font-medium text-slate-300 transition-colors hover:border-violet-400/50 hover:text-violet-200"
                  >
                    用此素体去合成 →
                  </button>
                </div>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
