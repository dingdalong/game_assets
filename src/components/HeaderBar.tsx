import {
  Check,
  Compass,
  Film,
  Footprints,
  Gamepad2,
  Settings,
  Sparkles,
  Wand2,
} from 'lucide-react'
import type { CostMetrics, StudioStatusResponse } from '@shared/types'

export type StudioStep = 'concept' | 'turnaround' | 'walk' | 'sandbox'

interface HeaderBarProps {
  activeStep: StudioStep
  onStepChange: (step: StudioStep) => void
  completedSteps: Record<StudioStep, boolean>
  demoMode: boolean
  onToggleDemoMode: (demo: boolean) => void
  status: StudioStatusResponse | null
  cost: CostMetrics
  onOpenSettings: () => void
  onOpenOmniLab: () => void
}

const STEPS: { id: StudioStep; num: number; label: string; icon: typeof Wand2 }[] = [
  { id: 'concept', num: 1, label: '角色定妆', icon: Wand2 },
  { id: 'turnaround', num: 2, label: '8方位转向', icon: Compass },
  { id: 'walk', num: 3, label: '行走序列帧', icon: Footprints },
  { id: 'sandbox', num: 4, label: '试玩与导出', icon: Gamepad2 },
]

export function HeaderBar({
  activeStep,
  onStepChange,
  completedSteps,
  demoMode,
  onToggleDemoMode,
  status,
  cost,
  onOpenSettings,
  onOpenOmniLab,
}: HeaderBarProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#0D111A]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 lg:flex-nowrap lg:px-5">
        {/* Brand */}
        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/30 bg-gradient-to-br from-cyan-500/20 to-indigo-600/25 shadow-[0_0_20px_rgba(34,211,238,0.18)]">
            <Sparkles className="h-4 w-4 text-cyan-300" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="font-pixel text-xs tracking-wider text-white sm:text-sm">PIXELFORGE</span>
              <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                V1
              </span>
            </div>
            <p className="hidden text-[10px] text-slate-400 2xl:block">
              Nano Banana 2.1 · 8方位像素角色工坊
            </p>
          </div>
        </div>

        {/* Pipeline Stepper */}
        <nav
          aria-label="生成管线步骤"
          className="flex shrink-0 items-center gap-0.5 rounded-xl border border-slate-800 bg-[#090C12] p-1"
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
                  className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all ${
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
                  <Icon className="hidden h-3.5 w-3.5 xl:block" />
                  <span>{step.label}</span>
                </button>
                {idx < STEPS.length - 1 && (
                  <div className="mx-0.5 h-px w-2 bg-slate-800" />
                )}
              </div>
            )
          })}
        </nav>

        {/* Right Actions */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Omni 1.2 Video Lab & Flow Import */}
          <button
            type="button"
            onClick={onOpenOmniLab}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-500/35 bg-indigo-500/10 px-2.5 py-1.5 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/20"
            title="打开 Omni 1.2 Flash 视频生成 & Google Flow 导入实验室"
          >
            <Film className="h-3.5 w-3.5 text-indigo-300" />
            <span className="hidden xl:inline">Omni 视频/Flow导入</span>
          </button>

          {/* Demo vs Live Mode Toggle */}
          <div className="flex items-center rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => onToggleDemoMode(true)}
              className={`cursor-pointer rounded-md px-2 py-1 font-medium transition ${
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
              className={`cursor-pointer rounded-md px-2 py-1 font-medium transition ${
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
              title="本次会话预估 Gemini API 消耗（由 Google AI Ultra 月度额度优先抵扣）"
            >
              <span className="text-slate-500">预估</span>
              <span className="text-cyan-300">${cost.estimatedUsd.toFixed(3)}</span>
            </div>
          )}

          {/* Settings & API Key Status */}
          <button
            type="button"
            onClick={onOpenSettings}
            className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:bg-slate-800"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                status?.configured
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                  : 'bg-amber-400'
              }`}
            />
            <Settings className="h-3.5 w-3.5 text-slate-400" />
            <span className="hidden sm:inline">
              {status?.configured ? 'API 已连接' : '配置 API Key'}
            </span>
          </button>
        </div>
      </div>
    </header>
  )
}
