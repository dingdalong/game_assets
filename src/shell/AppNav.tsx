import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  Clapperboard,
  Frame,
  Gem,
  Map as MapIcon,
  PackageCheck,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Shirt,
  Sparkles,
  User,
} from 'lucide-react'
import { useLocation, useNavigate, useParams } from 'react-router'
import type { JobCostSummary, JobScope } from '@shared/jobs'
import type { WorkshopKind } from '@shared/pipelines'
import { usePrefsStore } from '@/app/prefsStore'
import { useTRPC } from '@/app/trpc'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatUsd } from '@/lib/format'
import { GameSwitcher } from './GameSwitcher'

export interface AppNavProps {
  activeGameId: string | null
  effectiveGameId: string | null
  activeModule: WorkshopKind | null
  demoMode: boolean
  activeJobScope: JobScope | null
  onOpenSettings: () => void
  onOpenGameDialog: (tab: 'create' | 'manage', preselectStyleId?: string | null) => void
}

interface WorkshopNavItem {
  id: Exclude<WorkshopKind, 'style'>
  label: string
  subtitle: string
  icon: typeof User
  activeClass: string
  indicatorClass: string
  iconClass: string
}

const PROJECT_NAV_ITEMS: readonly WorkshopNavItem[] = [
  {
    id: 'character',
    label: '人物工坊',
    subtitle: '设定 · 立绘 · 定妆',
    icon: User,
    activeClass: 'bg-cyan-500/14 text-cyan-100',
    indicatorClass: 'before:border-cyan-400',
    iconClass: 'text-cyan-300',
  },
  {
    id: 'motion',
    label: '动作工坊',
    subtitle: '8向 · 动画 · 试玩',
    icon: Clapperboard,
    activeClass: 'bg-indigo-500/15 text-indigo-100',
    indicatorClass: 'before:border-indigo-400',
    iconClass: 'text-indigo-300',
  },
  {
    id: 'modular',
    label: '体模与装扮',
    subtitle: '素体 · 装备图标',
    icon: Shirt,
    activeClass: 'bg-violet-500/15 text-violet-100',
    indicatorClass: 'before:border-violet-400',
    iconClass: 'text-violet-300',
  },
  {
    id: 'scene',
    label: '场景工坊',
    subtitle: '拆图层 · 无缝地砖',
    icon: MapIcon,
    activeClass: 'bg-emerald-500/14 text-emerald-100',
    indicatorClass: 'before:border-emerald-400',
    iconClass: 'text-emerald-300',
  },
  {
    id: 'prop',
    label: '道具与图标',
    subtitle: '掉落物 · 背包 · 技能',
    icon: Gem,
    activeClass: 'bg-rose-500/15 text-rose-100',
    indicatorClass: 'before:border-rose-400',
    iconClass: 'text-rose-300',
  },
  {
    id: 'ui',
    label: 'UI 工坊',
    subtitle: '九宫格 · 按钮 · HUD',
    icon: Frame,
    activeClass: 'bg-sky-500/15 text-sky-100',
    indicatorClass: 'before:border-sky-400',
    iconClass: 'text-sky-300',
  },
  {
    id: 'bundle',
    label: '整包总控台',
    subtitle: '巡检 · 调色 · 整包',
    icon: PackageCheck,
    activeClass: 'bg-teal-500/16 text-teal-100',
    indicatorClass: 'before:border-teal-300',
    iconClass: 'text-teal-300',
  },
] as const

export function AppNav({
  activeGameId,
  effectiveGameId,
  activeModule,
  demoMode,
  activeJobScope,
  onOpenSettings,
  onOpenGameDialog,
}: AppNavProps) {
  const trpc = useTRPC()
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()

  const collapsed = usePrefsStore((s) => s.navCollapsed)
  const toggleNavCollapsed = usePrefsStore((s) => s.toggleNavCollapsed)
  const toggleTrayExpanded = usePrefsStore((s) => s.toggleTrayExpanded)

  const statusQuery = useQuery(trpc.system.status.queryOptions())
  const gamesQuery = useQuery(trpc.games.list.queryOptions())
  const stylePacksQuery = useQuery(trpc.styles.list.queryOptions())
  const costQuery = useQuery({
    ...trpc.jobs.costSummary.queryOptions({
      scope: activeJobScope ?? { kind: 'styles' },
    }),
    enabled: activeJobScope !== null,
    staleTime: Infinity,
  })

  const status = statusQuery.data ?? null
  const games = gamesQuery.data ?? []
  const stylePacks = stylePacksQuery.data ?? []
  const costSummary = (activeJobScope ? (costQuery.data ?? null) : null) as JobCostSummary | null

  const activeGameSummary = effectiveGameId
    ? (games.find((g) => g.id === effectiveGameId) ?? null)
    : null

  const getWorkshopCount = (id: WorkshopNavItem['id']): number => {
    if (!activeGameSummary || demoMode) return 0
    const c = activeGameSummary.counts
    switch (id) {
      case 'character':
      case 'motion':
        return c.characters
      case 'modular':
        return c.modularBodies + c.modularParts
      case 'scene':
        return c.scenes
      case 'prop':
        return c.props
      case 'ui':
        return c.uiAssets
      case 'bundle':
        return (
          c.characters +
          c.modularBodies +
          c.modularParts +
          c.scenes +
          c.props +
          c.uiAssets
        )
    }
  }

  const handleSelectGame = (gameId: string) => {
    const currentWorkshop =
      activeModule && activeModule !== 'style'
        ? activeModule
        : params.workshop &&
            ['character', 'motion', 'modular', 'scene', 'prop', 'ui', 'bundle'].includes(
              params.workshop
            )
          ? params.workshop
          : 'character'
    navigate(`/g/${encodeURIComponent(gameId)}/${currentWorkshop}`)
  }

  const handleNavigateWorkshop = (workshop: WorkshopNavItem['id']) => {
    if (demoMode) {
      if (workshop === 'character') {
        navigate('/demo/character/master')
      } else if (workshop === 'motion') {
        navigate('/demo/motion/anchors')
      } else {
        navigate(`/demo/${workshop}`)
      }
      return
    }
    const targetGameId = effectiveGameId ?? games[0]?.id ?? null
    if (targetGameId) {
      navigate(`/g/${encodeURIComponent(targetGameId)}/${workshop}`)
      return
    }
    if (!status?.configured) {
      if (workshop === 'character') {
        navigate('/demo/character/master')
      } else if (workshop === 'motion') {
        navigate('/demo/motion/anchors')
      } else {
        navigate(`/demo/${workshop}`)
      }
      return
    }
    navigate('/games/new')
  }

  const handleToggleMode = (wantDemo: boolean) => {
    if (wantDemo) {
      navigate('/demo/character/master')
      return
    }
    if (!status?.configured) {
      onOpenSettings()
      return
    }
    const targetGameId = effectiveGameId ?? games[0]?.id ?? null
    if (targetGameId) {
      navigate(`/g/${encodeURIComponent(targetGameId)}/character`)
    } else {
      navigate('/games/new')
    }
  }

  const isStyleLabActive = activeModule === 'style' || location.pathname.startsWith('/styles')
  const runningCount = costSummary?.runningJobs ?? 0
  const totalCostUsd = costSummary?.totalCostUsd ?? 0

  return (
    <aside
      aria-label="工坊主导航栏"
      className={`z-40 flex h-dvh shrink-0 flex-col justify-between border-r border-slate-800/90 bg-[#0A0E17] transition-[width] duration-150 ${
        collapsed ? 'w-[64px]' : 'w-[216px]'
      }`}
    >
      {/* Top: Brand + Game Switcher + 6 Project Workshops */}
      <div className="studio-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div
          className={`flex h-14 shrink-0 items-center border-b border-slate-800/80 ${
            collapsed ? 'justify-center px-2' : 'justify-between px-3.5'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/35 bg-cyan-500/12"
              aria-hidden="true"
            >
              <Sparkles className="h-4 w-4 text-cyan-300" />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <div
                  className="font-pixel truncate text-[11px] tracking-wider text-white"
                  translate="no"
                >
                  PIXELFORGE
                </div>
                <div className="truncate text-[10px] text-slate-500">2D 游戏美术工坊</div>
              </div>
            )}
          </div>
          {!collapsed && (
            <button
              type="button"
              onClick={toggleNavCollapsed}
              aria-label="收起左侧导航栏"
              title="收起侧边栏以获得更宽画布"
              className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100"
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {collapsed && (
          <div className="flex justify-center border-b border-slate-800/60 py-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleNavCollapsed}
                  aria-label="展开左侧导航栏"
                  className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100"
                >
                  <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">展开左侧导航栏</TooltipContent>
            </Tooltip>
          </div>
        )}

        <GameSwitcher
          collapsed={collapsed}
          activeGameId={activeGameId ?? effectiveGameId}
          demoMode={demoMode}
          onSelectGame={handleSelectGame}
          onOpenGameDialog={(tab) => onOpenGameDialog(tab)}
        />

        {/* Middle: 6 Project Workshops */}
        <nav aria-label="项目工坊模块导航" className={collapsed ? 'px-1.5 pt-2.5 pb-2' : 'px-2.5 pt-3 pb-2'}>
          {!collapsed && (
            <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
              项目工坊
            </div>
          )}
          <div className="flex flex-col gap-0.5">
            {PROJECT_NAV_ITEMS.map((item) => {
              const Icon = item.icon
              const selected = activeModule === item.id
              const count = getWorkshopCount(item.id)
              const btn = (
                <button
                  key={item.id}
                  type="button"
                  aria-current={selected ? 'page' : undefined}
                  aria-label={collapsed ? `${item.label}${count > 0 ? `（${count}）` : ''}` : undefined}
                  onClick={() => handleNavigateWorkshop(item.id)}
                  className={`relative flex w-full cursor-pointer items-center rounded-lg text-left transition-colors duration-150 before:pointer-events-none before:absolute before:inset-y-1.5 before:left-0 before:border-l-2 ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-2.5 py-2'
                  } ${
                    selected
                      ? `${item.activeClass} ${item.indicatorClass}`
                      : 'text-slate-400 before:border-transparent hover:bg-slate-800/50 hover:text-slate-100'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${selected ? item.iconClass : 'text-slate-400'}`}
                    aria-hidden="true"
                  />
                  {!collapsed && (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs leading-tight font-semibold">
                          {item.label}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-slate-500">
                          {item.subtitle}
                        </div>
                      </div>
                      {count > 0 && (
                        <span className="shrink-0 rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                          {count}
                        </span>
                      )}
                    </>
                  )}
                </button>
              )

              if (!collapsed) return btn
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger asChild>{btn}</TooltipTrigger>
                  <TooltipContent side="right">
                    {item.label} · {item.subtitle}
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        </nav>
      </div>

      {/* Bottom: Independent Global Style Lab + Demo / Cost / Settings */}
      <div className={`space-y-2 border-t border-slate-800/90 bg-[#080B12] ${collapsed ? 'p-2' : 'p-2.5'}`}>
        {!collapsed && (
          <div className="px-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            全局风格与工具
          </div>
        )}

        {/* Style Lab */}
        {(() => {
          const styleBtn = (
            <button
              type="button"
              aria-current={isStyleLabActive ? 'page' : undefined}
              aria-label={collapsed ? `风格实验室（${stylePacks.length} 套）` : undefined}
              onClick={() => navigate(demoMode ? '/demo/style' : '/styles')}
              className={`relative flex w-full cursor-pointer items-center rounded-xl border text-left transition-colors ${
                collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-2.5 py-2'
              } ${
                isStyleLabActive
                  ? 'border-amber-400/55 bg-amber-500/16 text-amber-100 ring-1 ring-amber-400/25'
                  : 'border-slate-800/90 bg-[#111622] text-slate-200 hover:border-amber-500/40 hover:text-amber-100'
              }`}
            >
              <Palette
                className={`h-4 w-4 shrink-0 ${isStyleLabActive ? 'text-amber-300' : 'text-amber-400/85'}`}
                aria-hidden="true"
              />
              {!collapsed && (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs leading-tight font-semibold">风格实验室</div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-400">
                      独立管理 · 继承 · 能力
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-amber-200 tabular-nums">
                    {stylePacks.length}
                  </span>
                </>
              )}
            </button>
          )
          if (!collapsed) return styleBtn
          return (
            <Tooltip>
              <TooltipTrigger asChild>{styleBtn}</TooltipTrigger>
              <TooltipContent side="right">风格实验室（{stylePacks.length} 套风格包）</TooltipContent>
            </Tooltip>
          )
        })()}

        {/* Demo Mode / AI Realtime Switcher */}
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => handleToggleMode(!demoMode)}
                aria-label={demoMode ? '当前演示模式，点击切回 AI 实时' : '当前 AI 实时，点击进入免 Key 演示'}
                className={`flex w-full cursor-pointer items-center justify-center rounded-lg border py-2 text-[10px] font-bold ${
                  demoMode
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                    : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                }`}
              >
                {demoMode ? '演' : 'AI'}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              {demoMode ? '当前：免 Key 演示模式（点击切 AI 实时）' : '当前：AI 实时（点击切免 Key 演示）'}
            </TooltipContent>
          </Tooltip>
        ) : (
          <div
            role="group"
            aria-label="运行模式"
            className="grid grid-cols-2 gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={demoMode}
              onClick={() => handleToggleMode(true)}
              className={`cursor-pointer rounded-md py-1 font-medium transition-colors ${
                demoMode
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              免 Key 演示
            </button>
            <button
              type="button"
              aria-pressed={!demoMode}
              onClick={() => handleToggleMode(false)}
              className={`cursor-pointer rounded-md py-1 font-medium transition-colors ${
                !demoMode
                  ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              AI 实时
            </button>
          </div>
        )}

        {/* Server-side Cost Summary (clicks to toggle TaskTray) + Settings */}
        <div className={collapsed ? 'flex flex-col gap-1.5' : 'grid grid-cols-2 gap-1.5'}>
          {(() => {
            const costBtn = (
              <button
                type="button"
                onClick={toggleTrayExpanded}
                disabled={!activeJobScope}
                aria-label={
                  runningCount > 0
                    ? `后台任务运行中（${runningCount} 个），近 30 天花费 ${formatUsd(totalCostUsd)}，点击展开任务托盘`
                    : `近 30 天花费 ${formatUsd(totalCostUsd)}，点击展开任务托盘`
                }
                title="查看后台任务队列与近 30 天 API 花费"
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 font-mono text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  runningCount > 0
                    ? 'border-cyan-500/45 bg-cyan-500/12 text-cyan-200 hover:bg-cyan-500/20'
                    : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <Activity
                  className={`h-3.5 w-3.5 shrink-0 ${
                    runningCount > 0 ? 'animate-pulse text-cyan-300' : 'text-slate-400'
                  }`}
                  aria-hidden="true"
                />
                {!collapsed && (
                  <span className="truncate tabular-nums">
                    {totalCostUsd > 0 ? formatUsd(totalCostUsd) : '任务'}
                  </span>
                )}
              </button>
            )
            if (!collapsed) return costBtn
            return (
              <Tooltip>
                <TooltipTrigger asChild>{costBtn}</TooltipTrigger>
                <TooltipContent side="right">
                  {activeJobScope
                    ? `任务与近 30 天花费：${formatUsd(totalCostUsd)}${runningCount > 0 ? `（${runningCount} 运行中）` : ''}`
                    : '演示模式无服务端任务'}
                </TooltipContent>
              </Tooltip>
            )
          })()}

          {(() => {
            const settingsBtn = (
              <button
                type="button"
                onClick={onOpenSettings}
                aria-label={status?.configured ? '设置（API 已连接）' : '配置 API Key'}
                title={status?.configured ? '打开模型、代理与工程目录设置' : '配置 Gemini API Key'}
                className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                  status?.configured
                    ? 'border-slate-800 bg-[#111622] text-slate-200 hover:border-slate-700 hover:text-white'
                    : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    status?.configured ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                <Settings className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {!collapsed && <span>{status?.configured ? '设置' : 'Key'}</span>}
              </button>
            )
            if (!collapsed) return settingsBtn
            return (
              <Tooltip>
                <TooltipTrigger asChild>{settingsBtn}</TooltipTrigger>
                <TooltipContent side="right">
                  {status?.configured ? '打开设置' : '配置 Gemini API Key'}
                </TooltipContent>
              </Tooltip>
            )
          })()}
        </div>
      </div>
    </aside>
  )
}
