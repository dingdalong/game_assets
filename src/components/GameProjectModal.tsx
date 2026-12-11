import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Check,
  FolderKanban,
  GitBranch,
  Layers,
  Lock,
  Palette,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  normalizeStyleCapabilities,
  PERSPECTIVE_LABELS_ZH,
  type GameProjectSummary,
  type StyleCapabilities,
  type StylePackSummary,
} from '@shared/types'

export interface GameProjectModalProps {
  open: boolean
  initialTab?: 'create' | 'manage'
  games: GameProjectSummary[]
  activeGameId: string | null
  stylePacks: StylePackSummary[]
  preselectedStylePackId?: string | null
  busy?: boolean
  onClose: () => void
  onCreateGame: (params: {
    name: string
    description?: string
    stylePackId: string
  }) => Promise<void>
  onSelectGame: (id: string) => Promise<void>
  onRenameGame: (id: string, name: string) => Promise<void>
  onDeleteGame: (id: string) => Promise<void>
  onOpenStyleLab: (stylePackId?: string | null) => void
}

function summarizeCapabilitiesPills(
  artRoute: 'hd_2d' | 'pixel',
  rawCaps?: Partial<StyleCapabilities> | null,
  defaultSpriteSize?: number
): string[] {
  const caps = normalizeStyleCapabilities(
    artRoute,
    rawCaps,
    defaultSpriteSize as 48 | 64 | 96 | 128 | 256 | 512 | undefined
  )
  const pills: string[] = [`尺寸 ${caps.allowedSpriteSizes.join('/')}`]
  if (artRoute === 'pixel') {
    if (caps.allowGlobalPaletteLock) pills.push(`锁色板 ≤${caps.maxPaletteColorsCap}`)
    if (caps.allowAutoOutline) pills.push('1px描边')
    pills.push('整数放大')
  } else {
    pills.push('AI超分 2K/4K')
  }
  if (caps.allowUiSvgLayering) pills.push('UI矢量SVG')
  if (caps.allowSceneRelight) pills.push('2.5D打光')
  if (caps.allowGlobalLut) pills.push('全局LUT')
  return pills
}

export function GameProjectModal({
  open,
  initialTab = 'create',
  games,
  activeGameId,
  stylePacks,
  preselectedStylePackId = null,
  busy = false,
  onClose,
  onCreateGame,
  onSelectGame,
  onRenameGame,
  onDeleteGame,
  onOpenStyleLab,
}: GameProjectModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const [tab, setTab] = useState<'create' | 'manage'>(initialTab)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedStyleId, setSelectedStyleId] = useState<string>('')
  const [submitting, setSubmitting] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const orderedStylePacks = useMemo(() => {
    const byId = new Map(stylePacks.map((s) => [s.id, s]))
    const roots = stylePacks.filter((s) => !s.parentStylePackId || !byId.has(s.parentStylePackId))
    const childrenByParent = new Map<string, StylePackSummary[]>()
    for (const s of stylePacks) {
      if (s.parentStylePackId && byId.has(s.parentStylePackId)) {
        const arr = childrenByParent.get(s.parentStylePackId) || []
        arr.push(s)
        childrenByParent.set(s.parentStylePackId, arr)
      }
    }
    const ordered: Array<{ pack: StylePackSummary; depth: number }> = []
    const visited = new Set<string>()
    const visit = (pack: StylePackSummary, depth: number) => {
      if (visited.has(pack.id)) return
      visited.add(pack.id)
      ordered.push({ pack, depth })
      for (const child of childrenByParent.get(pack.id) || []) {
        visit(child, depth + 1)
      }
    }
    for (const r of roots) visit(r, 0)
    for (const s of stylePacks) visit(s, 0)
    return ordered
  }, [stylePacks])

  useEffect(() => {
    if (!open) return
    setTab(games.length === 0 ? 'create' : initialTab)
    setLocalError(null)
    setRenamingId(null)
    setConfirmDeleteId(null)
    setName('')
    setDescription('')
    const preferred =
      (preselectedStylePackId && stylePacks.some((s) => s.id === preselectedStylePackId)
        ? preselectedStylePackId
        : null) ||
      stylePacks.find((s) => s.status === 'locked')?.id ||
      stylePacks[0]?.id ||
      ''
    setSelectedStyleId(preferred)
  }, [open, initialTab, games.length, preselectedStylePackId, stylePacks])

  // Open/close native modal <dialog> via showModal()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) {
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  // Sync native close (Esc, backdrop light-dismiss, or form[method="dialog"]) and reset returnValue
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const handleClose = () => {
      dialog.returnValue = ''
      onCloseRef.current()
    }
    dialog.addEventListener('close', handleClose)

    // Progressive fallback for Safari (where HTMLDialogElement.prototype.closedBy is unsupported)
    let cleanupFallback: (() => void) | undefined
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      }
      let pressedOutside = false
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = outside(e)
      }
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && outside(e)) {
          dialog.close()
        }
        pressedOutside = false
      }
      dialog.addEventListener('pointerdown', onPointerDown)
      dialog.addEventListener('pointerup', onPointerUp)
      cleanupFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown)
        dialog.removeEventListener('pointerup', onPointerUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', handleClose)
      cleanupFallback?.()
    }
  }, [])

  const handleSubmitCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setLocalError('请先填写游戏项目名称，例如「星辉传说」或「暗黑地牢 Demo」。')
      return
    }
    if (!selectedStyleId) {
      setLocalError('创建项目前必须选定一个风格包；也可以先去「风格实验室」新建或派生风格。')
      return
    }
    setLocalError(null)
    setSubmitting(true)
    try {
      await onCreateGame({
        name: trimmedName,
        description: description.trim() || undefined,
        stylePackId: selectedStyleId,
      })
      dialogRef.current?.close()
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmRename = async (id: string) => {
    const trimmed = renameDraft.trim()
    if (!trimmed) return
    setSubmitting(true)
    try {
      await onRenameGame(id, trimmed)
      setRenamingId(null)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmDelete = async (id: string) => {
    setSubmitting(true)
    try {
      await onDeleteGame(id)
      setConfirmDeleteId(null)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="pf-modal-dialog"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="flex max-h-[86dvh] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#0E131E] text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800/90 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 bg-cyan-500/12">
              <FolderKanban className="h-4.5 w-4.5 text-cyan-300" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 id={titleId} className="truncate text-sm font-semibold text-white">
                {tab === 'create' ? '新建游戏项目（绑定并锁死风格）' : '切换与管理游戏项目'}
              </h1>
              <p className="mt-0.5 text-[11px] text-slate-400">
                每个项目拥有独立资产目录，所有角色 / 场景 / 道具 / UI 自动统一同一套画风与后期能力。
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭游戏项目弹窗"
            className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tab Strip (when at least 1 game exists) */}
        {games.length > 0 && (
          <div className="flex items-center gap-1 border-b border-slate-800/80 bg-[#0A0E17] px-5 py-2">
            <button
              type="button"
              aria-pressed={tab === 'manage'}
              onClick={() => {
                setTab('manage')
                setLocalError(null)
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === 'manage'
                  ? 'bg-cyan-500/18 text-cyan-100 ring-1 ring-cyan-400/40'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              <span>已有项目（{games.length}）</span>
            </button>
            <button
              type="button"
              aria-pressed={tab === 'create'}
              onClick={() => {
                setTab('create')
                setLocalError(null)
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === 'create'
                  ? 'bg-amber-500/18 text-amber-100 ring-1 ring-amber-400/40'
                  : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
              }`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>新建游戏项目</span>
            </button>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="studio-scroll flex-1 overflow-y-auto px-5 py-4">
          {localError && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200"
            >
              {localError}
            </div>
          )}

          {tab === 'create' ? (
            <form id="create-game-form" onSubmit={handleSubmitCreate} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="new-game-name" className="text-xs font-medium text-slate-200">
                    游戏项目名称 <span className="text-rose-400">*</span>
                  </label>
                  <input
                    id="new-game-name"
                    type="text"
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例：星辉物语 / 灰烬地牢"
                    className="w-full rounded-lg border border-slate-700 bg-[#0A0E17] px-3 py-2 text-xs text-white outline-none focus-visible:border-cyan-400"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="new-game-desc" className="text-xs font-medium text-slate-300">
                    项目备注（选填）
                  </label>
                  <input
                    id="new-game-desc"
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="例：俯视 3/4 动作 RPG 主角与地牢资产"
                    className="w-full rounded-lg border border-slate-800 bg-[#0A0E17] px-3 py-2 text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                  />
                </div>
              </div>

              {/* Style Pack Required Picker */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-amber-200">
                    选择要锁定的风格包 <span className="text-rose-400">*</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      dialogRef.current?.close()
                      onOpenStyleLab(selectedStyleId || null)
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-amber-300 transition-colors hover:text-amber-200"
                  >
                    <Palette className="h-3 w-3" aria-hidden="true" />
                    <span>去风格实验室新建 / 派生风格 →</span>
                  </button>
                </div>

                <div className="rounded-lg border border-amber-500/30 bg-amber-950/15 px-3 py-2 text-[11px] leading-relaxed text-amber-100/90">
                  <Lock className="mr-1 inline h-3 w-3 text-amber-300" aria-hidden="true" />
                  项目创建后将<strong>永久锁死所选风格包</strong>（不可中途更换成别的风格）；但你仍可随时去「风格实验室」调整同路线画风细节或开放的后期能力，修改会自动同步到本项目。想微调又不影响其他项目时，可在风格实验室一键「派生子风格」。
                </div>

                {orderedStylePacks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-700 bg-[#0A0E17] px-4 py-6 text-center">
                    <p className="text-xs text-slate-300">还没有可用的风格包</p>
                    <button
                      type="button"
                      onClick={() => {
                        dialogRef.current?.close()
                        onOpenStyleLab(null)
                      }}
                      className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                    >
                      <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>先去风格实验室创建风格包</span>
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {orderedStylePacks.map(({ pack, depth }) => {
                      const selected = selectedStyleId === pack.id
                      const pills = summarizeCapabilitiesPills(
                        pack.artRoute,
                        pack.capabilities,
                        pack.defaultSpriteSize
                      )
                      return (
                        <button
                          key={pack.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setSelectedStyleId(pack.id)}
                          className={`group flex cursor-pointer items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
                            selected
                              ? 'border-amber-400/75 bg-amber-500/12 ring-1 ring-amber-400/40'
                              : 'border-slate-800 bg-[#0A0E17] hover:border-slate-700 hover:bg-slate-900/70'
                          }`}
                        >
                          {pack.previewUrl ? (
                            <img
                              src={pack.previewUrl}
                              alt=""
                              width={44}
                              height={44}
                              className={`h-11 w-11 shrink-0 rounded-lg border border-slate-700/80 object-contain pixel-checker-sm ${
                                pack.artRoute === 'pixel' ? 'pixel-crisp' : ''
                              }`}
                            />
                          ) : (
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#111622]">
                              <Sparkles
                                className={`h-4.5 w-4.5 ${
                                  pack.artRoute === 'pixel' ? 'text-cyan-300' : 'text-amber-300'
                                }`}
                                aria-hidden="true"
                              />
                            </div>
                          )}

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="truncate text-xs font-semibold text-white">
                                {depth > 0 ? '↳ ' : ''}
                                {pack.name}
                              </span>
                              {selected && (
                                <Check className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              <span
                                className={`rounded px-1.5 py-0.5 font-medium ${
                                  pack.artRoute === 'pixel'
                                    ? 'bg-cyan-500/15 text-cyan-200'
                                    : 'bg-amber-500/15 text-amber-200'
                                }`}
                              >
                                {pack.artRoute === 'pixel' ? '像素艺术' : '高清 2D'}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                                {PERSPECTIVE_LABELS_ZH[pack.perspective].split(' ')[0]}
                              </span>
                              {pack.parentStylePackName && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/15 px-1.5 py-0.5 text-violet-200">
                                  <GitBranch className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span className="max-w-[90px] truncate">{pack.parentStylePackName}</span>
                                </span>
                              )}
                              {(pack.referencedGameCount || 0) > 0 && (
                                <span className="text-slate-400 tabular-nums">
                                  {pack.referencedGameCount} 项目在用
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {pills.slice(0, 4).map((p) => (
                                <span
                                  key={p}
                                  className="rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 font-mono text-[9px] text-slate-400"
                                >
                                  {p}
                                </span>
                              ))}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </form>
          ) : (
            <div className="space-y-2.5">
              {games.map((g) => {
                const isActive = g.id === activeGameId
                const isRenaming = renamingId === g.id
                const isConfirmingDel = confirmDeleteId === g.id
                return (
                  <div
                    key={g.id}
                    className={`rounded-xl border p-3 transition-colors ${
                      isActive
                        ? 'border-cyan-400/55 bg-cyan-500/8'
                        : 'border-slate-800 bg-[#0A0E17] hover:border-slate-700'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {isRenaming ? (
                          <form
                            className="flex items-center gap-1.5"
                            onSubmit={(e) => {
                              e.preventDefault()
                              void handleConfirmRename(g.id)
                            }}
                          >
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              aria-label="新项目名称"
                              className="w-full max-w-xs rounded border border-cyan-500/50 bg-[#111622] px-2 py-1 text-xs text-white outline-none"
                            />
                            <button
                              type="submit"
                              disabled={submitting || !renameDraft.trim()}
                              className="cursor-pointer rounded bg-cyan-400 px-2 py-1 text-[11px] font-semibold text-slate-950 hover:bg-cyan-300 disabled:opacity-50"
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingId(null)}
                              className="cursor-pointer rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:text-white"
                            >
                              取消
                            </button>
                          </form>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-semibold text-white">
                              {g.name}
                            </span>
                            {isActive && (
                              <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200">
                                当前项目
                              </span>
                            )}
                            <span className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-200">
                              <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                              <span className="max-w-[160px] truncate">{g.stylePackName}</span>
                              {g.styleArtRoute && (
                                <span className="text-amber-300/75">
                                  · {g.styleArtRoute === 'pixel' ? '像素' : '高清2D'}
                                </span>
                              )}
                            </span>
                          </div>
                        )}

                        {g.description && !isRenaming && (
                          <p className="mt-1 truncate text-[11px] text-slate-400">{g.description}</p>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-400 tabular-nums">
                          <span>角色 {g.counts.characters}</span>
                          <span>场景 {g.counts.scenes}</span>
                          <span>体模/装备 {g.counts.modularBodies + g.counts.modularParts}</span>
                          <span>道具 {g.counts.props}</span>
                          <span>UI {g.counts.uiAssets}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!isActive && (
                          <button
                            type="button"
                            disabled={submitting || busy}
                            onClick={() => {
                              setSubmitting(true)
                              void onSelectGame(g.id)
                                .then(() => dialogRef.current?.close())
                                .finally(() => setSubmitting(false))
                            }}
                            className="cursor-pointer rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-300 disabled:opacity-50"
                          >
                            切换进入
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={submitting || busy}
                          onClick={() => {
                            setRenamingId(g.id)
                            setRenameDraft(g.name)
                            setConfirmDeleteId(null)
                          }}
                          aria-label={`重命名项目 ${g.name}`}
                          title="重命名项目"
                          className="cursor-pointer rounded-lg border border-slate-800 bg-[#111622] p-1.5 text-slate-400 hover:border-slate-700 hover:text-white"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={submitting || busy}
                          onClick={() => {
                            setConfirmDeleteId(isConfirmingDel ? null : g.id)
                            setRenamingId(null)
                          }}
                          aria-label={`删除项目 ${g.name}`}
                          title="删除项目"
                          className="cursor-pointer rounded-lg border border-slate-800 bg-[#111622] p-1.5 text-slate-400 hover:border-rose-500/45 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {isConfirmingDel && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-xs">
                        <span className="text-rose-100">
                          确认删除「{g.name}」？该项目下的全部本地角色/场景/道具/UI 文件将被永久删除（风格包本身不会删）。
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => void handleConfirmDelete(g.id)}
                            className="cursor-pointer rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-50"
                          >
                            确认永久删除
                          </button>
                          <button
                            type="button"
                            autoFocus
                            onClick={() => setConfirmDeleteId(null)}
                            className="cursor-pointer rounded-md border border-slate-700 bg-[#0E131E] px-2.5 py-1 text-[11px] text-slate-200 hover:text-white"
                          >
                            保留项目
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-800/90 bg-[#0A0E17] px-5 py-3">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="cursor-pointer rounded-lg border border-slate-700 bg-[#111622] px-3.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-white"
          >
            关闭
          </button>
          {tab === 'create' && (
            <button
              type="submit"
              form="create-game-form"
              disabled={submitting || busy || !name.trim() || !selectedStyleId}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-cyan-400 px-4 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{submitting ? '正在创建项目…' : '创建并进入项目'}</span>
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}
