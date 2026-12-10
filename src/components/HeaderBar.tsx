import { useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import {
  Bell,
  Check,
  ChevronDown,
  Compass,
  FlaskConical,
  FolderKanban,
  Gamepad2,
  History,
  Layers,
  Loader2,
  Lock,
  Palette,
  PersonStanding,
  Plus,
  Settings,
  Shirt,
  Sparkles,
  User,
  Wand2,
} from 'lucide-react'
import type { CostMetrics, StudioStatusResponse, StylePackSummary } from '@shared/types'

export type StudioModule = 'style' | 'modular' | 'character'
export type StudioStep = 'concept' | 'turnaround' | 'studio'
export type StyleLabStep = 'configure' | 'benchmark' | 'lock'
export type ModularStep = 'bodies' | 'parts' | 'compose'
export type SaveIndicatorState = 'demo' | 'saving' | 'saved' | 'error'

interface HeaderBarProps {
  activeModule: StudioModule
  onModuleChange: (mod: StudioModule) => void
  activeStep: StudioStep
  onStepChange: (step: StudioStep) => void
  completedSteps: Record<StudioStep, boolean>
  activeStyleStep: StyleLabStep
  onStyleStepChange: (step: StyleLabStep) => void
  completedStyleSteps: Record<StyleLabStep, boolean>
  activeModularStep: ModularStep
  onModularStepChange: (step: ModularStep) => void
  completedModularSteps: Record<ModularStep, boolean>
  modularBodyCount: number
  modularPartCount: number
  modularFilterStylePackId: string
  onModularFilterStylePackChange: (stylePackId: string) => void
  stylePacks: StylePackSummary[]
  activeStylePackId: string | null
  activeStylePackName: string | null
  activeStylePackStatus: 'draft' | 'locked' | null
  onSelectStylePack: (id: string) => void
  onCreateNewStylePack: () => void
  boundCharacterStylePack: StylePackSummary | null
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

const CHARACTER_STEPS: {
  id: StudioStep
  num: number
  label: string
  shortLabel: string
  icon: typeof Wand2
}[] = [
  { id: 'concept', num: 1, label: '角色定妆', shortLabel: '定妆', icon: Wand2 },
  { id: 'turnaround', num: 2, label: '8向锚点', shortLabel: '8向', icon: Compass },
  { id: 'studio', num: 3, label: '动画与导出', shortLabel: '动画', icon: Gamepad2 },
]

const STYLE_STEPS: {
  id: StyleLabStep
  num: number
  label: string
  shortLabel: string
  icon: typeof Palette
}[] = [
  { id: 'configure', num: 1, label: '设定与融合', shortLabel: '设定', icon: Palette },
  { id: 'benchmark', num: 2, label: '试样体检', shortLabel: '试样', icon: FlaskConical },
  { id: 'lock', num: 3, label: '锁定与合影', shortLabel: '锁定', icon: Lock },
]

const MODULAR_STEPS: {
  id: ModularStep
  num: number
  label: string
  shortLabel: string
  icon: typeof PersonStanding
}[] = [
  { id: 'bodies', num: 1, label: '标准体模', shortLabel: '体模', icon: PersonStanding },
  { id: 'parts', num: 2, label: '服饰与武器', shortLabel: '装备', icon: Shirt },
  { id: 'compose', num: 3, label: '二次组合试穿', shortLabel: '试穿', icon: Layers },
]

const MODULE_ORDER: readonly StudioModule[] = ['style', 'modular', 'character'] as const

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
  activeModule,
  onModuleChange,
  activeStep,
  onStepChange,
  completedSteps,
  activeStyleStep,
  onStyleStepChange,
  completedStyleSteps,
  activeModularStep,
  onModularStepChange,
  completedModularSteps,
  modularBodyCount,
  modularPartCount,
  modularFilterStylePackId,
  onModularFilterStylePackChange,
  stylePacks,
  activeStylePackId,
  activeStylePackStatus,
  onSelectStylePack,
  onCreateNewStylePack,
  boundCharacterStylePack,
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
  const moduleTablistRef = useRef<HTMLDivElement>(null)

  const handleModuleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = MODULE_ORDER.indexOf(activeModule)
    let nextIdx = idx
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % MODULE_ORDER.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + MODULE_ORDER.length) % MODULE_ORDER.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = MODULE_ORDER.length - 1
    else return

    e.preventDefault()
    const nextMod = MODULE_ORDER[nextIdx]
    onModuleChange(nextMod)
    moduleTablistRef.current
      ?.querySelector<HTMLButtonElement>(`[role="tab"][data-tab-key="${nextMod}"]`)
      ?.focus()
  }

  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/90 bg-[#0D111A]/95 backdrop-blur-md">
      {/* Tier 1: Brand + Active Workspace Module + Active Module 3-Step Stepper + Global Controls */}
      <div className="mx-auto flex min-h-14 max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 md:h-14 md:flex-nowrap md:gap-3 md:py-0 lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10"
            aria-hidden="true"
          >
            <Sparkles className="h-4 w-4 text-cyan-300" />
          </div>
          <div className="hidden shrink-0 xl:block">
            <span className="font-pixel text-xs tracking-wider text-white" translate="no">
              PIXELFORGE
            </span>
          </div>

          <div className="hidden h-5 w-px shrink-0 bg-slate-800 xl:block" aria-hidden="true" />

          {/* Clean Top-Level Workshop Module Switcher (only active modules, zero dead placeholders) */}
          <div
            ref={moduleTablistRef}
            role="tablist"
            aria-label="工坊模块切换"
            onKeyDown={handleModuleTabKeyDown}
            className="flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              data-tab-key="style"
              aria-selected={activeModule === 'style'}
              tabIndex={activeModule === 'style' ? 0 : -1}
              onClick={() => onModuleChange('style')}
              className="relative inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-amber-500/15 aria-[selected=true]:text-amber-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-amber-400"
            >
              <Palette className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>风格实验室</span>
              {stylePacks.length > 0 && (
                <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                  {stylePacks.length}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              data-tab-key="modular"
              aria-selected={activeModule === 'modular'}
              tabIndex={activeModule === 'modular' ? 0 : -1}
              onClick={() => onModuleChange('modular')}
              className="relative inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-violet-500/18 aria-[selected=true]:text-violet-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-violet-400"
            >
              <Shirt className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>体模与装扮</span>
              {modularBodyCount + modularPartCount > 0 && (
                <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                  {modularBodyCount + modularPartCount}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              data-tab-key="character"
              aria-selected={activeModule === 'character'}
              tabIndex={activeModule === 'character' ? 0 : -1}
              onClick={() => onModuleChange('character')}
              className="relative inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 font-semibold text-slate-400 transition-colors duration-150 hover:text-slate-200 aria-[selected=true]:bg-cyan-500/15 aria-[selected=true]:text-cyan-200 aria-[selected=true]:after:pointer-events-none aria-[selected=true]:after:absolute aria-[selected=true]:after:inset-x-2 aria-[selected=true]:after:bottom-0 aria-[selected=true]:after:border-b-2 aria-[selected=true]:after:border-cyan-400"
            >
              <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>角色</span>
              {savedProjectCount > 0 && (
                <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                  {savedProjectCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Center: Contextual 3-Step Pipeline Stepper for Active Module */}
        <nav
          aria-label={
            activeModule === 'style'
              ? '风格实验室步骤'
              : activeModule === 'modular'
                ? '体模与装扮步骤'
                : '角色制作流程步骤'
          }
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-1"
        >
          {activeModule === 'style'
            ? STYLE_STEPS.map((step, idx) => {
                const Icon = step.icon
                const isActive = activeStyleStep === step.id
                const isDone = completedStyleSteps[step.id]
                return (
                  <div key={step.id} className="flex items-center">
                    <button
                      type="button"
                      aria-current={isActive ? 'step' : undefined}
                      onClick={() => onStyleStepChange(step.id)}
                      className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 md:px-3 ${
                        isActive
                          ? 'bg-amber-500/15 text-amber-200 ring-1 ring-amber-400/40'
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
                              ? 'bg-amber-400 text-slate-950'
                              : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                      </span>
                      <Icon className="hidden h-3.5 w-3.5 shrink-0 lg:block" aria-hidden="true" />
                      <span className="hidden sm:inline">{step.label}</span>
                      <span className="sm:hidden">{step.shortLabel}</span>
                    </button>
                    {idx < STYLE_STEPS.length - 1 && (
                      <div className="mx-0.5 h-px w-2 bg-slate-800 md:mx-1 md:w-3" aria-hidden="true" />
                    )}
                  </div>
                )
              })
            : activeModule === 'modular'
              ? MODULAR_STEPS.map((step, idx) => {
                  const Icon = step.icon
                  const isActive = activeModularStep === step.id
                  const isDone = completedModularSteps[step.id]
                  return (
                    <div key={step.id} className="flex items-center">
                      <button
                        type="button"
                        aria-current={isActive ? 'step' : undefined}
                        onClick={() => onModularStepChange(step.id)}
                        className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors duration-150 md:px-3 ${
                          isActive
                            ? 'bg-violet-500/18 text-violet-200 ring-1 ring-violet-400/45'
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
                                ? 'bg-violet-400 text-slate-950'
                                : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                        </span>
                        <Icon className="hidden h-3.5 w-3.5 shrink-0 lg:block" aria-hidden="true" />
                        <span className="hidden sm:inline">{step.label}</span>
                        <span className="sm:hidden">{step.shortLabel}</span>
                      </button>
                      {idx < MODULAR_STEPS.length - 1 && (
                        <div className="mx-0.5 h-px w-2 bg-slate-800 md:mx-1 md:w-3" aria-hidden="true" />
                      )}
                    </div>
                  )
                })
              : CHARACTER_STEPS.map((step, idx) => {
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
                    {idx < CHARACTER_STEPS.length - 1 && (
                      <div className="mx-0.5 h-px w-2 bg-slate-800 md:mx-1 md:w-3" aria-hidden="true" />
                    )}
                  </div>
                )
              })}
        </nav>

        {/* Right: Mode Toggle, Cost Counter, Notifications & Settings */}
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

      {/* Tier 2: Compact Contextual Sub-Bar (Asset / Style Pack Context — keeps Tier 1 uncluttered!) */}
      <div className="border-t border-slate-800/70 bg-[#0A0E17]/95">
        <div className="mx-auto flex min-h-10 max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-1.5 lg:px-6">
          {activeModule === 'style' ? (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label htmlFor="header-style-pack-select" className="text-[11px] text-slate-400">
                  当前风格包
                </label>
                <select
                  id="header-style-pack-select"
                  value={activeStylePackId || ''}
                  onChange={(e) => {
                    if (e.target.value) onSelectStylePack(e.target.value)
                  }}
                  className="max-w-[220px] cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1 text-xs font-semibold text-slate-100 outline-none hover:border-slate-700 focus-visible:border-amber-400"
                >
                  {stylePacks.length === 0 ? (
                    <option value="">（新建风格草稿）</option>
                  ) : (
                    stylePacks.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        {sp.name} {sp.status === 'locked' ? '· 已锁定' : '· 草稿'}
                      </option>
                    ))
                  )}
                </select>
                {activeStylePackStatus && (
                  <span
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold ${
                      activeStylePackStatus === 'locked'
                        ? 'border border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                        : 'border border-amber-500/35 bg-amber-500/12 text-amber-200'
                    }`}
                  >
                    {activeStylePackStatus === 'locked' ? '已锁定 · 可用于量产' : '草稿 · 调优中'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={onCreateNewStylePack}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#111622] px-2 py-1 text-[11px] font-medium text-slate-200 transition-colors duration-150 hover:border-amber-400/50 hover:text-amber-200"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>新建风格包</span>
                </button>
              </div>
              <p className="hidden text-[11px] text-slate-400 md:block">
                锁「怎么画（画法/描边/打光/比例）」，放「画什么（各角色外貌与配色）」 · 本地编辑 $0
              </p>
            </>
          ) : activeModule === 'modular' ? (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <label htmlFor="header-modular-style-filter" className="text-[11px] text-slate-400">
                  绑定画风包
                </label>
                <select
                  id="header-modular-style-filter"
                  value={modularFilterStylePackId}
                  onChange={(e) => onModularFilterStylePackChange(e.target.value)}
                  className="max-w-[230px] cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1 text-xs font-semibold text-slate-100 outline-none hover:border-slate-700 focus-visible:border-violet-400"
                >
                  <option value="">全部风格（含自由画风资产）</option>
                  {stylePacks.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.name} {sp.status === 'locked' ? '· 已锁定' : '· 草稿'}
                    </option>
                  ))}
                </select>
                <span className="inline-flex items-center gap-1.5 rounded border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-200 tabular-nums">
                  {modularBodyCount} 个体模 · {modularPartCount} 件装备
                </span>
              </div>
              <p className="hidden text-[11px] text-slate-400 md:block">
                标准素体 + 独立透明服饰/武器（天然即背包图标）→ AI 二次融合穿戴送入 8 向与动画
              </p>
            </>
          ) : (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenLibrary('library')}
                  title={`切换或管理角色资产：${activeProjectName}`}
                  className="flex min-w-0 max-w-[260px] cursor-pointer items-center gap-2 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-left transition-colors duration-150 hover:border-slate-700 hover:bg-slate-900"
                >
                  {activeProjectPreviewUrl ? (
                    <img
                      src={activeProjectPreviewUrl}
                      alt=""
                      width={20}
                      height={20}
                      className="h-5 w-5 shrink-0 rounded border border-slate-700/80 object-contain pixel-crisp pixel-checker-sm"
                    />
                  ) : (
                    <FolderKanban className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
                  )}
                  <span className="truncate text-xs font-semibold text-slate-100">
                    {activeProjectName}
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[10px]">
                    {saveState === 'saving' ? (
                      <span className="text-cyan-300">保存中…</span>
                    ) : saveState === 'saved' ? (
                      <span className="text-emerald-300 tabular-nums">
                        已保存{lastSavedAt ? ` ${formatShortTime(lastSavedAt)}` : ''}
                      </span>
                    ) : saveState === 'error' ? (
                      <span className="text-rose-300">保存失败</span>
                    ) : (
                      <span className="text-amber-300">演示</span>
                    )}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" aria-hidden="true" />
                </button>

                {saveState !== 'demo' && (
                  <button
                    type="button"
                    onClick={() => onOpenLibrary('history')}
                    aria-label={`查看版本留档（${historyCount} 条）`}
                    title="查看当前角色的版本留档与一键回滚"
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-[11px] font-medium text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
                  >
                    <History className="h-3 w-3 shrink-0 text-slate-400" aria-hidden="true" />
                    <span>留档</span>
                    {historyCount > 0 && (
                      <span className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                        {historyCount}
                      </span>
                    )}
                  </button>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {boundCharacterStylePack ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectStylePack(boundCharacterStylePack.id)
                      onModuleChange('style')
                    }}
                    title="点击跳转到风格实验室查看或编辑本角色挂载的游戏风格包"
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 transition-colors duration-150 hover:bg-amber-500/18"
                  >
                    <Palette className="h-3 w-3 text-amber-300" aria-hidden="true" />
                    <span>已挂载风格包：{boundCharacterStylePack.name}</span>
                    {boundCharacterStylePack.status === 'locked' && (
                      <Lock className="h-2.5 w-2.5 text-emerald-300" aria-hidden="true" />
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onModuleChange('style')}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1 text-[11px] text-slate-400 transition-colors duration-150 hover:border-amber-400/40 hover:text-amber-200"
                  >
                    <Palette className="h-3 w-3" aria-hidden="true" />
                    <span>自由风格模式 · 去风格实验室建项目画风 →</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  )
}
