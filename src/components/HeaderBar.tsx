import type { RefObject } from 'react'
import {
  Bell,
  Check,
  ChevronDown,
  Compass,
  FolderKanban,
  Gamepad2,
  History,
  Loader2,
  Settings,
  Sparkles,
  Wand2,
} from 'lucide-react'
import type { CostMetrics, StudioStatusResponse } from '@shared/types'

export type StudioStep = 'concept' | 'turnaround' | 'studio'
export type SaveIndicatorState = 'demo' | 'saving' | 'saved' | 'error'

interface HeaderBarProps {
  activeStep: StudioStep
  onStepChange: (step: StudioStep) => void
  completedSteps: Record<StudioStep, boolean>
  demoMode: boolean
  onToggleDemoMode: (demo: boolean) => void
  status: StudioStatusResponse | null
  cost: CostMetrics
  onOpenSettings: () => void
  activeProjectName: string
  activeProjectPreviewUrl?: string | null
  savedProjectCount: number
  historyCount: number
  saveState: SaveIndicatorState
  lastSavedAt?: string | null
  onOpenLibrary: (initialTab?: 'library' | 'history') => void
  unreadNotificationCount?: number
  unreadErrorCount?: number
  isTaskRunning?: boolean
  onOpenNotifications: () => void
  notificationButtonRef?: RefObject<HTMLButtonElement | null>
}

const STEPS: { id: StudioStep; num: number; label: string; shortLabel: string; icon: typeof Wand2 }[] = [
  { id: 'concept', num: 1, label: '角色定妆', shortLabel: '定妆', icon: Wand2 },
  { id: 'turnaround', num: 2, label: '8向锚点', shortLabel: '8向', icon: Compass },
  { id: 'studio', num: 3, label: '动画与导出', shortLabel: '动画', icon: Gamepad2 },
]

function formatShortTime(iso?: string | null): string {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso))
  } catch {
    return ''
  }
}

export function HeaderBar({
  activeStep,
  onStepChange,
  completedSteps,
  demoMode,
  onToggleDemoMode,
  status,
  cost,
  onOpenSettings,
  activeProjectName,
  activeProjectPreviewUrl,
  savedProjectCount,
  historyCount,
  saveState,
  lastSavedAt,
  onOpenLibrary,
  unreadNotificationCount = 0,
  unreadErrorCount = 0,
  isTaskRunning = false,
  onOpenNotifications,
  notificationButtonRef,
}: HeaderBarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#0D111A]/95 backdrop-blur-md">
      <div className="mx-auto flex min-h-14 max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 md:h-14 md:flex-nowrap md:gap-3 md:py-0 lg:px-6">
        {/* Left: Brand + Active Character Project Switcher */}
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10"
            aria-hidden="true"
          >
            <Sparkles className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="hidden shrink-0 2xl:block">
            <span className="font-pixel text-xs tracking-wider text-white" translate="no">
              PIXELFORGE
            </span>
          </div>

          <div className="hidden h-5 w-px shrink-0 bg-slate-800 2xl:block" aria-hidden="true" />

          {/* Character Asset Library Switcher */}
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenLibrary('library')}
              title={`切换或管理角色资产：${activeProjectName}`}
              className="flex min-w-0 max-w-[140px] cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-left transition-colors duration-150 hover:border-slate-700 hover:bg-slate-900 sm:max-w-[200px] lg:max-w-[230px]"
            >
              {activeProjectPreviewUrl ? (
                <img
                  src={activeProjectPreviewUrl}
                  alt=""
                  width={24}
                  height={24}
                  className="h-6 w-6 shrink-0 rounded border border-slate-700/80 object-contain pixel-crisp pixel-checker-sm"
                />
              ) : (
                <FolderKanban className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-slate-100">
                    {activeProjectName}
                  </span>
                  {savedProjectCount > 0 && (
                    <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-400 tabular-nums">
                      {savedProjectCount}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex items-center gap-1 text-[10px] leading-none">
                  {saveState === 'saving' ? (
                    <>
                      <Loader2
                        className="h-2.5 w-2.5 shrink-0 animate-spin text-cyan-300"
                        aria-hidden="true"
                      />
                      <span className="truncate text-cyan-300">保存中…</span>
                    </>
                  ) : saveState === 'saved' ? (
                    <>
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400"
                        aria-hidden="true"
                      />
                      <span className="truncate text-emerald-300 tabular-nums">
                        已保存{lastSavedAt ? ` ${formatShortTime(lastSavedAt)}` : ''}
                      </span>
                    </>
                  ) : saveState === 'error' ? (
                    <>
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400"
                        aria-hidden="true"
                      />
                      <span className="truncate text-rose-300">保存失败</span>
                    </>
                  ) : (
                    <>
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400"
                        aria-hidden="true"
                      />
                      <span className="truncate text-slate-400">演示范例 · 点击存为角色</span>
                    </>
                  )}
                </div>
              </div>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
            </button>

            {saveState !== 'demo' && (
              <button
                type="button"
                onClick={() => onOpenLibrary('history')}
                aria-label={`查看版本留档（${historyCount} 条）`}
                title="查看当前角色的版本留档与一键回滚"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-[#111622] px-2 py-2 text-xs font-medium text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
              >
                <History className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <span className="hidden lg:inline">留档</span>
                {historyCount > 0 && (
                  <span className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                    {historyCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Center: 3-Step Pipeline Stepper */}
        <nav
          aria-label="制作流程步骤"
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-1"
        >
          {STEPS.map((step, idx) => {
            const Icon = step.icon
            const isActive = activeStep === step.id
            const isDone = completedSteps[step.id]
            return (
              <div key={step.id} className="flex items-center">
                <button
                  type="button"
                  aria-current={isActive ? 'step' : undefined}
                  onClick={() => onStepChange(step.id)}
                  className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 md:px-3 ${
                    isActive
                      ? 'bg-cyan-500/15 text-cyan-200 ring-1 ring-cyan-400/40'
                      : isDone
                        ? 'text-slate-200 hover:bg-slate-800/70'
                        : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums ${
                      isDone
                        ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                        : isActive
                          ? 'bg-cyan-400 text-slate-950'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                  </span>
                  <Icon className="hidden h-3.5 w-3.5 shrink-0 lg:block" aria-hidden="true" />
                  <span className="hidden sm:inline">{step.label}</span>
                  <span className="sm:hidden">{step.shortLabel}</span>
                </button>
                {idx < STEPS.length - 1 && (
                  <div className="mx-0.5 h-px w-2 bg-slate-800 md:mx-1 md:w-3" aria-hidden="true" />
                )}
              </div>
            )
          })}
        </nav>

        {/* Right: Mode Toggle, Cost Counter & Settings */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label="运行模式"
            className="flex items-center rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={demoMode}
              onClick={() => onToggleDemoMode(true)}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors duration-150 sm:px-2.5 ${
                demoMode
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              演示
            </button>
            <button
              type="button"
              aria-pressed={!demoMode}
              onClick={() => onToggleDemoMode(false)}
              className={`cursor-pointer whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors duration-150 sm:px-2.5 ${
                !demoMode
                  ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              AI 实时
            </button>
          </div>

          {cost.estimatedUsd > 0 && (
            <div
              className="hidden items-center gap-1 rounded-lg border border-slate-800 bg-[#111622] px-2 py-1.5 font-mono text-[11px] text-slate-300 tabular-nums xl:flex"
              title="本次会话预估 API 费用"
            >
              <span className="text-slate-500">预估</span>
              <span className="text-cyan-300">${cost.estimatedUsd.toFixed(3)}</span>
            </div>
          )}

          <button
            ref={notificationButtonRef}
            type="button"
            onClick={onOpenNotifications}
            aria-label={
              unreadErrorCount > 0
                ? `打开通知中心（${unreadErrorCount} 条未读报错）`
                : unreadNotificationCount > 0
                  ? `打开通知中心（${unreadNotificationCount} 条未读通知）`
                  : '打开通知中心'
            }
            title="打开通知中心：查看最近操作记录、耗时、费用与报错详情"
            className={`relative flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors duration-150 ${
              unreadErrorCount > 0
                ? 'border-rose-500/50 bg-rose-500/12 text-rose-100 hover:bg-rose-500/20'
                : unreadNotificationCount > 0
                  ? 'border-cyan-500/45 bg-cyan-500/12 text-cyan-100 hover:bg-cyan-500/20'
                  : 'border-slate-700/80 bg-[#111622] text-slate-300 hover:border-slate-600 hover:bg-slate-900 hover:text-white'
            }`}
          >
            {isTaskRunning ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
            ) : (
              <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="hidden lg:inline">通知</span>
            {unreadNotificationCount > 0 && (
              <span
                className={`rounded px-1 py-0.5 font-mono text-[10px] leading-none font-semibold tabular-nums ${
                  unreadErrorCount > 0
                    ? 'bg-rose-500 text-white'
                    : 'bg-cyan-400 text-slate-950'
                }`}
              >
                {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={status?.configured ? '设置（API 已连接）' : '配置 API Key'}
            title={status?.configured ? '打开模型与工程目录设置' : '配置 Gemini API Key 以启用实时生成'}
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 ${
              status?.configured
                ? 'border-slate-700/80 bg-[#111622] text-slate-200 hover:border-slate-600 hover:bg-slate-900'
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
            <span className="hidden md:inline">
              {status?.configured ? '设置' : '配置 Key'}
            </span>
          </button>
        </div>
      </div>
    </header>
  )
}
