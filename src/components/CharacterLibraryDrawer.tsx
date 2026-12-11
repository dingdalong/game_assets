import { useMemo, useState } from 'react'
import {
  BookmarkPlus,
  Check,
  Copy,
  FolderKanban,
  FolderSync,
  History,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import {
  ACTION_LABELS_ZH,
  DIRECTION_MODE_LABELS_ZH,
  type ProjectActiveVersions,
  type ProjectHistoryEntry,
  type ProjectHistoryKind,
  type SavedProjectSummary,
} from '@shared/types'

interface CharacterLibraryDrawerProps {
  open: boolean
  initialTab?: 'library' | 'history'
  onClose: () => void
  projects: SavedProjectSummary[]
  activeProjectId: string | null
  activeProjectName: string
  activeMasterPreviewUrl?: string | null
  lastSavedAt?: string | null
  activeHistory: ProjectHistoryEntry[]
  activeVersions?: ProjectActiveVersions
  syncTargetDir: string
  busy: boolean
  onSelectProject: (id: string) => Promise<void>
  onCreateBlankProject: () => Promise<void>
  onSaveCurrentAsProject: () => Promise<void>
  onRenameProject: (id: string, nextName: string) => Promise<void>
  onDuplicateProject: (id: string) => Promise<void>
  onDeleteProject: (id: string) => Promise<void>
  onCreateManualSnapshot?: () => Promise<void>
  onRestoreHistory: (snapshotId: string) => Promise<void>
  onToggleHistoryStar?: (snapshotId: string) => Promise<void>
  onDeleteHistory: (snapshotId: string) => Promise<void>
  onSyncExportCurrent: () => Promise<void>
  onOpenSettings: () => void
}

function formatDateTime(iso: string): string {
  try {
    const d = new Date(iso)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mi = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    return `${mm}-${dd} ${hh}:${mi}:${ss}`
  } catch {
    return iso
  }
}

const HISTORY_KIND_LABELS: Record<'all' | ProjectHistoryKind, string> = {
  all: '全部留档',
  master: '正面定妆',
  turnaround_batch: '转向批次',
  anchor: '单向锚点',
  action_batch: '动作批次',
  action_dir: '单向动作',
}

export function CharacterLibraryDrawer({
  open,
  initialTab = 'library',
  onClose,
  projects,
  activeProjectId,
  activeProjectName,
  activeMasterPreviewUrl,
  lastSavedAt,
  activeHistory,
  activeVersions,
  syncTargetDir,
  busy,
  onSelectProject,
  onCreateBlankProject,
  onSaveCurrentAsProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onCreateManualSnapshot,
  onRestoreHistory,
  onToggleHistoryStar,
  onDeleteHistory,
  onSyncExportCurrent,
  onOpenSettings,
}: CharacterLibraryDrawerProps) {
  const [tab, setTab] = useState<'library' | 'history'>(initialTab)
  const [query, setQuery] = useState('')
  const [historyFilter, setHistoryFilter] = useState<'all' | ProjectHistoryKind>('all')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [workingId, setWorkingId] = useState<string | null>(null)

  // Sync tab when drawer reopens with explicit initialTab
  const [prevOpen, setPrevOpen] = useState(open)
  if (open !== prevOpen) {
    setPrevOpen(open)
    if (open) setTab(initialTab)
  }

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return projects
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.tags.some((t) => t.toLowerCase().includes(q))
    )
  }, [projects, query])

  const filteredHistory = useMemo(() => {
    if (historyFilter === 'all') return activeHistory
    return activeHistory.filter((h) => h.kind === historyFilter)
  }, [activeHistory, historyFilter])

  if (!open) return null

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setWorkingId(key)
    try {
      await fn()
    } finally {
      setWorkingId(null)
    }
  }

  const commitRename = async (id: string) => {
    const trimmed = renameText.trim()
    setRenamingId(null)
    if (!trimmed) return
    await runAction(`rename_${id}`, () => onRenameProject(id, trimmed))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="角色资产库与版本留档"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="flex h-full w-full max-w-md flex-col border-r border-slate-700/80 bg-[#111622] shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3.5">
          <div className="flex items-center gap-2">
            <FolderKanban className="h-5 w-5 text-cyan-400" />
            <div>
              <h2 className="text-sm font-bold text-white">角色资产库 · projects/</h2>
              <p className="text-[10px] text-slate-400">
                一角色一文件夹 · 每步自动保存 · 覆盖前自动留档
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭角色库"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Tabs */}
        <div className="grid grid-cols-2 gap-1 border-b border-slate-800 bg-[#0D111A] p-2">
          <button
            type="button"
            onClick={() => setTab('library')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
              tab === 'library'
                ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <FolderKanban className="h-3.5 w-3.5" />
            <span>我的角色 ({projects.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-semibold transition ${
              tab === 'history'
                ? 'bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span>版本留档 ({activeHistory.length})</span>
          </button>
        </div>

        {tab === 'library' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {/* Search & Create Toolbar */}
            <div className="space-y-2.5 border-b border-slate-800/80 p-3.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索角色名称或 ID..."
                  className="w-full rounded-xl border border-slate-800 bg-[#0B0E14] py-2 pr-3 pl-8 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy || Boolean(workingId)}
                  onClick={() =>
                    void runAction('new_blank', async () => {
                      await onCreateBlankProject()
                      onClose()
                    })
                  }
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-400 to-sky-500 py-2 text-xs font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
                >
                  {workingId === 'new_blank' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  新建空白角色
                </button>

                <button
                  type="button"
                  disabled={busy || Boolean(workingId)}
                  onClick={() =>
                    void runAction('clone_current', async () => {
                      await onSaveCurrentAsProject()
                    })
                  }
                  title="把当前画布上的角色（含已加载演示资产）完整保存为一个独立的本地角色文件夹"
                  className="flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                >
                  {workingId === 'clone_current' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {activeProjectId ? '另存为新角色' : '克隆当前范例'}
                </button>
              </div>
            </div>

            {/* Character Cards List */}
            <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
              {filteredProjects.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B0E14]/60 p-6 text-center text-xs text-slate-400">
                  <FolderKanban className="mx-auto mb-2 h-7 w-7 text-slate-600" />
                  <p className="font-medium text-slate-300">
                    {projects.length === 0 ? '本地角色库还是空的' : '未找到匹配角色'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {projects.length === 0
                      ? '点击上方「克隆当前范例」体验自动保存与同步导出，或在 Gemini 实时模式下生成新角色自动入库。'
                      : '换个关键词试试，或清空搜索框。'}
                  </p>
                </div>
              ) : (
                filteredProjects.map((proj) => {
                  const isActive = proj.id === activeProjectId
                  const isRenaming = renamingId === proj.id
                  const actionEntries = Object.entries(proj.actionCounts)

                  return (
                    <div
                      key={proj.id}
                      className={`rounded-xl border p-3 transition ${
                        isActive
                          ? 'border-cyan-400/65 bg-cyan-500/10 ring-1 ring-cyan-400/25'
                          : 'border-slate-800 bg-[#0B0E14] hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          disabled={busy || Boolean(workingId)}
                          onClick={() =>
                            void runAction(`open_${proj.id}`, async () => {
                              await onSelectProject(proj.id)
                              onClose()
                            })
                          }
                          className="flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-slate-700/80 pixel-checker-sm"
                        >
                          {proj.previewUrl ? (
                            <img
                              src={proj.previewUrl}
                              alt={proj.name}
                              className="h-full w-full object-contain pixel-crisp"
                            />
                          ) : (
                            <Sparkles className="h-5 w-5 text-slate-600" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          {isRenaming ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                autoFocus
                                value={renameText}
                                onChange={(e) => setRenameText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void commitRename(proj.id)
                                  if (e.key === 'Escape') setRenamingId(null)
                                }}
                                className="min-w-0 flex-1 rounded border border-cyan-400 bg-[#111622] px-2 py-0.5 text-xs text-white focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void commitRename(proj.id)}
                                className="cursor-pointer rounded bg-cyan-500/20 p-1 text-cyan-200 hover:bg-cyan-500/30"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-1">
                              <button
                                type="button"
                                disabled={busy || Boolean(workingId)}
                                onClick={() =>
                                  void runAction(`open_${proj.id}`, async () => {
                                    await onSelectProject(proj.id)
                                    onClose()
                                  })
                                }
                                className="truncate text-left text-xs font-bold text-white hover:text-cyan-200 cursor-pointer"
                              >
                                {proj.name}
                              </button>
                              {isActive && (
                                <span className="shrink-0 rounded bg-cyan-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-200">
                                  编辑中
                                </span>
                              )}
                            </div>
                          )}

                          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-400">
                            <span>{proj.spriteSize}px</span>
                            <span>·</span>
                            <span>{DIRECTION_MODE_LABELS_ZH[proj.directionMode]}</span>
                            <span>·</span>
                            <span>{formatDateTime(proj.updatedAt)}</span>
                          </div>

                          <div className="mt-1.5 flex flex-wrap gap-1">
                            {actionEntries.length > 0 ? (
                              actionEntries.map(([act, cnt]) => (
                                <span
                                  key={act}
                                  className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[9px] text-slate-300"
                                >
                                  {(ACTION_LABELS_ZH[act] || act).split(' ')[0]} {cnt}向
                                </span>
                              ))
                            ) : (
                              <span className="text-[10px] text-slate-500">尚未生成动作序列</span>
                            )}
                            {proj.historyCount > 0 && (
                              <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[9px] text-indigo-300">
                                留档 {proj.historyCount}
                              </span>
                            )}
                          </div>

                          {proj.lastSyncedAt && (
                            <div className="mt-1 truncate text-[10px] text-emerald-300/90">
                              已同步 {formatDateTime(proj.lastSyncedAt)}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Card Footer Actions */}
                      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1 border-t border-slate-800/80 pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingId(proj.id)
                            setRenameText(proj.name)
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-slate-700 hover:text-white"
                        >
                          <Pencil className="h-2.5 w-2.5" />
                          改名
                        </button>
                        <button
                          type="button"
                          disabled={busy || Boolean(workingId)}
                          onClick={() =>
                            void runAction(`dup_${proj.id}`, () => onDuplicateProject(proj.id))
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-[10px] text-slate-300 hover:border-slate-700 hover:text-white disabled:opacity-40"
                        >
                          <Copy className="h-2.5 w-2.5" />
                          复制
                        </button>
                        {isActive && (
                          <button
                            type="button"
                            onClick={() => setTab('history')}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-indigo-500/35 bg-indigo-500/10 px-2 py-1 text-[10px] text-indigo-200 hover:bg-indigo-500/20"
                          >
                            <History className="h-2.5 w-2.5" />
                            留档
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy || Boolean(workingId)}
                          onClick={() =>
                            void runAction(`del_${proj.id}`, () => onDeleteProject(proj.id))
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-[10px] text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-40"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                          删除
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>

            {/* Drawer Footer: Quick One-Click Sync Export */}
            <div className="space-y-2 border-t border-slate-800 bg-[#0D111A] p-3.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-300">游戏工程一键同步目录</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenSettings()
                  }}
                  className="cursor-pointer text-[10px] font-medium text-cyan-300 hover:text-cyan-200"
                >
                  {syncTargetDir ? '修改目录' : '去设置目录'}
                </button>
              </div>
              <div className="truncate rounded-lg border border-slate-800 bg-[#0B0E14] px-2.5 py-1.5 font-mono text-[10px] text-slate-400">
                {syncTargetDir || '尚未配置目标工程目录（点击右上角设置）'}
              </div>
              <button
                type="button"
                disabled={busy || Boolean(workingId) || !syncTargetDir}
                onClick={() => void runAction('sync_cur', onSyncExportCurrent)}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-500/20 py-2 text-xs font-bold text-emerald-200 ring-1 ring-emerald-400/40 transition hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {workingId === 'sync_cur' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FolderSync className="h-3.5 w-3.5" />
                )}
                <span>将「{activeProjectName}」一键同步到工程目录</span>
              </button>
            </div>
          </div>
        ) : (
          /* Tab 2: Version History & 1-Click Rollback */
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="space-y-2.5 border-b border-slate-800/80 p-3.5">
              {activeProjectId && (
                <div className="flex items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-2.5">
                  {activeMasterPreviewUrl ? (
                    <img
                      src={activeMasterPreviewUrl}
                      alt="当前生效正面定妆"
                      className="h-12 w-12 shrink-0 rounded-lg border border-emerald-500/30 object-contain pixel-checker-sm"
                    />
                  ) : (
                    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-[#0B0E14] text-slate-500">
                      <History className="h-4 w-4" aria-hidden="true" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                      <span className="truncate text-xs font-semibold text-emerald-100">
                        当前生效正面定妆
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400 tabular-nums">
                      {lastSavedAt ? `最近保存 ${formatDateTime(lastSavedAt)}` : '已加载本地资产'}
                    </div>
                  </div>
                  {onCreateManualSnapshot && (
                    <button
                      type="button"
                      disabled={busy || Boolean(workingId) || !activeMasterPreviewUrl}
                      onClick={() =>
                        void runAction('manual_snap', async () => {
                          await onCreateManualSnapshot()
                        })
                      }
                      title="把当前正面定妆主动存一份快照到下方留档列表"
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-100 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {workingId === 'manual_snap' ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>手动留档</span>
                    </button>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/25 px-3 py-2 text-[11px] leading-relaxed text-indigo-200">
                下方为固定版本库（定妆 10 版 / 转向批次 6 批 / 单向锚点 6 版 / 动作批次 8 批 / 单向动作 6 版）：切换版本只挪动「当前生效 ✓」指针，不会新增副本；滤镜与后期参数仅更新缓存。点星标锁存的版本永不自动淘汰。
              </div>

              <div className="flex flex-wrap gap-1.5">
                {(['all', 'master', 'turnaround_batch', 'anchor', 'action_batch', 'action_dir'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setHistoryFilter(k)}
                    className={`cursor-pointer rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                      historyFilter === k
                        ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-100'
                        : 'border-slate-800 bg-[#0B0E14] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {HISTORY_KIND_LABELS[k]}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
              {!activeProjectId ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B0E14]/60 p-6 text-center text-xs text-slate-400">
                  当前处于只读演示范例；先在「我的角色」中点击「克隆当前范例」保存为本地资产，即可开启自动留档与回滚。
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B0E14]/60 p-6 text-center text-xs text-slate-400">
                  当前分类暂无历史留档。当你重新生成定妆图、单向重刷锚点或重刷动作时，旧版本会自动出现在这里。
                </div>
              ) : (
                filteredHistory.map((snap) => {
                  const isActiveSnap =
                    (snap.kind === 'master' && activeVersions?.master === snap.id) ||
                    (snap.kind === 'turnaround_batch' && activeVersions?.turnaroundBatch === snap.id) ||
                    (snap.kind === 'anchor' &&
                      snap.direction &&
                      activeVersions?.anchors?.[snap.direction] === snap.id) ||
                    (snap.kind === 'action_batch' &&
                      snap.actionType &&
                      activeVersions?.actionBatches?.[snap.actionType] === snap.id) ||
                    (snap.kind === 'action_dir' &&
                      snap.actionType &&
                      snap.direction &&
                      activeVersions?.actionDirs?.[snap.actionType]?.[snap.direction] === snap.id)

                  return (
                  <div
                    key={snap.id}
                    className={`rounded-xl border p-3 ${
                      isActiveSnap
                        ? 'border-emerald-400/50 bg-emerald-950/20'
                        : 'border-slate-800 bg-[#0B0E14]'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <img
                        src={snap.previewUrl}
                        alt={snap.label}
                        className="h-14 w-16 shrink-0 rounded-lg border border-slate-700/80 object-contain pixel-crisp pixel-checker-sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                          {typeof snap.versionNumber === 'number' && (
                            <span
                              className={`shrink-0 rounded px-1 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                                isActiveSnap
                                  ? 'bg-emerald-500/25 text-emerald-200'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              v{snap.versionNumber}
                            </span>
                          )}
                          <span className="truncate">{snap.label}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-400">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                            {HISTORY_KIND_LABELS[snap.kind]}
                          </span>
                          {snap.actionType && (
                            <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-cyan-300">
                              {(ACTION_LABELS_ZH[snap.actionType] || snap.actionType).split(' ')[0]}
                            </span>
                          )}
                          {snap.direction && (
                            <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300">
                              {snap.direction}
                            </span>
                          )}
                          {snap.directions && snap.directions.length > 1 && (
                            <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-300 tabular-nums">
                              {snap.directions.length}向
                            </span>
                          )}
                          {snap.hasVideo && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                              含MP4
                            </span>
                          )}
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-slate-500">
                          {formatDateTime(snap.createdAt)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center justify-end gap-1.5 border-t border-slate-800/80 pt-2">
                      {onToggleHistoryStar && (
                        <button
                          type="button"
                          disabled={busy || Boolean(workingId)}
                          onClick={() =>
                            void runAction(`star_${snap.id}`, () => onToggleHistoryStar(snap.id))
                          }
                          title={snap.starred ? '取消星标锁定' : '星标锁定（永不自动淘汰）'}
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition disabled:opacity-45 ${
                            snap.starred
                              ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                              : 'border-slate-800 bg-[#111622] text-slate-400 hover:border-amber-400/40 hover:text-amber-200'
                          }`}
                        >
                          <Star
                            className={`h-3 w-3 ${snap.starred ? 'fill-amber-400 text-amber-400' : ''}`}
                          />
                        </button>
                      )}
                      {isActiveSnap ? (
                        <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/18 px-2.5 py-1 text-[11px] font-semibold text-emerald-200">
                          <Check className="h-3 w-3" />
                          当前生效
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy || Boolean(workingId)}
                            onClick={() =>
                              void runAction(`restore_${snap.id}`, async () => {
                                await onRestoreHistory(snap.id)
                              })
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-45"
                          >
                            {workingId === `restore_${snap.id}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            切换此版
                          </button>
                          <button
                            type="button"
                            disabled={busy || Boolean(workingId)}
                            onClick={() =>
                              void runAction(`del_h_${snap.id}`, () => onDeleteHistory(snap.id))
                            }
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-[#111622] px-2 py-1 text-[11px] text-slate-400 hover:border-rose-500/40 hover:text-rose-200 disabled:opacity-45"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  )
                })
              )}
            </div>
          </div>
        )}
      </aside>
    </div>
  )
}
