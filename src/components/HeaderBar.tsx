import {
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
}

const STEPS: { id: StudioStep; num: number; label: string; icon: typeof Wand2 }[] = [
  { id: 'concept', num: 1, label: '角色定妆', icon: Wand2 },
  { id: 'turnaround', num: 2, label: '8向锚点', icon: Compass },
  { id: 'studio', num: 3, label: '动画试玩与导出', icon: Gamepad2 },
]

function formatShortTime(iso?: string | null): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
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
}: HeaderBarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#0D111A]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 lg:flex-nowrap lg:px-5">
        {/* Left: Brand + Scheme A Character Library Switcher */}
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/30 bg-gradient-to-br from-cyan-500/20 to-indigo-600/25 shadow-[0_0_20px_rgba(34,211,238,0.18)]">
            <Sparkles className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="hidden xl:block">
            <div className="flex items-center gap-1.5">
              <span className="font-pixel text-xs tracking-wider text-white">PIXELFORGE</span>
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cyan-300">
                V3
              </span>
            </div>
            <p className="text-[10px] text-slate-400">3D 动作驱动 · 像素工坊</p>
          </div>

          <div className="hidden h-6 w-px bg-slate-800 xl:block" />

          {/* Character Asset Library Switcher Pill */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onOpenLibrary('library')}
              title="打开我的角色资产库：切换、新建、复制、同步导出"
              className="flex max-w-[190px] cursor-pointer items-center gap-2 rounded-xl border border-slate-700/80 bg-[#111622] px-2.5 py-1.5 text-left transition hover:border-cyan-400/50 hover:bg-slate-900"
            >
              {activeProjectPreviewUrl ? (
                <img
                  src={activeProjectPreviewUrl}
                  alt={activeProjectName}
                  className="h-6 w-6 shrink-0 rounded border border-slate-700 object-contain pixel-crisp pixel-checker-sm"
                />
              ) : (
                <FolderKanban className="h-4 w-4 shrink-0 text-cyan-300" />
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <span className="truncate text-xs font-semibold text-white">
                    {activeProjectName}
                  </span>
                  <span className="shrink-0 rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                    {savedProjectCount}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[9px]">
                  {saveState === 'saving' ? (
                    <>
                      <Loader2 className="h-2.5 w-2.5 animate-spin text-cyan-300" />
                      <span className="text-cyan-300">自动保存中...</span>
                    </>
                  ) : saveState === 'saved' ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span className="text-emerald-300">
                        已自动保存{lastSavedAt ? ` ${formatShortTime(lastSavedAt)}` : ''}
                      </span>
                    </>
                  ) : saveState === 'error' ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                      <span className="text-rose-300">保存异常</span>
                    </>
                  ) : (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                      <span className="text-amber-300">演示范例 · 点此存为资产</span>
                    </>
                  )}
                </div>
              </div>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>

            {saveState !== 'demo' && (
              <button
                type="button"
                onClick={() => onOpenLibrary('history')}
                title="查看当前角色的版本留档与一键回滚"
                className="inline-flex cursor-pointer items-center gap-1 rounded-xl border border-slate-800 bg-[#111622] px-2 py-2 text-[11px] font-medium text-slate-300 transition hover:border-indigo-400/50 hover:text-indigo-200"
              >
                <History className="h-3.5 w-3.5 text-indigo-300" />
                <span className="hidden sm:inline">留档</span>
                {historyCount > 0 && (
                  <span className="rounded bg-indigo-500/20 px-1 font-mono text-[9px] text-indigo-200">
                    {historyCount}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Center: 3-Step Pipeline Stepper */}
        <nav
          aria-label="生成管线步骤"
          className="flex shrink-0 items-center gap-1 rounded-xl border border-slate-800 bg-[#090C12] p-1"
        >
          {STEPS.map((step, idx) => {
            const Icon = step.icon
            const isActive = activeStep === step.id
            const isDone = completedSteps[step.id]
            return (
              <div key={step.id} className="flex items-center">
                <button
                  type="button"
                  onClick={() => onStepChange(step.id)}
                  className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                    isActive
                      ? 'bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/45 shadow-[0_0_12px_rgba(34,211,238,0.15)]'
                      : isDone
                        ? 'text-slate-200 hover:bg-slate-800/80'
                        : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                  }`}
                >
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                      isDone
                        ? 'bg-emerald-500/25 text-emerald-300 ring-1 ring-emerald-400/40'
                        : isActive
                          ? 'bg-cyan-400 text-slate-950'
                          : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                  </span>
                  <Icon className="hidden h-3.5 w-3.5 sm:block" />
                  <span>{step.label}</span>
                </button>
                {idx < STEPS.length - 1 && <div className="mx-1 h-px w-3 bg-slate-800" />}
              </div>
            )
          })}
        </nav>

        {/* Right Actions */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Demo vs Live Mode Toggle */}
          <div className="flex items-center rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => onToggleDemoMode(true)}
              className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                demoMode
                  ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              演示模式
            </button>
            <button
              type="button"
              onClick={() => onToggleDemoMode(false)}
              className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                !demoMode
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Gemini 实时
            </button>
          </div>

          {/* Cost Counter (only when live calls happened) */}
          {cost.estimatedUsd > 0 && (
            <div
              className="hidden items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-300 md:flex"
              title="本次会话预估 Gemini API 消耗"
            >
              <span className="text-slate-500">预估</span>
              <span className="text-cyan-300">${cost.estimatedUsd.toFixed(3)}</span>
            </div>
          )}

          {/* Settings & API Key Status */}
          <button
            type="button"
            onClick={onOpenSettings}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              status?.configured
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status?.configured ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]' : 'bg-amber-400'
              }`}
            />
            <Settings className="h-3.5 w-3.5" />
            <span>{status?.configured ? 'API 已连接' : '配置 API Key'}</span>
          </button>
        </div>
      </div>
    </header>
  )
}
