import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
} from 'lucide-react'
import { toast } from 'sonner'
import {
  normalizeStyleCapabilities,
  PERSPECTIVE_LABELS_ZH,
  type StyleCapabilities,
  type StylePackSummary,
} from '@shared/types'
import { trpc, useTRPC } from '@/app/trpc'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export interface GameDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialTab?: 'create' | 'manage'
  activeGameId: string | null
  preselectedStylePackId?: string | null
  onSelectGame: (gameId: string) => void
  onGameCreated: (gameId: string) => void
  onGameDeleted: (deletedId: string, nextGameId: string | null) => void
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

export function GameDialog({
  open,
  onOpenChange,
  initialTab = 'create',
  activeGameId,
  preselectedStylePackId = null,
  onSelectGame,
  onGameCreated,
  onGameDeleted,
  onOpenStyleLab,
}: GameDialogProps) {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()

  const gamesQuery = useQuery({
    ...trpcApi.games.list.queryOptions(),
    enabled: open,
  })
  const stylePacksQuery = useQuery({
    ...trpcApi.stylePacks.list.queryOptions(),
    enabled: open,
  })

  const createGameMutation = useMutation(trpcApi.games.create.mutationOptions())
  const updateGameMutation = useMutation(trpcApi.games.update.mutationOptions())
  const deleteGameMutation = useMutation(trpcApi.games.delete.mutationOptions())

  const games = gamesQuery.data ?? []
  const stylePacks = stylePacksQuery.data ?? []

  const [tab, setTab] = useState<'create' | 'manage'>(initialTab)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedStyleId, setSelectedStyleId] = useState('')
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
  }, [open, initialTab, games.length])

  useEffect(() => {
    if (!open || stylePacks.length === 0) return
    setSelectedStyleId((prev) => {
      if (preselectedStylePackId && stylePacks.some((s) => s.id === preselectedStylePackId)) {
        return preselectedStylePackId
      }
      if (prev && stylePacks.some((s) => s.id === prev)) {
        return prev
      }
      return stylePacks.find((s) => s.status === 'locked')?.id || stylePacks[0]?.id || ''
    })
  }, [open, preselectedStylePackId, stylePacks])

  const submitting =
    createGameMutation.isPending || updateGameMutation.isPending || deleteGameMutation.isPending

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
    try {
      const res = await createGameMutation.mutateAsync({
        name: trimmedName,
        description: description.trim() || undefined,
        stylePackId: selectedStyleId,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.stylePacks.list.queryKey() }),
      ])
      toast.success(`已创建游戏项目「${res.game.name}」`, {
        description: '已锁定所选风格包并初始化独立资产目录，可直接开始创作。',
      })
      onOpenChange(false)
      onGameCreated(res.game.id)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConfirmRename = async (id: string) => {
    const trimmed = renameDraft.trim()
    if (!trimmed) return
    setLocalError(null)
    try {
      const res = await updateGameMutation.mutateAsync({ id, name: trimmed })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.games.get.queryKey({ id }) }),
      ])
      setRenamingId(null)
      toast.success(`项目已重命名为「${res.game.name}」`)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleConfirmDelete = async (id: string) => {
    setLocalError(null)
    try {
      const res = await deleteGameMutation.mutateAsync({ id })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.games.list.queryKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.stylePacks.list.queryKey() }),
      ])
      setConfirmDeleteId(null)
      toast.info('已删除游戏项目', {
        description: '对应风格包仍完好保留在风格实验室中。',
      })
      onGameDeleted(res.deletedId, res.nextGameId)
      if (id === activeGameId) {
        onOpenChange(false)
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86dvh] flex-col gap-0 overflow-hidden border-slate-800 bg-[#0E131E] p-0 text-slate-100 sm:max-w-2xl">
        <DialogHeader className="border-b border-slate-800/90 px-5 py-4 pr-12">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 bg-cyan-500/12">
              <FolderKanban className="h-4.5 w-4.5 text-cyan-300" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm text-white">
                {tab === 'create' ? '新建游戏项目（绑定并锁死风格）' : '切换与管理游戏项目'}
              </DialogTitle>
              <DialogDescription className="mt-1 text-[11px] text-slate-400">
                每个项目拥有独立资产目录，所有角色 / 场景 / 道具 / UI 自动统一同一套画风与后期能力。
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(val) => {
            setTab(val as 'create' | 'manage')
            setLocalError(null)
          }}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          {games.length > 0 && (
            <div className="border-b border-slate-800/80 bg-[#0A0E17] px-5 py-2">
              <TabsList className="h-8 bg-[#111622]">
                <TabsTrigger value="manage" className="gap-1.5 text-xs">
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>已有项目（{games.length}）</span>
                </TabsTrigger>
                <TabsTrigger value="create" className="gap-1.5 text-xs">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>新建游戏项目</span>
                </TabsTrigger>
              </TabsList>
            </div>
          )}

          <div className="studio-scroll flex-1 overflow-y-auto px-5 py-4">
            {localError && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200"
              >
                {localError}
              </div>
            )}

            <TabsContent value="create" className="mt-0">
              <form id="pf-create-game-form" onSubmit={handleSubmitCreate} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="pf-new-game-name" className="text-xs font-medium text-slate-200">
                      游戏项目名称 <span className="text-rose-400">*</span>
                    </label>
                    <Input
                      id="pf-new-game-name"
                      type="text"
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="例：星辉物语 / 灰烬地牢"
                      className="border-slate-700 bg-[#0A0E17] text-xs text-white"
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="pf-new-game-desc" className="text-xs font-medium text-slate-300">
                      项目备注（选填）
                    </label>
                    <Input
                      id="pf-new-game-desc"
                      type="text"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="例：俯视 3/4 动作 RPG 主角与地牢资产"
                      className="border-slate-800 bg-[#0A0E17] text-xs text-slate-200"
                    />
                  </div>
                </div>

                {/* Style Pack Picker */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-amber-200">
                      选择要锁定的风格包 <span className="text-rose-400">*</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenChange(false)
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
                    项目创建后将<strong>永久锁死所选风格包</strong>（不可中途更换成别的风格）；但你仍可随时去「风格实验室」调整同路线画风细节或派生子风格。
                  </div>

                  {orderedStylePacks.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-700 bg-[#0A0E17] px-4 py-6 text-center">
                      <p className="text-xs text-slate-300">还没有可用的风格包</p>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => {
                          onOpenChange(false)
                          onOpenStyleLab(null)
                        }}
                        className="mt-2.5 bg-amber-400 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                      >
                        <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                        先去风格实验室创建风格包
                      </Button>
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
                                className={`pixel-checker-sm h-11 w-11 shrink-0 rounded-lg border border-slate-700/80 object-contain ${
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
                                    <span className="max-w-[90px] truncate">
                                      {pack.parentStylePackName}
                                    </span>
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
            </TabsContent>

            <TabsContent value="manage" className="mt-0 space-y-2.5">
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
                            <Input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              aria-label="新项目名称"
                              className="h-7 w-full max-w-xs border-cyan-500/50 bg-[#111622] text-xs text-white"
                            />
                            <Button
                              type="submit"
                              size="xs"
                              disabled={submitting || !renameDraft.trim()}
                              className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
                            >
                              保存
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => setRenamingId(null)}
                            >
                              取消
                            </Button>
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
                          <Button
                            type="button"
                            size="xs"
                            disabled={submitting}
                            onClick={() => {
                              onOpenChange(false)
                              onSelectGame(g.id)
                            }}
                            className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
                          >
                            切换进入
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-xs"
                          disabled={submitting}
                          onClick={() => {
                            setRenamingId(g.id)
                            setRenameDraft(g.name)
                            setConfirmDeleteId(null)
                          }}
                          aria-label={`重命名项目 ${g.name}`}
                          title="重命名项目"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-xs"
                          disabled={submitting}
                          onClick={() => {
                            setConfirmDeleteId(isConfirmingDel ? null : g.id)
                            setRenamingId(null)
                          }}
                          aria-label={`删除项目 ${g.name}`}
                          title="删除项目"
                          className="hover:border-rose-500/45 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>

                    {isConfirmingDel && (
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-950/35 px-3 py-2 text-xs">
                        <span className="text-rose-100">
                          确认删除「{g.name}」？该项目下的全部角色/场景/道具/UI 与任务记录将被永久删除（风格包保留）。
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="destructive"
                            size="xs"
                            disabled={submitting}
                            onClick={() => void handleConfirmDelete(g.id)}
                          >
                            确认永久删除
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            autoFocus
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            保留项目
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </TabsContent>
          </div>
        </Tabs>

        <DialogFooter className="border-t border-slate-800/90 bg-[#0A0E17] px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          {tab === 'create' && (
            <Button
              type="submit"
              form="pf-create-game-form"
              size="sm"
              disabled={submitting || !name.trim() || !selectedStyleId}
              className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{submitting ? '正在创建项目…' : '创建并进入项目'}</span>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
