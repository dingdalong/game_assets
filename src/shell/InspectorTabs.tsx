import type { ReactNode } from 'react'
import { Download, History, Settings2, SlidersHorizontal } from 'lucide-react'
import { useInRouterContext, useSearchParams } from 'react-router'
import { usePrefsStore, type InspectorTabId } from '@/app/prefsStore'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type { InspectorTabId }

export interface InspectorTabMeta {
  label?: string
  badge?: string | number
  disabled?: boolean
  disabledReason?: string
  hidden?: boolean
}

export interface InspectorTabsProps {
  /** Content for the 「参数」 tab */
  paramsContent?: ReactNode
  /** Content for the 「后期」 tab */
  postContent?: ReactNode
  /** Content for the 「版本」 tab */
  versionsContent?: ReactNode
  /** Content for the 「导出」 tab */
  exportContent?: ReactNode
  /** Optional per-tab overrides (custom labels, counts/badges, disabled states, hidden) */
  tabsMeta?: Partial<Record<InspectorTabId, InspectorTabMeta>>
  /** Controlled active tab (takes precedence over `?tab=` and `prefsStore.inspectorTab`) */
  value?: InspectorTabId
  /** Invoked whenever the active tab changes */
  onValueChange?: (tab: InspectorTabId) => void
  /**
   * When uncontrolled, read & update `?tab=` query param alongside `prefsStore.inspectorTab`.
   * Defaults to `true`.
   */
  syncUrlParam?: boolean
  /** URL query parameter name used when `syncUrlParam` is true (default: `'tab'`) */
  urlParamKey?: string
  /** Optional header rendered above the tab strip */
  header?: ReactNode
  /** Optional footer pinned below the scroll area (e.g. draft auto-save status) */
  footer?: ReactNode
  /** Optional padding/layout class inside each tab's ScrollArea */
  contentClassName?: string
  className?: string
}

interface DefaultTabSpec {
  id: InspectorTabId
  label: string
  icon: typeof Settings2
  emptyText: string
}

const DEFAULT_TAB_SPECS: readonly DefaultTabSpec[] = [
  { id: 'params', label: '参数', icon: Settings2, emptyText: '当前步骤暂无参数配置' },
  { id: 'post', label: '后期', icon: SlidersHorizontal, emptyText: '暂无后期处理参数' },
  { id: 'versions', label: '版本', icon: History, emptyText: '暂无历史版本记录' },
  { id: 'export', label: '导出', icon: Download, emptyText: '生成资产后可在此导出' },
] as const

const VALID_TAB_IDS = new Set<string>(['params', 'post', 'versions', 'export'])

function isInspectorTabId(value: string | null | undefined): value is InspectorTabId {
  return Boolean(value && VALID_TAB_IDS.has(value))
}

interface InspectorTabsViewProps
  extends Omit<InspectorTabsProps, 'value' | 'onValueChange' | 'syncUrlParam' | 'urlParamKey'> {
  activeTab: InspectorTabId
  onSelectTab: (tab: InspectorTabId) => void
}

function InspectorTabsView({
  paramsContent,
  postContent,
  versionsContent,
  exportContent,
  tabsMeta,
  activeTab,
  onSelectTab,
  header,
  footer,
  contentClassName,
  className,
}: InspectorTabsViewProps) {
  const contentByTab: Record<InspectorTabId, ReactNode> = {
    params: paramsContent,
    post: postContent,
    versions: versionsContent,
    export: exportContent,
  }

  const visibleTabs = DEFAULT_TAB_SPECS.filter((spec) => !tabsMeta?.[spec.id]?.hidden)

  // Fall back to first visible & enabled tab if requested tab is hidden or disabled
  const resolvedTab: InspectorTabId = (() => {
    const requested = visibleTabs.find((t) => t.id === activeTab)
    if (requested && !tabsMeta?.[requested.id]?.disabled) {
      return requested.id
    }
    const firstEnabled = visibleTabs.find((t) => !tabsMeta?.[t.id]?.disabled)
    return firstEnabled?.id ?? visibleTabs[0]?.id ?? 'params'
  })()

  return (
    <aside
      aria-label="属性与工具检视器"
      className={cn(
        'flex h-full min-h-0 flex-col bg-[#111622] text-slate-100',
        className
      )}
    >
      {header && (
        <div className="shrink-0 border-b border-slate-800/80 bg-[#0D111A] px-3 py-2">
          {header}
        </div>
      )}

      <Tabs
        value={resolvedTab}
        onValueChange={(next) => {
          if (isInspectorTabId(next)) onSelectTab(next)
        }}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="shrink-0 border-b border-slate-800/80 bg-[#0D111A] px-2.5 py-2">
          <TabsList
            className={cn(
              'grid h-8 w-full bg-[#090C13] p-0.5',
              visibleTabs.length === 4 && 'grid-cols-4',
              visibleTabs.length === 3 && 'grid-cols-3',
              visibleTabs.length === 2 && 'grid-cols-2',
              visibleTabs.length === 1 && 'grid-cols-1'
            )}
          >
            {visibleTabs.map((spec) => {
              const Icon = spec.icon
              const meta = tabsMeta?.[spec.id]
              const label = meta?.label ?? spec.label
              const disabled = Boolean(meta?.disabled)
              const hasBadge =
                meta?.badge !== undefined && meta?.badge !== null && meta?.badge !== ''

              const trigger = (
                <TabsTrigger
                  key={spec.id}
                  value={spec.id}
                  disabled={disabled}
                  className="h-full gap-1 px-1.5 text-[11px] data-[state=active]:border-cyan-400/35 data-[state=active]:bg-cyan-500/14 data-[state=active]:text-cyan-100"
                >
                  <Icon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                  {hasBadge && (
                    <span className="shrink-0 rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[9px] leading-tight text-slate-300 tabular-nums">
                      {meta?.badge}
                    </span>
                  )}
                </TabsTrigger>
              )

              if (disabled && meta?.disabledReason) {
                return (
                  <Tooltip key={spec.id}>
                    <TooltipTrigger asChild>
                      <span tabIndex={0} className="inline-flex h-full w-full cursor-not-allowed">
                        <span className="pointer-events-none flex h-full w-full">{trigger}</span>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">{meta.disabledReason}</TooltipContent>
                  </Tooltip>
                )
              }

              return trigger
            })}
          </TabsList>
        </div>

        {visibleTabs.map((spec) => {
          const content = contentByTab[spec.id]
          return (
            <TabsContent
              key={spec.id}
              value={spec.id}
              className="mt-0 flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden"
            >
              <ScrollArea className="h-full min-h-0 flex-1">
                <div className={cn('space-y-4 p-3.5', contentClassName)}>
                  {content !== undefined && content !== null ? (
                    content
                  ) : (
                    <div className="py-10 text-center text-xs text-slate-500">
                      {spec.emptyText}
                    </div>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>
          )
        })}
      </Tabs>

      {footer && (
        <div className="shrink-0 border-t border-slate-800/80 bg-[#0D111A] px-3 py-2 text-[11px] text-slate-400">
          {footer}
        </div>
      )}
    </aside>
  )
}

function InspectorTabsWithRouterSync({
  urlParamKey = 'tab',
  onValueChange,
  ...rest
}: InspectorTabsProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const storedTab = usePrefsStore((s) => s.inspectorTab)
  const setStoredTab = usePrefsStore((s) => s.setInspectorTab)

  const urlTabRaw = searchParams.get(urlParamKey)
  const activeTab: InspectorTabId = isInspectorTabId(urlTabRaw) ? urlTabRaw : storedTab

  const handleSelectTab = (next: InspectorTabId) => {
    setStoredTab(next)
    setSearchParams(
      (prev) => {
        const updated = new URLSearchParams(prev)
        updated.set(urlParamKey, next)
        return updated
      },
      { replace: true }
    )
    onValueChange?.(next)
  }

  return <InspectorTabsView {...rest} activeTab={activeTab} onSelectTab={handleSelectTab} />
}

export function InspectorTabs({
  value,
  onValueChange,
  syncUrlParam = true,
  urlParamKey = 'tab',
  ...rest
}: InspectorTabsProps) {
  const inRouter = useInRouterContext()
  const storedTab = usePrefsStore((s) => s.inspectorTab)
  const setStoredTab = usePrefsStore((s) => s.setInspectorTab)

  if (value === undefined && syncUrlParam && inRouter) {
    return (
      <InspectorTabsWithRouterSync
        {...rest}
        urlParamKey={urlParamKey}
        onValueChange={onValueChange}
      />
    )
  }

  const activeTab = value ?? storedTab
  const handleSelectTab = (next: InspectorTabId) => {
    setStoredTab(next)
    onValueChange?.(next)
  }

  return <InspectorTabsView {...rest} activeTab={activeTab} onSelectTab={handleSelectTab} />
}
