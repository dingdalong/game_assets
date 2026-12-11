import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react'
import { useDefaultLayout, usePanelRef, type LayoutStorage } from 'react-resizable-panels'
import { Button } from '@/components/ui/button'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { StepRail, type StepRailProps } from './StepRail'

export interface WorkshopShellProps<Id extends string = string> {
  /** Storage ID for remembering dragged panel widths (default: `'pf-workshop-shell-v1'`) */
  layoutId?: string
  /** Standard top pipeline bar props; rendered as `<StepRail />` */
  stepRailProps?: StepRailProps<Id>
  /** Custom top bar rendered instead of `<StepRail />` when provided */
  topBar?: ReactNode
  /** Left column (typically `<AssetList />`); omit to use a 2-column layout */
  assetList?: ReactNode
  /** Label shown on compact-screen toggle button for the left column (default: `'资产列表'`) */
  leftPanelLabel?: string
  /** Allow collapsing the left panel on desktop (default: `true`) */
  leftCollapsible?: boolean
  /** Default desktop width of the left column in px (default: `232`) */
  leftDefaultWidth?: number
  /** Right column (typically `<InspectorTabs />`); omit if no inspector is needed */
  inspector?: ReactNode
  /** Label shown on compact-screen toggle button for the right column (default: `'检视器'`) */
  rightPanelLabel?: string
  /** Allow collapsing the right panel on desktop (default: `true`) */
  rightCollapsible?: boolean
  /** Default desktop width of the right column in px (default: `336`) */
  rightDefaultWidth?: number
  /** Optional sub-toolbar pinned at the top of the center canvas pane */
  stageToolbar?: ReactNode
  /** Main center canvas / tool workspace */
  children: ReactNode
  /** Wrap center content in a vertical scroll container (default: `true`) */
  centerScrollable?: boolean
  /** Extra class names for the center content wrapper */
  centerClassName?: string
  className?: string
}

const COMPACT_MEDIA_QUERY = '(max-width: 1023px)'

const safeLocalStorage: LayoutStorage = {
  getItem(key) {
    try {
      return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null
    } catch {
      return null
    }
  },
  setItem(key, value) {
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(key, value)
    } catch {
      // Ignore private-mode / quota storage errors
    }
  },
}

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false
    }
    return window.matchMedia(COMPACT_MEDIA_QUERY).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mql = window.matchMedia(COMPACT_MEDIA_QUERY)
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches)
    setCompact(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return compact
}

export function WorkshopShell<Id extends string = string>({
  layoutId = 'pf-workshop-shell-v1',
  stepRailProps,
  topBar,
  assetList,
  leftPanelLabel = '资产列表',
  leftCollapsible = true,
  leftDefaultWidth = 232,
  inspector,
  rightPanelLabel = '检视器',
  rightCollapsible = true,
  rightDefaultWidth = 336,
  stageToolbar,
  children,
  centerScrollable = true,
  centerClassName,
  className,
}: WorkshopShellProps<Id>) {
  const isCompact = useCompactViewport()
  const [compactDrawer, setCompactDrawer] = useState<'left' | 'right' | null>(null)

  const hasLeft = assetList !== undefined && assetList !== null
  const hasRight = inspector !== undefined && inspector !== null

  const leftPanelRef = usePanelRef()
  const rightPanelRef = usePanelRef()
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(false)

  const panelIds = useMemo(() => {
    const ids: string[] = []
    if (hasLeft) ids.push('assets')
    ids.push('main')
    if (hasRight) ids.push('inspector')
    return ids
  }, [hasLeft, hasRight])

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: layoutId,
    storage: safeLocalStorage,
    panelIds,
  })

  // Close compact drawer automatically when switching back to desktop layout
  useEffect(() => {
    if (!isCompact && compactDrawer !== null) {
      setCompactDrawer(null)
    }
  }, [isCompact, compactDrawer])

  // Escape key closes compact slide-over drawers
  useEffect(() => {
    if (!compactDrawer) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCompactDrawer(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [compactDrawer])

  const toggleLeftPanel = () => {
    if (isCompact) {
      setCompactDrawer((cur) => (cur === 'left' ? null : 'left'))
      return
    }
    const panel = leftPanelRef.current
    if (!panel) return
    if (panel.isCollapsed()) {
      panel.expand()
    } else {
      panel.collapse()
    }
  }

  const toggleRightPanel = () => {
    if (isCompact) {
      setCompactDrawer((cur) => (cur === 'right' ? null : 'right'))
      return
    }
    const panel = rightPanelRef.current
    if (!panel) return
    if (panel.isCollapsed()) {
      panel.expand()
    } else {
      panel.collapse()
    }
  }

  const leftToggleButton =
    hasLeft && (isCompact || leftCollapsible) ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={toggleLeftPanel}
            aria-label={
              isCompact
                ? `${compactDrawer === 'left' ? '关闭' : '打开'}${leftPanelLabel}`
                : `${leftCollapsed ? '展开' : '收起'}${leftPanelLabel}`
            }
            className={cn(
              'text-slate-400 hover:text-white',
              ((isCompact && compactDrawer === 'left') || (!isCompact && !leftCollapsed)) &&
                'text-slate-200'
            )}
          >
            {isCompact ? (
              <PanelLeftOpen className="size-3.5" aria-hidden="true" />
            ) : leftCollapsed ? (
              <PanelLeftOpen className="size-3.5" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {isCompact
            ? `切换${leftPanelLabel}`
            : leftCollapsed
              ? `展开${leftPanelLabel}`
              : `收起${leftPanelLabel}`}
        </TooltipContent>
      </Tooltip>
    ) : null

  const rightToggleButton =
    hasRight && (isCompact || rightCollapsible) ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={toggleRightPanel}
            aria-label={
              isCompact
                ? `${compactDrawer === 'right' ? '关闭' : '打开'}${rightPanelLabel}`
                : `${rightCollapsed ? '展开' : '收起'}${rightPanelLabel}`
            }
            className={cn(
              'text-slate-400 hover:text-white',
              ((isCompact && compactDrawer === 'right') || (!isCompact && !rightCollapsed)) &&
                'text-slate-200'
            )}
          >
            {isCompact ? (
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
            ) : rightCollapsed ? (
              <PanelRightOpen className="size-3.5" aria-hidden="true" />
            ) : (
              <PanelRightClose className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {isCompact
            ? `切换${rightPanelLabel}`
            : rightCollapsed
              ? `展开${rightPanelLabel}`
              : `收起${rightPanelLabel}`}
        </TooltipContent>
      </Tooltip>
    ) : null

  const renderTopBar = () => {
    if (topBar !== undefined) return topBar
    if (!stepRailProps) return null
    return (
      <StepRail
        {...stepRailProps}
        leftSlot={
          leftToggleButton || stepRailProps.leftSlot ? (
            <>
              {leftToggleButton}
              {stepRailProps.leftSlot}
            </>
          ) : undefined
        }
        rightTrailingSlot={
          stepRailProps.rightTrailingSlot || rightToggleButton ? (
            <>
              {stepRailProps.rightTrailingSlot}
              {rightToggleButton}
            </>
          ) : undefined
        }
      />
    )
  }

  const centerStage = (
    <main
      id="studio-main"
      className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0B0E14]"
    >
      {stageToolbar && (
        <div className="shrink-0 border-b border-slate-800/80 bg-[#0D111A]/90 px-3 py-1.5">
          {stageToolbar}
        </div>
      )}
      <div
        className={cn(
          'min-h-0 min-w-0 flex-1',
          centerScrollable ? 'studio-scroll overflow-y-auto' : 'flex flex-col overflow-hidden',
          centerClassName
        )}
      >
        {children}
      </div>
    </main>
  )

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-[#0B0E14] text-slate-100',
        className
      )}
    >
      {renderTopBar()}

      {isCompact ? (
        /* Small / Medium screen graceful fallback: full-width canvas + slide-over drawers */
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {(hasLeft || hasRight) && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0C1019] px-3 py-1.5">
              {hasLeft ? (
                <Button
                  type="button"
                  variant={compactDrawer === 'left' ? 'secondary' : 'outline'}
                  size="xs"
                  onClick={() => setCompactDrawer((cur) => (cur === 'left' ? null : 'left'))}
                >
                  <PanelLeftOpen className="size-3.5" aria-hidden="true" />
                  <span>{leftPanelLabel}</span>
                </Button>
              ) : (
                <span />
              )}

              {hasRight && (
                <Button
                  type="button"
                  variant={compactDrawer === 'right' ? 'secondary' : 'outline'}
                  size="xs"
                  onClick={() => setCompactDrawer((cur) => (cur === 'right' ? null : 'right'))}
                >
                  <PanelRightOpen className="size-3.5" aria-hidden="true" />
                  <span>{rightPanelLabel}</span>
                </Button>
              )}
            </div>
          )}

          {centerStage}

          {compactDrawer && (
            <div
              className="absolute inset-0 z-30 flex bg-slate-950/65 backdrop-blur-[1px]"
              onClick={(e) => {
                if (e.target === e.currentTarget) setCompactDrawer(null)
              }}
            >
              {compactDrawer === 'left' && hasLeft && (
                <div className="flex h-full w-[min(18rem,85vw)] flex-col border-r border-slate-700/80 bg-[#0C1019] shadow-2xl">
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-3 py-2">
                    <span className="text-xs font-semibold text-slate-200">{leftPanelLabel}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`关闭${leftPanelLabel}`}
                      onClick={() => setCompactDrawer(null)}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden">{assetList}</div>
                </div>
              )}

              {compactDrawer === 'right' && hasRight && (
                <div className="ml-auto flex h-full w-[min(22rem,90vw)] flex-col border-l border-slate-700/80 bg-[#111622] shadow-2xl">
                  <div className="flex shrink-0 items-center justify-between border-b border-slate-800 px-3 py-2">
                    <span className="text-xs font-semibold text-slate-200">{rightPanelLabel}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`关闭${rightPanelLabel}`}
                      onClick={() => setCompactDrawer(null)}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden">{inspector}</div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : !hasLeft && !hasRight ? (
        centerStage
      ) : (
        /* Desktop 3-column resizable workbench */
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          {hasLeft && leftCollapsed && (
            <div className="flex h-full w-9 shrink-0 flex-col items-center border-r border-slate-800/90 bg-[#0C1019] py-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`展开${leftPanelLabel}`}
                    onClick={() => leftPanelRef.current?.expand()}
                    className="text-slate-400 hover:text-white"
                  >
                    <PanelLeftOpen className="size-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">展开{leftPanelLabel}</TooltipContent>
              </Tooltip>
            </div>
          )}

          <ResizablePanelGroup
            orientation="horizontal"
            defaultLayout={defaultLayout}
            onLayoutChanged={onLayoutChanged}
            className="min-h-0 min-w-0 flex-1"
          >
            {hasLeft && (
              <>
                <ResizablePanel
                  id="assets"
                  panelRef={leftPanelRef}
                  defaultSize={leftDefaultWidth}
                  minSize={188}
                  maxSize="30%"
                  collapsible={leftCollapsible}
                  collapsedSize={0}
                  groupResizeBehavior="preserve-pixel-size"
                  onResize={(size) => {
                    setLeftCollapsed(size.inPixels < 12)
                  }}
                  className="min-h-0 overflow-hidden"
                >
                  {assetList}
                </ResizablePanel>
                <ResizableHandle />
              </>
            )}

            <ResizablePanel
              id="main"
              minSize={320}
              groupResizeBehavior="preserve-relative-size"
              className="min-h-0 min-w-0 overflow-hidden"
            >
              {centerStage}
            </ResizablePanel>

            {hasRight && (
              <>
                <ResizableHandle />
                <ResizablePanel
                  id="inspector"
                  panelRef={rightPanelRef}
                  defaultSize={rightDefaultWidth}
                  minSize={268}
                  maxSize="42%"
                  collapsible={rightCollapsible}
                  collapsedSize={0}
                  groupResizeBehavior="preserve-pixel-size"
                  onResize={(size) => {
                    setRightCollapsed(size.inPixels < 12)
                  }}
                  className="min-h-0 overflow-hidden"
                >
                  {inspector}
                </ResizablePanel>
              </>
            )}
          </ResizablePanelGroup>

          {hasRight && rightCollapsed && (
            <div className="flex h-full w-9 shrink-0 flex-col items-center border-l border-slate-800/90 bg-[#0D111A] py-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`展开${rightPanelLabel}`}
                    onClick={() => rightPanelRef.current?.expand()}
                    className="text-slate-400 hover:text-white"
                  >
                    <PanelRightOpen className="size-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="left">展开{rightPanelLabel}</TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
