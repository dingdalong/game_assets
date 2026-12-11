import { memo } from 'react'
import {
  Archive,
  ArrowLeft,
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
  Lock,
  PackageCheck,
  Palette,
  PersonStanding,
  Play,
  Plus,
  ScanSearch,
  Shirt,
  SlidersHorizontal,
  Wand2,
  Zap,
} from 'lucide-react'
import type {
  GameProject,
  SceneProjectSummary,
  StudioQualityTier,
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
