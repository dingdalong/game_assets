import { memo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import {
  Archive,
  ArrowLeft,
  Bell,
  Check,
  ChevronDown,
  Compass,
  Contrast,
  Eye,
  FlaskConical,
  FolderKanban,
  Frame,
  Gamepad2,
  Gem,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Map as MapIcon,
  PackageCheck,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  PersonStanding,
  Play,
  Plus,
  ScanSearch,
  Settings,
  Shirt,
  SlidersHorizontal,
  Sparkles,
  User,
  Wand2,
  Zap,
} from 'lucide-react'
import type {
  CostMetrics,
  GameProject,
  SceneProjectSummary,
  StudioQualityTier,
  StudioStatusResponse,
  StylePack,
  StylePackSummary,
} from '@shared/types'

export type StudioModule = 'style' | 'modular' | 'character' | 'scene' | 'prop' | 'ui' | 'bundle'
export type StudioStep = 'concept' | 'turnaround' | 'studio'
export type StyleLabStep = 'configure' | 'benchmark' | 'lock'
export type ModularStep = 'bodies' | 'parts' | 'compose'
export type SceneStep = 'concept' | 'decompose' | 'playtest'
export type PropStep = 'create' | 'inspect' | 'export'
export type UiStep = 'create' | 'preview' | 'export'
export type BundleStep = 'audit' | 'grade' | 'export'
export type SaveIndicatorState = 'demo' | 'saving' | 'saved' | 'error'

const PROJECT_MODULE_ORDER: readonly StudioModule[] = [
  'modular',
  'character',
  'scene',
  'prop',
  'ui',
  'bundle',
] as const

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

const SCENE_STEPS: {
  id: SceneStep
  num: number
  label: string
  shortLabel: string
  icon: typeof ImageIcon
}[] = [
  { id: 'concept', num: 1, label: '整图与地砖', shortLabel: '定调', icon: ImageIcon },
  { id: 'decompose', num: 2, label: '多图层拆解', shortLabel: '拆图', icon: Layers },
  { id: 'playtest', num: 3, label: '入景试跑与导出', shortLabel: '试跑', icon: Play },
]

const PROP_STEPS: {
  id: PropStep
  num: number
  label: string
  shortLabel: string
  icon: typeof Gem
}[] = [
  { id: 'create', num: 1, label: '创作与变体', shortLabel: '创作', icon: Gem },
  { id: 'inspect', num: 2, label: '剪影与实景', shortLabel: '体检', icon: Contrast },
  { id: 'export', num: 3, label: '图集与导出', shortLabel: '导出', icon: Archive },
]

const UI_STEPS: {
  id: UiStep
  num: number
  label: string
  shortLabel: string
  icon: typeof Frame
}[] = [
  { id: 'create', num: 1, label: '创作与切线', shortLabel: '创作', icon: Frame },
  { id: 'preview', num: 2, label: '拉伸与实景HUD', shortLabel: '实景', icon: Eye },
  { id: 'export', num: 3, label: '引擎主题导出', shortLabel: '导出', icon: Archive },
]

const BUNDLE_STEPS: {
  id: BundleStep
  num: number
  label: string
  shortLabel: string
  icon: typeof ScanSearch
}[] = [
  { id: 'audit', num: 1, label: '全景巡检与超分', shortLabel: '巡检', icon: ScanSearch },
  { id: 'grade', num: 2, label: '调色LUT与换装试玩', shortLabel: '调色', icon: SlidersHorizontal },
  { id: 'export', num: 3, label: '全品类整包交付', shortLabel: '整包', icon: PackageCheck },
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

export interface StudioSidebarProps {
  collapsed: boolean
  onToggleCollapse: () => void
  activeModule: StudioModule
  onModuleChange: (mod: StudioModule) => void
  /** Active Game Project container (null in keyless Demo Mode or before first project created) */
  activeGame: GameProject | null
  activeGameStylePack: StylePack | null
  gameCount: number
  onOpenGameModal: (tab?: 'create' | 'manage') => void
  stylePackCount: number
  modularAssetCount: number
  savedProjectCount: number
  sceneCount: number
  propCount: number
  uiAssetCount: number
  totalBundleAssetCount?: number
  colorGradeEnabled?: boolean
  demoMode: boolean
  onToggleDemoMode: (demo: boolean) => void
  status: StudioStatusResponse | null
  cost: CostMetrics
  unreadNotificationCount?: number
  unreadErrorCount?: number
  isTaskRunning?: boolean
  onOpenNotifications: () => void
  onOpenSettings: () => void
  notificationButtonRef?: RefObject<HTMLButtonElement | null>
}

/**
 * Spacious, collapsible Left Studio Navigation Rail (Layout 2.A):
 * Top = Game Project Switcher (+ locked Style badge);
 * Middle = 6 project asset workshops scoped to the active Game Project;
 * Bottom = Separated independent Global Style Lab + runtime utilities.
 */
export const StudioSidebar = memo(function StudioSidebar({
  collapsed,
  onToggleCollapse,
  activeModule,
  onModuleChange,
  activeGame,
  activeGameStylePack,
  gameCount,
  onOpenGameModal,
  stylePackCount,
  modularAssetCount,
  savedProjectCount,
  sceneCount,
  propCount,
  uiAssetCount,
  totalBundleAssetCount = 0,
  colorGradeEnabled = false,
  demoMode,
  onToggleDemoMode,
  status,
  cost,
  unreadNotificationCount = 0,
  unreadErrorCount = 0,
  isTaskRunning = false,
  onOpenNotifications,
  onOpenSettings,
  notificationButtonRef,
}: StudioSidebarProps) {
  const tablistRef = useRef<HTMLDivElement>(null)

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = Math.max(0, PROJECT_MODULE_ORDER.indexOf(activeModule))
    let nextIdx = idx
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight')
      nextIdx = (idx + 1) % PROJECT_MODULE_ORDER.length
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
      nextIdx = (idx - 1 + PROJECT_MODULE_ORDER.length) % PROJECT_MODULE_ORDER.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = PROJECT_MODULE_ORDER.length - 1
    else return

    e.preventDefault()
    const nextMod = PROJECT_MODULE_ORDER[nextIdx]
    onModuleChange(nextMod)
    tablistRef.current
      ?.querySelector<HTMLButtonElement>(`[role="tab"][data-tab-key="${nextMod}"]`)
      ?.focus()
  }

  const projectNavItems: {
    id: StudioModule
    label: string
    subtitle: string
    count: number
    icon: typeof Palette
    activeClass: string
    indicatorClass: string
    iconClass: string
  }[] = [
    {
      id: 'modular',
      label: '体模与装扮',
      subtitle: '素体 · 装备图标',
      count: modularAssetCount,
      icon: Shirt,
      activeClass: 'aria-[selected=true]:bg-violet-500/15 aria-[selected=true]:text-violet-100',
      indicatorClass: 'aria-[selected=true]:before:border-violet-400',
      iconClass: 'text-violet-300',
    },
    {
      id: 'character',
      label: '角色工坊',
      subtitle: '定妆 · 8向 · 动画',
      count: savedProjectCount,
      icon: User,
      activeClass: 'aria-[selected=true]:bg-cyan-500/14 aria-[selected=true]:text-cyan-100',
      indicatorClass: 'aria-[selected=true]:before:border-cyan-400',
      iconClass: 'text-cyan-300',
    },
    {
      id: 'scene',
      label: '场景工坊',
      subtitle: '拆图层 · 无缝地砖',
      count: sceneCount,
      icon: MapIcon,
      activeClass: 'aria-[selected=true]:bg-emerald-500/14 aria-[selected=true]:text-emerald-100',
      indicatorClass: 'aria-[selected=true]:before:border-emerald-400',
      iconClass: 'text-emerald-300',
    },
    {
      id: 'prop',
      label: '道具与图标',
      subtitle: '掉落物 · 背包 · 技能',
      count: propCount,
      icon: Gem,
      activeClass: 'aria-[selected=true]:bg-rose-500/15 aria-[selected=true]:text-rose-100',
      indicatorClass: 'aria-[selected=true]:before:border-rose-400',
      iconClass: 'text-rose-300',
    },
    {
      id: 'ui',
      label: 'UI 工坊',
      subtitle: '九宫格 · 按钮 · HUD',
      count: uiAssetCount,
      icon: Frame,
      activeClass: 'aria-[selected=true]:bg-sky-500/15 aria-[selected=true]:text-sky-100',
      indicatorClass: 'aria-[selected=true]:before:border-sky-400',
      iconClass: 'text-sky-300',
    },
    {
      id: 'bundle',
      label: '整包总控台',
      subtitle: colorGradeEnabled ? '巡检 · LUT已启 · 整包' : '巡检 · 调色 · 整包',
      count: totalBundleAssetCount,
      icon: PackageCheck,
      activeClass: 'aria-[selected=true]:bg-teal-500/16 aria-[selected=true]:text-teal-100',
      indicatorClass: 'aria-[selected=true]:before:border-teal-300',
      iconClass: 'text-teal-300',
    },
  ]

  const isStyleLabActive = activeModule === 'style'

  return (
    <aside
      aria-label="工坊主导航栏"
      className={`sticky top-0 z-40 flex h-dvh shrink-0 flex-col justify-between border-r border-slate-800/90 bg-[#0A0E17] transition-[width] duration-150 ${
        collapsed ? 'w-[64px]' : 'w-[216px]'
      }`}
    >
      {/* Top Brand + Game Project Switcher + 6 Project Workshops */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto studio-scroll">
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
                <div className="font-pixel truncate text-[11px] tracking-wider text-white" translate="no">
                  PIXELFORGE
                </div>
                <div className="truncate text-[10px] text-slate-500">2D 游戏美术工坊</div>
              </div>
            )}
          </div>
          {!collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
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
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="展开左侧导航栏"
              title="展开侧边导航栏"
              className="cursor-pointer rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100"
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Top Game Project Switcher Card */}
        <div className={collapsed ? 'border-b border-slate-800/70 px-1.5 py-2.5' : 'border-b border-slate-800/70 px-2.5 py-2.5'}>
          {collapsed ? (
            <button
              type="button"
              onClick={() => onOpenGameModal(gameCount > 0 ? 'manage' : 'create')}
              aria-label={
                activeGame
                  ? `当前项目：${activeGame.name}（点击切换或新建项目）`
                  : demoMode
                    ? '演示模式（点击新建真实游戏项目）'
                    : '新建游戏项目'
              }
              title={
                activeGame
                  ? `项目：${activeGame.name}${activeGameStylePack ? ` · 风格：${activeGameStylePack.name}` : ''}`
                  : demoMode
                    ? '演示模式沙盒 · 点击新建项目'
                    : '点击新建游戏项目'
              }
              className="flex w-full cursor-pointer items-center justify-center rounded-lg border border-cyan-500/35 bg-cyan-500/10 py-2 text-cyan-200 transition-colors hover:bg-cyan-500/18"
            >
              <FolderKanban className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                  当前游戏项目
                </span>
                <button
                  type="button"
                  onClick={() => onOpenGameModal('create')}
                  title="新建一个游戏项目并锁死所选风格包"
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-cyan-300 transition-colors hover:bg-cyan-500/15 hover:text-cyan-100"
                >
                  <Plus className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>新建</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => onOpenGameModal(gameCount > 0 ? 'manage' : 'create')}
                className={`group flex w-full cursor-pointer flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                  activeGame
                    ? 'border-slate-700/90 bg-[#111622] hover:border-cyan-400/50'
                    : 'border-dashed border-amber-500/45 bg-amber-500/8 hover:border-amber-400/70'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FolderKanban
                      className={`h-3.5 w-3.5 shrink-0 ${
                        activeGame ? 'text-cyan-300' : 'text-amber-300'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="truncate text-xs font-semibold text-white">
                      {activeGame
                        ? activeGame.name
                        : demoMode
                          ? '演示沙盒（无 Key）'
                          : '尚未创建项目'}
                    </span>
                  </div>
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500 group-hover:text-slate-200" aria-hidden="true" />
                </div>
                <div className="flex items-center gap-1 text-[10px] text-amber-200/90">
                  <Lock className="h-2.5 w-2.5 shrink-0 text-amber-300/85" aria-hidden="true" />
                  <span className="truncate">
                    {activeGameStylePack
                      ? `${activeGameStylePack.name} · ${
                          activeGameStylePack.fusion.artRoute === 'pixel' ? '像素' : '高清2D'
                        }`
                      : demoMode
                        ? '内置演示风格'
                        : '点此选风格并建项目'}
                  </span>
                </div>
              </button>
            </div>
          )}
        </div>

        {/* Middle: 6 Project Workshops (strictly scoped to the active Game Project) */}
        <div className={collapsed ? 'px-1.5 pt-2.5 pb-2' : 'px-2.5 pt-3 pb-2'}>
          {!collapsed && (
            <div className="mb-1.5 px-2 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
              项目工坊
            </div>
          )}
          <div
            ref={tablistRef}
            role="tablist"
            aria-label="项目工坊模块切换"
            aria-orientation="vertical"
            onKeyDown={handleKeyDown}
            className="flex flex-col gap-0.5"
          >
            {projectNavItems.map((item) => {
              const Icon = item.icon
              const selected = activeModule === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  data-tab-key={item.id}
                  aria-selected={selected}
                  aria-label={collapsed ? `${item.label}（${item.count}）` : undefined}
                  title={collapsed ? `${item.label} · ${item.subtitle}` : undefined}
                  tabIndex={selected || (isStyleLabActive && item.id === 'character') ? 0 : -1}
                  onClick={() => onModuleChange(item.id)}
                  className={`relative flex cursor-pointer items-center rounded-lg text-left transition-colors duration-150 before:pointer-events-none before:absolute before:inset-y-1.5 before:left-0 before:border-l-2 before:border-transparent ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-2.5 py-2'
                  } text-slate-400 hover:bg-slate-800/50 hover:text-slate-100 ${item.activeClass} ${item.indicatorClass}`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${selected ? item.iconClass : 'text-slate-400'}`}
                    aria-hidden="true"
                  />
                  {!collapsed && (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold leading-tight">
                          {item.label}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-slate-500">
                          {item.subtitle}
                        </div>
                      </div>
                      {item.count > 0 && (
                        <span className="shrink-0 rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] leading-none text-slate-300 tabular-nums">
                          {item.count}
                        </span>
                      )}
                    </>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* Bottom Docked Global Area: Independent Style Lab + Runtime Utilities */}
      <div className={`space-y-2 border-t border-slate-800/90 bg-[#080B12] ${collapsed ? 'p-2' : 'p-2.5'}`}>
        {!collapsed && (
          <div className="px-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
            全局风格与工具
          </div>
        )}

        {/* Independent Global Style Lab Entry */}
        <button
          type="button"
          aria-current={isStyleLabActive ? 'page' : undefined}
          aria-label={collapsed ? `风格实验室（${stylePackCount} 套风格包）` : undefined}
          title={collapsed ? '风格实验室 · 跨项目全局管理、继承与能力开放' : undefined}
          onClick={() => onModuleChange('style')}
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
                <div className="truncate text-xs font-semibold leading-tight">风格实验室</div>
                <div className="mt-0.5 truncate text-[10px] text-slate-400">
                  独立管理 · 继承 · 能力
                </div>
              </div>
              <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] leading-none text-amber-200 tabular-nums">
                {stylePackCount}
              </span>
            </>
          )}
        </button>
        {collapsed ? (
          <button
            type="button"
            onClick={() => onToggleDemoMode(!demoMode)}
            aria-label={demoMode ? '当前演示模式，点击切换 AI 实时' : '当前 AI 实时，点击切换演示模式'}
            title={demoMode ? '当前：演示模式（点此切 AI 实时）' : '当前：AI 实时（点此切演示）'}
            className={`flex w-full cursor-pointer items-center justify-center rounded-lg border py-2 text-[10px] font-bold ${
              demoMode
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
            }`}
          >
            {demoMode ? '演' : 'AI'}
          </button>
        ) : (
          <div
            role="group"
            aria-label="运行模式"
            className="grid grid-cols-2 gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={demoMode}
              onClick={() => onToggleDemoMode(true)}
              className={`cursor-pointer rounded-md py-1 font-medium transition-colors ${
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

        <div className={collapsed ? 'flex flex-col gap-1.5' : 'grid grid-cols-2 gap-1.5'}>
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
            title="打开通知中心：查看操作记录、耗时与报错"
            className={`relative flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
              unreadErrorCount > 0
                ? 'border-rose-500/50 bg-rose-500/12 text-rose-100 hover:bg-rose-500/20'
                : unreadNotificationCount > 0
                  ? 'border-cyan-500/45 bg-cyan-500/12 text-cyan-100 hover:bg-cyan-500/20'
                  : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700 hover:text-white'
            }`}
          >
            {isTaskRunning ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-cyan-300" aria-hidden="true" />
            ) : (
              <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            {!collapsed && <span>通知</span>}
            {unreadNotificationCount > 0 && (
              <span
                className={`rounded px-1 py-0.5 font-mono text-[9px] leading-none font-bold tabular-nums ${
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
            title={status?.configured ? '打开模型与工程目录设置' : '配置 Gemini API Key'}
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
        </div>

        {!collapsed && cost.estimatedUsd > 0 && (
          <div
            className="flex items-center justify-between rounded-md border border-slate-800/80 bg-[#090C12] px-2.5 py-1 font-mono text-[10px] text-slate-400 tabular-nums"
            title="本次会话预估 Gemini API 费用"
          >
            <span>本次预估</span>
            <span className="text-cyan-300">${cost.estimatedUsd.toFixed(3)}</span>
          </div>
        )}
      </div>
    </aside>
  )
})

export interface StudioTopBarProps {
  activeModule: StudioModule
  onModuleChange: (mod: StudioModule) => void
  /** Active Game Project & its permanently bound StylePack */
  activeGame: GameProject | null
  activeGameStylePack: StylePack | null
  onReturnToProject?: () => void
  // Character module
  activeStep: StudioStep
  onStepChange: (step: StudioStep) => void
  completedSteps: Record<StudioStep, boolean>
  activeProjectName: string
  activeProjectPreviewUrl?: string | null
  historyCount: number
  saveState: SaveIndicatorState
  lastSavedAt?: string | null
  onOpenLibrary: (initialTab?: 'library' | 'history') => void
  // Style Lab module
  activeStyleStep: StyleLabStep
  onStyleStepChange: (step: StyleLabStep) => void
  completedStyleSteps: Record<StyleLabStep, boolean>
  stylePacks: StylePackSummary[]
  activeStylePackId: string | null
  activeStylePackStatus: 'draft' | 'locked' | null
  onSelectStylePack: (id: string) => void
  onCreateNewStylePack: () => void
  // Modular module
  activeModularStep: ModularStep
  onModularStepChange: (step: ModularStep) => void
  completedModularSteps: Record<ModularStep, boolean>
  modularBodyCount: number
  modularPartCount: number
  // Scene module
  activeSceneStep: SceneStep
  onSceneStepChange: (step: SceneStep) => void
  completedSceneSteps: Record<SceneStep, boolean>
  scenes: SceneProjectSummary[]
  activeSceneId: string | null
  onSelectScene: (id: string) => void
  onCreateNewScene: () => void
  // Prop & Icon module
  activePropStep: PropStep
  onPropStepChange: (step: PropStep) => void
  completedPropSteps: Record<PropStep, boolean>
  propCount: number
  // UI Workshop module
  activeUiStep: UiStep
  onUiStepChange: (step: UiStep) => void
  completedUiSteps: Record<UiStep, boolean>
  uiAssetCount: number
  // Global Bundle Hub module (Phase 6)
  activeBundleStep: BundleStep
  onBundleStepChange: (step: BundleStep) => void
  completedBundleSteps: Record<BundleStep, boolean>
  bundleTotalAssets: number
  colorGradeEnabled: boolean
  /** Global two-tier quality preset: 1K Preview vs 2K Production */
  qualityTier?: StudioQualityTier
  onQualityTierChange?: (tier: StudioQualityTier) => void
}

/**
 * Slim, uncluttered single-row Top Context Bar (`h-14`).
 * Left = Active asset switcher & read-only locked style pill; Right = Active module's 3-step pipeline stepper.
 */
export const StudioTopBar = memo(function StudioTopBar({
  activeModule,
  onModuleChange,
  activeGame,
  activeGameStylePack,
  onReturnToProject,
  activeStep,
  onStepChange,
  completedSteps,
  activeProjectName,
  activeProjectPreviewUrl,
  historyCount,
  saveState,
  lastSavedAt,
  onOpenLibrary,
  activeStyleStep,
  onStyleStepChange,
  completedStyleSteps,
  stylePacks,
  activeStylePackId,
  activeStylePackStatus,
  onSelectStylePack,
  onCreateNewStylePack,
  activeModularStep,
  onModularStepChange,
  completedModularSteps,
  modularBodyCount,
  modularPartCount,
  activeSceneStep,
  onSceneStepChange,
  completedSceneSteps,
  scenes,
  activeSceneId,
  onSelectScene,
  onCreateNewScene,
  activePropStep,
  onPropStepChange,
  completedPropSteps,
  propCount,
  activeUiStep,
  onUiStepChange,
  completedUiSteps,
  uiAssetCount,
  activeBundleStep,
  onBundleStepChange,
  completedBundleSteps,
  bundleTotalAssets,
  colorGradeEnabled,
  qualityTier = 'preview_1k',
  onQualityTierChange,
}: StudioTopBarProps) {
  const lockedStylePill = activeGameStylePack ? (
    <button
      type="button"
      onClick={() => {
        onSelectStylePack(activeGameStylePack.id)
        onModuleChange('style')
      }}
      title={`本项目已锁定风格「${activeGameStylePack.name}」，点击去风格实验室查看或微调`}
      className="hidden cursor-pointer items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/18 2xl:inline-flex"
    >
      <Lock className="h-2.5 w-2.5 text-amber-300" aria-hidden="true" />
      <span className="max-w-[150px] truncate">{activeGameStylePack.name}</span>
      <span className="text-[10px] text-amber-300/75">
        · {activeGameStylePack.fusion.artRoute === 'pixel' ? '像素' : '高清2D'}
      </span>
    </button>
  ) : null

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0D111A]/95 backdrop-blur-md">
      <div className="mx-auto flex min-h-14 max-w-[1560px] flex-wrap items-center justify-between gap-3 px-4 py-2 lg:flex-nowrap lg:px-6 lg:py-0">
        {/* Left: Active Module Asset Context Switcher */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {activeModule === 'style' && (
            <>
              {activeGame && onReturnToProject && (
                <button
                  type="button"
                  onClick={onReturnToProject}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/12 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20"
                >
                  <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                  <span className="max-w-[140px] truncate">返回项目「{activeGame.name}」</span>
                </button>
              )}
              <label htmlFor="header-style-pack-select" className="text-[11px] font-medium text-slate-400">
                全局风格包
              </label>
              <select
                id="header-style-pack-select"
                value={activeStylePackId || ''}
                onChange={(e) => {
                  if (e.target.value) onSelectStylePack(e.target.value)
                }}
                className="max-w-[260px] cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs font-semibold text-slate-100 outline-none hover:border-slate-700 focus-visible:border-amber-400"
              >
                {stylePacks.length === 0 ? (
                  <option value="">（新建风格草稿）</option>
                ) : (
                  stylePacks.map((sp) => (
                    <option key={sp.id} value={sp.id}>
                      {sp.parentStylePackId ? '↳ ' : ''}
                      {sp.name}
                      {sp.parentStylePackName ? `（继承自 ${sp.parentStylePackName}）` : ''}
                      {sp.status === 'locked' ? ' · 正式' : ' · 草稿'}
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
                  {activeStylePackStatus === 'locked' ? '正式基准' : '草稿'}
                </span>
              )}
              <button
                type="button"
                onClick={onCreateNewStylePack}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-amber-400/50 hover:text-amber-200"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                <span>新建独立风格</span>
              </button>
            </>
          )}

          {activeModule === 'modular' && (
            <>
              <span className="inline-flex items-center rounded border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-violet-200 tabular-nums">
                {modularBodyCount} 个体模 · {modularPartCount} 件装备
              </span>
              {lockedStylePill}
            </>
          )}

          {activeModule === 'character' && (
            <>
              <button
                type="button"
                onClick={() => onOpenLibrary('library')}
                title={`切换或管理角色资产：${activeProjectName}`}
                className="flex min-w-0 max-w-[260px] cursor-pointer items-center gap-2 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1 text-left transition-colors hover:border-slate-700 hover:bg-slate-900"
              >
                {activeProjectPreviewUrl ? (
                  <img
                    src={activeProjectPreviewUrl}
                    alt=""
                    width={22}
                    height={22}
                    className="h-5.5 w-5.5 shrink-0 rounded border border-slate-700/80 object-contain pixel-crisp pixel-checker-sm"
                  />
                ) : (
                  <FolderKanban className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
                )}
                <span className="truncate text-xs font-semibold text-slate-100">
                  {activeProjectName}
                </span>
                <span className="flex shrink-0 items-center text-[10px]">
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
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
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

              {lockedStylePill}
            </>
          )}

          {activeModule === 'scene' && (
            <>
              <label htmlFor="header-scene-select" className="text-[11px] font-medium text-slate-400">
                当前场景
              </label>
              <select
                id="header-scene-select"
                value={activeSceneId || ''}
                onChange={(e) => {
                  if (e.target.value) onSelectScene(e.target.value)
                }}
                className="max-w-[230px] cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs font-semibold text-slate-100 outline-none hover:border-slate-700 focus-visible:border-emerald-400"
              >
                {scenes.length === 0 ? (
                  <option value="">（新建场景草稿）</option>
                ) : (
                  scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name} {sc.layerCount > 0 ? `· ${sc.layerCount}层` : ''}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                onClick={onCreateNewScene}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-700/80 bg-[#111622] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-emerald-400/50 hover:text-emerald-200"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                <span>新建场景</span>
              </button>
              {lockedStylePill}
            </>
          )}

          {activeModule === 'prop' && (
            <>
              <span className="inline-flex items-center rounded border border-rose-500/35 bg-rose-500/12 px-2.5 py-1 font-mono text-[11px] font-semibold text-rose-200 tabular-nums">
                {propCount} 个自建道具 · 打通 {modularPartCount} 件装备图标
              </span>
              {lockedStylePill}
            </>
          )}

          {activeModule === 'ui' && (
            <>
              <span className="inline-flex items-center rounded border border-sky-500/35 bg-sky-500/12 px-2.5 py-1 font-mono text-[11px] font-semibold text-sky-200 tabular-nums">
                {uiAssetCount} 个 UI 组件 · 9-Slice 就绪
              </span>
              {lockedStylePill}
            </>
          )}

          {activeModule === 'bundle' && (
            <>
              <span className="inline-flex items-center rounded border border-teal-500/35 bg-teal-500/12 px-2.5 py-1 font-mono text-[11px] font-semibold text-teal-200 tabular-nums">
                {bundleTotalAssets} 项跨品类资产
              </span>
              {colorGradeEnabled && (
                <span className="inline-flex items-center rounded border border-amber-500/35 bg-amber-500/12 px-2 py-1 text-[10px] font-semibold text-amber-200">
                  LUT 统一调色已启
                </span>
              )}
              {lockedStylePill}
            </>
          )}
        </div>

        {/* Right: Quality Tier Preset + Spacious Active-Module 3-Step Pipeline Stepper */}
        <div className="flex shrink-0 items-center gap-2">
          {onQualityTierChange && (
            <div
              role="group"
              aria-label="全局出图品质档位"
              className="inline-flex items-center rounded-lg border border-slate-800 bg-[#090C12] p-0.5 text-[11px]"
            >
              <button
                type="button"
                aria-pressed={qualityTier === 'preview_1k'}
                onClick={() => onQualityTierChange('preview_1k')}
                title="打样模式：全局默认 1K 生图 + 720p 视频，快速省钱试错"
                className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors ${
                  qualityTier === 'preview_1k'
                    ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Zap className="h-3 w-3" aria-hidden="true" />
                <span>1K 打样</span>
              </button>
              <button
                type="button"
                aria-pressed={qualityTier === 'production_2k'}
                onClick={() => onQualityTierChange('production_2k')}
                title="精出模式：全局默认 2K 生图 + 1080p 视频，武器/细节与宽幅攻击更清晰"
                className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 font-medium transition-colors ${
                  qualityTier === 'production_2k'
                    ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Gem className="h-3 w-3" aria-hidden="true" />
                <span>2K 精出</span>
              </button>
            </div>
          )}

        <nav
          aria-label={
            activeModule === 'style'
              ? '风格实验室步骤'
              : activeModule === 'modular'
                ? '体模与装扮步骤'
                : activeModule === 'scene'
                  ? '场景工坊步骤'
                  : activeModule === 'prop'
                    ? '道具与图标工坊步骤'
                    : activeModule === 'ui'
                      ? 'UI 工坊步骤'
                      : activeModule === 'bundle'
                        ? '整包总控台步骤'
                        : '角色制作流程步骤'
          }
          className="flex shrink-0 items-center gap-0.5 rounded-lg border border-slate-800 bg-[#090C12] p-1"
        >
          {activeModule === 'style' &&
            STYLE_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeStyleStep === step.id
              const isDone = completedStyleSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onStyleStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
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
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < STYLE_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'modular' &&
            MODULAR_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeModularStep === step.id
              const isDone = completedModularSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onModularStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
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
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < MODULAR_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'character' &&
            CHARACTER_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeStep === step.id
              const isDone = completedSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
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
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < CHARACTER_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'scene' &&
            SCENE_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeSceneStep === step.id
              const isDone = completedSceneSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onSceneStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-400/40'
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
                            ? 'bg-emerald-400 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < SCENE_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'prop' &&
            PROP_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activePropStep === step.id
              const isDone = completedPropSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onPropStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-rose-500/18 text-rose-100 ring-1 ring-rose-400/45'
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
                            ? 'bg-rose-400 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < PROP_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'ui' &&
            UI_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeUiStep === step.id
              const isDone = completedUiSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onUiStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-sky-500/18 text-sky-100 ring-1 ring-sky-400/45'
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
                            ? 'bg-sky-400 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < UI_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}

          {activeModule === 'bundle' &&
            BUNDLE_STEPS.map((step, idx) => {
              const Icon = step.icon
              const isActive = activeBundleStep === step.id
              const isDone = completedBundleSteps[step.id]
              return (
                <div key={step.id} className="flex items-center">
                  <button
                    type="button"
                    aria-current={isActive ? 'step' : undefined}
                    onClick={() => onBundleStepChange(step.id)}
                    className={`flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-teal-500/18 text-teal-100 ring-1 ring-teal-400/45'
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
                            ? 'bg-teal-400 text-slate-950'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isDone ? <Check className="h-2.5 w-2.5" /> : step.num}
                    </span>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{step.label}</span>
                  </button>
                  {idx < BUNDLE_STEPS.length - 1 && (
                    <div className="mx-1 h-px w-3 bg-slate-800" aria-hidden="true" />
                  )}
                </div>
              )
            })}
        </nav>
        </div>
      </div>
    </header>
  )
})
