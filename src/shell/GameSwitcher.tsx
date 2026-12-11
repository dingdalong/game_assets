import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, FolderKanban, Lock, Plus, Settings2 } from 'lucide-react'
import { useTRPC } from '@/app/trpc'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export interface GameSwitcherProps {
  collapsed: boolean
  activeGameId: string | null
  demoMode: boolean
  onSelectGame: (gameId: string) => void
  onOpenGameDialog: (tab: 'create' | 'manage') => void
}

export function GameSwitcher({
  collapsed,
  activeGameId,
  demoMode,
  onSelectGame,
  onOpenGameDialog,
}: GameSwitcherProps) {
  const trpc = useTRPC()
  const gamesQuery = useQuery(trpc.games.list.queryOptions())
  const games = gamesQuery.data ?? []

  const activeGame = activeGameId ? (games.find((g) => g.id === activeGameId) ?? null) : null

  const triggerButton = collapsed ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={
              activeGame
                ? `当前项目：${activeGame.name}（点击切换或管理项目）`
                : demoMode
                  ? '演示模式（点击切换或新建游戏项目）'
                  : '新建游戏项目'
            }
            className="flex w-full cursor-pointer items-center justify-center rounded-lg border border-cyan-500/35 bg-cyan-500/10 py-2 text-cyan-200 transition-colors hover:bg-cyan-500/18"
          >
            <FolderKanban className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      <TooltipContent side="right">
        {activeGame
          ? `项目：${activeGame.name} · ${activeGame.stylePackName}`
          : demoMode
            ? '演示沙盒 · 点击切换或新建项目'
            : '点击新建游戏项目'}
      </TooltipContent>
    </Tooltip>
  ) : (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
          当前游戏项目
        </span>
        <button
          type="button"
          onClick={() => onOpenGameDialog('create')}
          title="新建一个游戏项目并锁死所选风格包"
          className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/15 hover:text-cyan-100"
        >
          <Plus className="h-2.5 w-2.5" aria-hidden="true" />
          <span>新建</span>
        </button>
      </div>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`group flex w-full cursor-pointer flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${
            activeGame
              ? 'border-slate-700/90 bg-[#111622] hover:border-cyan-400/50'
              : 'border-dashed border-amber-500/45 bg-amber-500/8 hover:border-amber-400/70'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <FolderKanban
                className={`h-3.5 w-3.5 shrink-0 ${activeGame ? 'text-cyan-300' : 'text-amber-300'}`}
                aria-hidden="true"
              />
              <span className="truncate text-xs font-semibold text-white">
                {activeGame
                  ? activeGame.name
                  : demoMode
                    ? '演示沙盒（无 Key）'
                    : '尚未选择项目'}
              </span>
            </div>
            <ChevronDown
              className="h-3.5 w-3.5 shrink-0 text-slate-500 group-hover:text-slate-200"
              aria-hidden="true"
            />
          </div>
          <div className="flex items-center gap-1 text-[10px] text-amber-200/90">
            <Lock className="h-2.5 w-2.5 shrink-0 text-amber-300/85" aria-hidden="true" />
            <span className="truncate">
              {activeGame
                ? `${activeGame.stylePackName} · ${
                    activeGame.styleArtRoute === 'pixel' ? '像素' : '高清2D'
                  }`
                : demoMode
                  ? '内置演示风格'
                  : '点此选风格并建项目'}
            </span>
          </div>
        </button>
      </DropdownMenuTrigger>
    </div>
  )

  return (
    <div
      className={
        collapsed
          ? 'border-b border-slate-800/70 px-1.5 py-2.5'
          : 'border-b border-slate-800/70 px-2.5 py-2.5'
      }
    >
      <DropdownMenu>
        {triggerButton}
        <DropdownMenuContent
          side={collapsed ? 'right' : 'bottom'}
          align="start"
          className="w-64 border-slate-700/90 bg-[#111622]"
        >
          <DropdownMenuLabel className="text-[11px] text-slate-400">
            切换游戏项目（{games.length}）
          </DropdownMenuLabel>
          {games.length === 0 ? (
            <div className="px-2 py-2 text-xs text-slate-500">尚未创建游戏项目</div>
          ) : (
            games.map((g) => {
              const selected = g.id === activeGameId && !demoMode
              return (
                <DropdownMenuItem
                  key={g.id}
                  onSelect={() => onSelectGame(g.id)}
                  className="flex items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-white">{g.name}</div>
                    <div className="truncate text-[10px] text-slate-400">
                      {g.stylePackName} · {g.styleArtRoute === 'pixel' ? '像素' : '高清2D'}
                    </div>
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-cyan-400" />}
                </DropdownMenuItem>
              )
            })
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onOpenGameDialog('create')} className="text-xs text-cyan-300">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>新建游戏项目…</span>
          </DropdownMenuItem>
          {games.length > 0 && (
            <DropdownMenuItem
              onSelect={() => onOpenGameDialog('manage')}
              className="text-xs text-slate-300"
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>管理 / 重命名 / 删除项目…</span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
