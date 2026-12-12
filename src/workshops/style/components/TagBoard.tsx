import { useMemo, useState } from 'react'
import {
  Check,
  Edit3,
  Lock,
  LockOpen,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Tag,
  Unlock,
  X,
} from 'lucide-react'
import {
  STYLE_ASSET_CATEGORIES,
  STYLE_CATEGORY_BY_ID,
  STYLE_DIMENSIONS,
  STYLE_TAG_PRESETS,
  type StyleDimensionMeta,
} from '@shared/styleTagPresets'
import type {
  StyleAssetCategory,
  StyleDimensionId,
  StylePack,
  StyleTag,
  StyleTagStrength,
} from '@shared/types'
import { cn } from '@/lib/utils'
import {
  createCustomStyleTag,
  hasTagOverrides,
  nextTagStrength,
  TAG_STRENGTH_LABELS_ZH,
  TAG_STRENGTH_ORDER,
} from '../styleHelpers'

export interface TagBoardProps {
  pack: StylePack
  lockedForJob?: boolean
  compact?: boolean
  onAddTag: (tag: StyleTag) => void
  onUpdateTag: (tagId: string, patch: Partial<Omit<StyleTag, 'id'>>) => void
  onRemoveTag: (tagId: string) => void
  onToggleTagLock: (tagId: string) => void
  onSetAllTagsLocked: (locked: boolean) => void
  onAddBlacklistTag: (tag: string) => void
  onRemoveBlacklistTag: (tag: string) => void
  onRevertTagsOverride?: () => void | Promise<void>
  onRevertBlacklistOverride?: () => void | Promise<void>
}

interface EditingTagDraft {
  id: string
  label: string
  promptEn: string
  strength: StyleTagStrength
  categories: StyleAssetCategory[]
}

const STRENGTH_BADGE_CLS: Record<StyleTagStrength, string> = {
  dominant: 'border-amber-400/50 bg-amber-500/20 text-amber-200',
  notable: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
  subtle: 'border-slate-600/70 bg-slate-800/80 text-slate-300',
}

export function TagBoard({
  pack,
  lockedForJob = false,
  compact = false,
  onAddTag,
  onUpdateTag,
  onRemoveTag,
  onToggleTagLock,
  onSetAllTagsLocked,
  onAddBlacklistTag,
  onRemoveBlacklistTag,
  onRevertTagsOverride,
  onRevertBlacklistOverride,
}: TagBoardProps) {
  const [addingDim, setAddingDim] = useState<StyleDimensionId | null>(null)
  const [addLabel, setAddLabel] = useState('')
  const [addPromptEn, setAddPromptEn] = useState('')
  const [addStrength, setAddStrength] = useState<StyleTagStrength>('notable')
  const [addCategories, setAddCategories] = useState<StyleAssetCategory[]>([])
  const [editingTag, setEditingTag] = useState<EditingTagDraft | null>(null)
  const [newBlacklist, setNewBlacklist] = useState('')

  const isDerived = Boolean(pack.parentStylePackId)
  const tagsOverridden = isDerived && hasTagOverrides(pack.overrides)
  const blacklistOverridden = isDerived && pack.overrides?.excludedContentTags !== undefined

  const tagsByDim = useMemo(() => {
    const map = new Map<StyleDimensionId, StyleTag[]>()
    for (const d of STYLE_DIMENSIONS) {
      map.set(d.id, [])
    }
    for (const t of pack.tags) {
      const list = map.get(t.dimension)
      if (list) list.push(t)
    }
    return map
  }, [pack.tags])

  const lockedCount = useMemo(() => pack.tags.filter((t) => t.locked).length, [pack.tags])
  const allLocked = pack.tags.length > 0 && lockedCount === pack.tags.length

  const craftDims = useMemo(() => STYLE_DIMENSIONS.filter((d) => d.group === 'craft'), [])
  const worldDims = useMemo(() => STYLE_DIMENSIONS.filter((d) => d.group === 'world'), [])
  const avoidDims = useMemo(() => STYLE_DIMENSIONS.filter((d) => d.group === 'avoid'), [])

  const openAddDrawer = (dim: StyleDimensionId) => {
    if (lockedForJob) return
    if (addingDim === dim) {
      setAddingDim(null)
      return
    }
    setEditingTag(null)
    setAddingDim(dim)
    setAddLabel('')
    setAddPromptEn('')
    setAddStrength(dim === 'medium' || dim === 'avoid' ? 'dominant' : 'notable')
    setAddCategories([])
  }

  const handleSubmitCustomTag = (dim: StyleDimensionId) => {
    if (lockedForJob) return
    const created = createCustomStyleTag({
      dimension: dim,
      label: addLabel,
      promptEn: addPromptEn,
      strength: addStrength,
      categories: addCategories.length > 0 ? addCategories : undefined,
      source: 'user',
    })
    if (!created) return
    onAddTag(created)
    setAddLabel('')
    setAddPromptEn('')
  }

  const handleStartEdit = (tag: StyleTag) => {
    if (lockedForJob || tag.locked) return
    setAddingDim(null)
    setEditingTag({
      id: tag.id,
      label: tag.label,
      promptEn: tag.promptEn,
      strength: tag.strength,
      categories: tag.categories ? [...tag.categories] : [],
    })
  }

  const handleSaveEdit = () => {
    if (!editingTag || lockedForJob) return
    onUpdateTag(editingTag.id, {
      label: editingTag.label,
      promptEn: editingTag.promptEn,
      strength: editingTag.strength,
      categories: editingTag.categories.length > 0 ? editingTag.categories : undefined,
    })
    setEditingTag(null)
  }

  const toggleCategoryInList = (
    list: StyleAssetCategory[],
    cat: StyleAssetCategory
  ): StyleAssetCategory[] =>
    list.includes(cat) ? list.filter((c) => c !== cat) : [...list, cat]

  const handleSubmitBlacklist = () => {
    if (lockedForJob) return
    const trimmed = newBlacklist.trim()
    if (!trimmed) return
    onAddBlacklistTag(trimmed)
    setNewBlacklist('')
  }

  const renderDimensionRow = (dim: StyleDimensionMeta) => {
    const dimTags = tagsByDim.get(dim.id) ?? []
    const isAdding = addingDim === dim.id
    const isAvoid = dim.id === 'avoid'

    const queryLower = addLabel.trim().toLowerCase()
    const presetsForDim = isAdding
      ? STYLE_TAG_PRESETS.filter((p) => p.dimension === dim.id)
          .filter(
            (p) =>
              !queryLower ||
              p.label.toLowerCase().includes(queryLower) ||
              p.promptEn.toLowerCase().includes(queryLower)
          )
          .sort((a, b) => {
            const aMatch = a.routeHint === pack.techSpecs.artRoute ? 0 : a.routeHint ? 2 : 1
            const bMatch = b.routeHint === pack.techSpecs.artRoute ? 0 : b.routeHint ? 2 : 1
            return aMatch - bMatch
          })
      : []

    return (
      <div
        key={dim.id}
        className={cn(
          'rounded-lg border bg-[#0D111A] p-3 transition-colors',
          isAvoid ? 'border-rose-500/25' : 'border-slate-800/90'
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  'text-xs font-semibold',
                  isAvoid ? 'text-rose-200' : 'text-slate-100'
                )}
              >
                {dim.label}
              </span>
              <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                ({dimTags.length})
              </span>
            </div>
            {!compact && <p className="mt-0.5 text-[11px] text-slate-400">{dim.desc}</p>}
          </div>

          <button
            type="button"
            disabled={lockedForJob}
            aria-expanded={isAdding}
            aria-label={`在「${dim.label}」维度添加标签`}
            onClick={() => openAddDrawer(dim.id)}
            className={cn(
              'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-45',
              isAdding
                ? 'border-amber-400/60 bg-amber-500/18 text-amber-100'
                : 'border-slate-700/90 bg-[#111622] text-slate-300 hover:border-amber-400/50 hover:text-amber-200'
            )}
          >
            <Plus className="size-3" aria-hidden="true" />
            <span>{isAdding ? '收起' : '添加'}</span>
          </button>
        </div>

        {/* Tag Pills */}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {dimTags.length === 0 ? (
            <span className="text-[11px] text-slate-500">
              {isAvoid ? '暂无画法禁忌（可点右侧添加）' : '暂无标签，可反推生成或点右侧挑选预设'}
            </span>
          ) : (
            dimTags.map((tag) => {
              const isEditingThis = editingTag?.id === tag.id
              return (
                <div
                  key={tag.id}
                  className={cn(
                    'inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors',
                    tag.locked
                      ? 'border-emerald-500/45 bg-emerald-950/25 text-emerald-100'
                      : isAvoid
                        ? 'border-rose-500/35 bg-rose-950/20 text-rose-100'
                        : 'border-slate-700/90 bg-[#131926] text-slate-100'
                  )}
                >
                  <button
                    type="button"
                    disabled={lockedForJob}
                    aria-pressed={tag.locked}
                    aria-label={`${tag.locked ? '解锁' : '锁定'}标签「${tag.label}」`}
                    title={
                      tag.locked
                        ? '已锁定：增量反推、精修与 AI 建议不会改写此标签（点击解锁）'
                        : '点击锁定此标签，保护已调好的画风特征'
                    }
                    onClick={() => onToggleTagLock(tag.id)}
                    className={cn(
                      'inline-flex cursor-pointer items-center rounded p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-45',
                      tag.locked
                        ? 'text-emerald-300 hover:text-emerald-200'
                        : 'text-slate-500 hover:text-amber-300'
                    )}
                  >
                    {tag.locked ? (
                      <Lock className="size-3" aria-hidden="true" />
                    ) : (
                      <Unlock className="size-3" aria-hidden="true" />
                    )}
                  </button>

                  <span
                    className="font-medium break-all"
                    title={`英文渲染提示：${tag.promptEn}`}
                  >
                    {tag.label}
                  </span>

                  {/* Strength Cycle Button */}
                  <button
                    type="button"
                    disabled={lockedForJob || tag.locked}
                    aria-label={`切换标签「${tag.label}」权重，当前为${TAG_STRENGTH_LABELS_ZH[tag.strength]}`}
                    title={
                      tag.locked
                        ? '标签已锁定，解锁后可改权重'
                        : '点击切换权重：主导 → 明显 → 点缀'
                    }
                    onClick={() =>
                      onUpdateTag(tag.id, { strength: nextTagStrength(tag.strength) })
                    }
                    className={cn(
                      'rounded border px-1 py-0 text-[10px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-amber-400',
                      STRENGTH_BADGE_CLS[tag.strength],
                      lockedForJob || tag.locked
                        ? 'cursor-not-allowed opacity-70'
                        : 'cursor-pointer hover:brightness-110'
                    )}
                  >
                    {TAG_STRENGTH_LABELS_ZH[tag.strength]}
                  </button>

                  {/* Category Scope Chips */}
                  {tag.categories && tag.categories.length > 0 && (
                    <span
                      className="rounded border border-violet-500/35 bg-violet-500/15 px-1 py-0 text-[10px] text-violet-200"
                      title={`仅作用于：${tag.categories.map((c) => STYLE_CATEGORY_BY_ID[c].label).join('、')}`}
                    >
                      仅限 {tag.categories.map((c) => STYLE_CATEGORY_BY_ID[c].shortLabel).join('/')}
                    </span>
                  )}

                  {(tag.source === 'extracted' || tag.source === 'iteration') && (
                    <span
                      className="rounded bg-slate-800/90 px-1 py-0 text-[9px] text-slate-400"
                      title={
                        tag.source === 'extracted'
                          ? '由 AI 反推参考图生成'
                          : '由打磨阶段 AI 建议采纳生成'
                      }
                    >
                      {tag.source === 'extracted' ? '反推' : '打磨'}
                    </span>
                  )}

                  {/* Edit Button */}
                  {!tag.locked && (
                    <button
                      type="button"
                      disabled={lockedForJob}
                      aria-label={`编辑标签「${tag.label}」`}
                      aria-expanded={isEditingThis}
                      onClick={() =>
                        isEditingThis ? setEditingTag(null) : handleStartEdit(tag)
                      }
                      className="cursor-pointer rounded p-0.5 text-slate-400 transition-colors hover:text-cyan-200 focus-visible:outline-2 focus-visible:outline-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Edit3 className="size-3" aria-hidden="true" />
                    </button>
                  )}

                  {/* Delete Button */}
                  <button
                    type="button"
                    disabled={lockedForJob || tag.locked}
                    aria-label={
                      tag.locked
                        ? `标签「${tag.label}」已锁定，解锁后可删除`
                        : `删除标签「${tag.label}」`
                    }
                    title={tag.locked ? '已锁定，请先点击左侧锁图标解锁' : '删除标签'}
                    onClick={() => onRemoveTag(tag.id)}
                    className={cn(
                      'rounded p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-rose-400',
                      lockedForJob || tag.locked
                        ? 'cursor-not-allowed text-slate-600'
                        : 'cursor-pointer text-slate-400 hover:text-rose-300'
                    )}
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              )
            })
          )}
        </div>

        {/* Inline Tag Editor */}
        {editingTag && dimTags.some((t) => t.id === editingTag.id) && (
          <div className="mt-2.5 space-y-2 rounded-lg border border-cyan-500/35 bg-[#111622] p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-cyan-200">编辑标签明细</span>
              <button
                type="button"
                aria-label="取消编辑标签"
                onClick={() => setEditingTag(null)}
                className="cursor-pointer text-slate-400 hover:text-slate-200"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`edit-tag-label-${editingTag.id}`} className="text-[11px] text-slate-300">
                  中文标签名
                </label>
                <input
                  id={`edit-tag-label-${editingTag.id}`}
                  type="text"
                  value={editingTag.label}
                  onChange={(e) =>
                    setEditingTag((prev) => (prev ? { ...prev, label: e.target.value } : null))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      handleSaveEdit()
                    }
                  }}
                  className="w-full rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-cyan-400"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor={`edit-tag-en-${editingTag.id}`} className="text-[11px] text-slate-300">
                  英文生图描述（发给 AI 画图用）
                </label>
                <input
                  id={`edit-tag-en-${editingTag.id}`}
                  type="text"
                  value={editingTag.promptEn}
                  onChange={(e) =>
                    setEditingTag((prev) => (prev ? { ...prev, promptEn: e.target.value } : null))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      handleSaveEdit()
                    }
                  }}
                  className="w-full rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus-visible:border-cyan-400"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400">权重：</span>
                {TAG_STRENGTH_ORDER.map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={editingTag.strength === st}
                    onClick={() =>
                      setEditingTag((prev) => (prev ? { ...prev, strength: st } : null))
                    }
                    className={cn(
                      'cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium transition-colors',
                      editingTag.strength === st
                        ? STRENGTH_BADGE_CLS[st]
                        : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {TAG_STRENGTH_LABELS_ZH[st]}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400">作用范围：</span>
                <button
                  type="button"
                  aria-pressed={editingTag.categories.length === 0}
                  onClick={() =>
                    setEditingTag((prev) => (prev ? { ...prev, categories: [] } : null))
                  }
                  className={cn(
                    'cursor-pointer rounded border px-1.5 py-0.5 text-[10px]',
                    editingTag.categories.length === 0
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                      : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  )}
                >
                  全部品类
                </button>
                {STYLE_ASSET_CATEGORIES.map((cat) => {
                  const active = editingTag.categories.includes(cat.id)
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setEditingTag((prev) =>
                          prev
                            ? {
                                ...prev,
                                categories: toggleCategoryInList(prev.categories, cat.id),
                              }
                            : null
                        )
                      }
                      className={cn(
                        'cursor-pointer rounded border px-1.5 py-0.5 text-[10px]',
                        active
                          ? 'border-violet-400/60 bg-violet-500/20 text-violet-100'
                          : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {cat.shortLabel}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex justify-end gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => setEditingTag(null)}
                className="cursor-pointer rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!editingTag.label.trim()}
                onClick={handleSaveEdit}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-cyan-400 px-2.5 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-45"
              >
                <Check className="size-3" aria-hidden="true" />
                <span>保存修改</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Add Tag Drawer (Presets + Custom Input) */}
        {isAdding && (
          <div className="mt-2.5 space-y-2.5 rounded-lg border border-amber-500/35 bg-[#111622] p-3 text-xs">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`add-tag-label-${dim.id}`} className="text-[11px] text-slate-300">
                  输入自定义标签（同时筛选下方预设）
                </label>
                <input
                  id={`add-tag-label-${dim.id}`}
                  type="text"
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && addLabel.trim()) {
                      e.preventDefault()
                      handleSubmitCustomTag(dim.id)
                    }
                  }}
                  placeholder={`例：输入「${dim.label}」特征后回车添加`}
                  className="w-full rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-white outline-none focus-visible:border-amber-400"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor={`add-tag-en-${dim.id}`} className="text-[11px] text-slate-300">
                  英文渲染描述（选填，留空自动沿用中文）
                </label>
                <div className="flex gap-1.5">
                  <input
                    id={`add-tag-en-${dim.id}`}
                    type="text"
                    value={addPromptEn}
                    onChange={(e) => setAddPromptEn(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing && addLabel.trim()) {
                        e.preventDefault()
                        handleSubmitCustomTag(dim.id)
                      }
                    }}
                    placeholder="Optional English prompt phrase"
                    className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus-visible:border-amber-400"
                  />
                  <button
                    type="button"
                    disabled={!addLabel.trim()}
                    onClick={() => handleSubmitCustomTag(dim.id)}
                    className="shrink-0 cursor-pointer rounded-md bg-amber-400 px-3 py-1.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    加入
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400">权重：</span>
                {TAG_STRENGTH_ORDER.map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={addStrength === st}
                    onClick={() => setAddStrength(st)}
                    className={cn(
                      'cursor-pointer rounded border px-1.5 py-0.5 text-[10px] font-medium',
                      addStrength === st
                        ? STRENGTH_BADGE_CLS[st]
                        : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {TAG_STRENGTH_LABELS_ZH[st]}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-400">适用：</span>
                <button
                  type="button"
                  aria-pressed={addCategories.length === 0}
                  onClick={() => setAddCategories([])}
                  className={cn(
                    'cursor-pointer rounded border px-1.5 py-0.5 text-[10px]',
                    addCategories.length === 0
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-100'
                      : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                  )}
                >
                  全品类
                </button>
                {STYLE_ASSET_CATEGORIES.map((cat) => {
                  const active = addCategories.includes(cat.id)
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setAddCategories((prev) => toggleCategoryInList(prev, cat.id))}
                      className={cn(
                        'cursor-pointer rounded border px-1.5 py-0.5 text-[10px]',
                        active
                          ? 'border-violet-400/60 bg-violet-500/20 text-violet-100'
                          : 'border-slate-700 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {cat.shortLabel}
                    </button>
                  )
                })}
              </div>
            </div>

            {presetsForDim.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-800 pt-2">
                <div className="flex items-center gap-1 text-[10px] font-medium text-slate-400">
                  <Sparkles className="size-3 text-amber-300" aria-hidden="true" />
                  <span>快捷游戏美术词库（点一下即添加）</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {presetsForDim.map((preset) => {
                    const alreadyAdded = dimTags.some(
                      (t) => t.label.trim().toLowerCase() === preset.label.trim().toLowerCase()
                    )
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={alreadyAdded || lockedForJob}
                        title={preset.promptEn}
                        onClick={() => {
                          if (lockedForJob) return
                          const created = createCustomStyleTag({
                            dimension: preset.dimension,
                            label: preset.label,
                            promptEn: preset.promptEn,
                            strength: preset.defaultStrength,
                            categories: addCategories.length > 0 ? addCategories : undefined,
                            source: 'preset',
                          })
                          if (created) onAddTag(created)
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                          alreadyAdded || lockedForJob
                            ? 'cursor-not-allowed border-slate-800 bg-slate-900/60 text-slate-500 line-through'
                            : 'cursor-pointer border-slate-700/80 bg-[#0D111A] text-slate-200 hover:border-amber-400/60 hover:bg-amber-500/10 hover:text-amber-100'
                        )}
                      >
                        <Plus className="size-2.5 shrink-0" aria-hidden="true" />
                        <span>{preset.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <Tag className="size-4 text-amber-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-white">风格标签板</h3>
          </div>
          <span className="rounded bg-slate-800/90 px-2 py-0.5 font-mono text-[11px] text-slate-300 tabular-nums">
            共 {pack.tags.length} 条 · 已锁 {lockedCount} 条
          </span>
          {tagsOverridden && onRevertTagsOverride && (
            <button
              type="button"
              disabled={lockedForJob}
              onClick={() => void onRevertTagsOverride()}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/22 disabled:opacity-45"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>已覆写标签 · 恢复继承</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {pack.tags.length > 0 && (
            <button
              type="button"
              disabled={lockedForJob}
              onClick={() => onSetAllTagsLocked(!allLocked)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-emerald-400/50 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {allLocked ? (
                <>
                  <LockOpen className="size-3" aria-hidden="true" />
                  <span>全部解锁</span>
                </>
              ) : (
                <>
                  <Lock className="size-3 text-emerald-300" aria-hidden="true" />
                  <span>锁定当前全部标签</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {lockedForJob && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-cyan-500/35 bg-cyan-950/25 px-3 py-2 text-xs text-cyan-100"
        >
          AI 正在后台更新或验证风格标签，标签板暂时只读以避免改动被覆盖；任务完成后立即恢复编辑。
        </div>
      )}

      {/* Group 1: Craft (6 dimensions) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] font-semibold tracking-wide text-amber-200/90">
          <span>怎么画 · 全游戏统一工艺（6 维度）</span>
          <span className="font-normal text-slate-400">点锁图标 🔒 可在增量反推和打磨时保护已调好特征</span>
        </div>
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
          {craftDims.map(renderDimensionRow)}
        </div>
      </div>

      {/* Group 2: World & Mood (2 dimensions) */}
      <div className="space-y-2">
        <div className="text-[11px] font-semibold tracking-wide text-cyan-200/90">
          世界感 · 软约束（2 维度）
        </div>
        <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
          {worldDims.map(renderDimensionRow)}
        </div>
      </div>

      {/* Group 3: Rendering Avoid (Craft bans only) */}
      <div className="space-y-2">
        <div className="text-[11px] font-semibold tracking-wide text-rose-200/90">
          画法禁忌 · 仅写渲染工艺毛病（如「不要 3D 塑料感」「不要杂色噪点」）
        </div>
        <div className="grid grid-cols-1 gap-2.5">{avoidDims.map(renderDimensionRow)}</div>
      </div>

      {/* Separate Box: Source-Content Anti-Copy Blacklist */}
      <div className="space-y-2.5 rounded-xl border border-amber-500/30 bg-amber-950/12 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldAlert className="size-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span className="text-xs font-semibold text-amber-100">
              内容防抄黑名单（{pack.excludedContentTags.length}）
            </span>
          </div>
          {blacklistOverridden && onRevertBlacklistOverride && (
            <button
              type="button"
              disabled={lockedForJob}
              onClick={() => void onRevertBlacklistOverride()}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-[10px] font-medium text-amber-200 hover:bg-amber-500/22 disabled:opacity-45"
            >
              <RotateCcw className="size-2.5" aria-hidden="true" />
              <span>恢复继承</span>
            </button>
          )}
        </div>
        <p className="text-[11px] leading-relaxed text-slate-300">
          与上面的「画法禁忌」严格分开：这里只放<strong>参考图里的具体内容</strong>（如白发、红围巾、标志武器、特定建筑），防止后续画新角色或场景时抄进原图元素。
        </p>

        <div className="flex flex-wrap gap-1.5">
          {pack.excludedContentTags.length === 0 ? (
            <span className="text-[11px] text-slate-500">
              暂无内容黑名单（AI 反推参考图时会自动提取原图特有服饰/发型/武器填入这里）
            </span>
          ) : (
            pack.excludedContentTags.map((item) => (
              <span
                key={item}
                className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 text-xs text-amber-100"
              >
                <span>{item}</span>
                <button
                  type="button"
                  disabled={lockedForJob}
                  aria-label={`从防抄黑名单移除「${item}」`}
                  onClick={() => onRemoveBlacklistTag(item)}
                  className="cursor-pointer rounded p-0.5 text-amber-300/80 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </span>
            ))
          )}
        </div>

        <div className="flex gap-2">
          <label htmlFor={`blacklist-input-${pack.id}`} className="sr-only">
            新增防抄内容黑名单项
          </label>
          <input
            id={`blacklist-input-${pack.id}`}
            type="text"
            disabled={lockedForJob}
            value={newBlacklist}
            onChange={(e) => setNewBlacklist(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && newBlacklist.trim()) {
                e.preventDefault()
                handleSubmitBlacklist()
              }
            }}
            placeholder="输入要屏蔽的原图具体元素（如：红色披风、金色双马尾），回车添加"
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={lockedForJob || !newBlacklist.trim()}
            onClick={handleSubmitBlacklist}
            className="shrink-0 cursor-pointer rounded-md border border-amber-500/45 bg-amber-500/18 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/28 disabled:cursor-not-allowed disabled:opacity-45"
          >
            加入黑名单
          </button>
        </div>
      </div>
    </div>
  )
}
