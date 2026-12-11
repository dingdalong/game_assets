import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  Code2,
  Download,
  FileCode2,
  FileImage,
  FileJson,
  Film,
  FolderSync,
  Loader2,
  Sparkles,
} from 'lucide-react'
import type { SyncExportConfig, SyncExportPreset, SyncExportResult } from '@shared/types'
import { trpc, useTRPC } from '@/app/trpc'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export type ExportIconKind =
  | 'zip'
  | 'png'
  | 'godot'
  | 'json'
  | 'gif'
  | 'svg'
  | 'shader'
  | 'file'

export interface ExportActionItem {
  id: string
  label: string
  description?: string
  icon?: ExportIconKind | ReactNode
  badge?: string
  disabled?: boolean
  disabledReason?: string
  onExport: () => void | Promise<void>
}

export interface ExportPanelProps {
  /** Optional preview header rendered above export actions (e.g. sprite sheet mini canvas) */
  previewSlot?: ReactNode
  /** Prominent full-width primary export CTA (e.g. 「下载完整资源包 (.ZIP)」) */
  primaryAction?: ExportActionItem
  /** Configurable list of individual format downloads (PNG / Godot .tres / Atlas JSON / GIF / etc.) */
  actions?: readonly ExportActionItem[]
  /** Section title for individual format actions (default: '单项格式下载') */
  actionsTitle?: string
  /** Optional extra controls rendered below format actions (e.g. GIF direction picker) */
  extraControls?: ReactNode
  /**
   * Single-path 「同步到本地引擎目录」 execution handler.
   * When provided, renders the unified sync export section backed by `studioConfig.defaultSyncExport`.
   */
  onSyncToDisk?: (config: SyncExportConfig) => Promise<SyncExportResult | null | void>
  /** Optional explicit sync config (when omitted, automatically reads `studioConfig.defaultSyncExport` via tRPC) */
  syncConfig?: SyncExportConfig
  /** Optional explicit save callback (when omitted, persists to `studioConfig.defaultSyncExport` via tRPC) */
  onSaveSyncConfig?: (next: SyncExportConfig) => Promise<void>
  /** Subfolder preview slug when `createSubfolder` is enabled (e.g. character slug) */
  subfolderSlug?: string
  /** Optional controlled last sync result */
  lastSyncResult?: SyncExportResult | null
  /** Hide the preset toggle (`Godot / Unity / 全格式`) for workshops with fixed sync formats */
  hideSyncPresetSelector?: boolean
  /** Hide the entire local sync section */
  hideSyncSection?: boolean
  /** Disable local sync execution (e.g. demo mode or asset not ready) */
  syncDisabled?: boolean
  syncDisabledReason?: string
  className?: string
}

const DEFAULT_SYNC_CONFIG: SyncExportConfig = {
  targetDir: '',
  preset: 'godot4',
  createSubfolder: true,
}

const SYNC_PRESETS: readonly { id: SyncExportPreset; label: string }[] = [
  { id: 'godot4', label: 'Godot 4' },
  { id: 'unity_phaser', label: 'Unity / Phaser' },
  { id: 'all', label: '全格式' },
] as const

function renderExportIcon(icon?: ExportIconKind | ReactNode, spinning = false): ReactNode {
  if (spinning) {
    return <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
  }
  if (icon && typeof icon !== 'string') return icon
  switch (icon) {
    case 'zip':
      return <Archive className="size-4 shrink-0" aria-hidden="true" />
    case 'png':
      return <FileImage className="size-4 shrink-0 text-cyan-400" aria-hidden="true" />
    case 'godot':
      return <Code2 className="size-4 shrink-0 text-cyan-400" aria-hidden="true" />
    case 'json':
      return <FileJson className="size-4 shrink-0 text-emerald-400" aria-hidden="true" />
    case 'gif':
      return <Film className="size-4 shrink-0 text-violet-400" aria-hidden="true" />
    case 'svg':
      return <FileCode2 className="size-4 shrink-0 text-sky-400" aria-hidden="true" />
    case 'shader':
      return <Sparkles className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
    default:
      return <Download className="size-4 shrink-0 text-cyan-400" aria-hidden="true" />
  }
}

interface SyncExportSectionProps {
  config: SyncExportConfig
  onSaveConfig: (next: SyncExportConfig) => Promise<void>
  onSyncToDisk: (config: SyncExportConfig) => Promise<SyncExportResult | null | void>
  subfolderSlug?: string
  lastSyncResult?: SyncExportResult | null
  hideSyncPresetSelector?: boolean
  disabled?: boolean
  disabledReason?: string
  busyExportId: string | null
  onBusyChange: (id: string | null) => void
}

function SyncExportSection({
  config,
  onSaveConfig,
  onSyncToDisk,
  subfolderSlug,
  lastSyncResult: externalSyncResult,
  hideSyncPresetSelector = false,
  disabled = false,
  disabledReason,
  busyExportId,
  onBusyChange,
}: SyncExportSectionProps) {
  const [editingDir, setEditingDir] = useState(false)
  const [dirInput, setDirInput] = useState(config.targetDir)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [localSyncResult, setLocalSyncResult] = useState<SyncExportResult | null>(null)

  useEffect(() => {
    setDirInput(config.targetDir)
  }, [config.targetDir])

  const effectiveResult = externalSyncResult ?? localSyncResult
  const isSyncing = busyExportId === 'sync'
  const isAnyBusy = Boolean(busyExportId)

  const handleSavePatch = async (patch: Partial<SyncExportConfig>) => {
    setSyncError(null)
    try {
      await onSaveConfig({ ...config, ...patch })
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleSync = async () => {
    if (disabled || isAnyBusy) return
    setSyncError(null)
    const dir = (editingDir || !config.targetDir ? dirInput : config.targetDir).trim()
    if (!dir) {
      setEditingDir(true)
      setDirInput(config.targetDir)
      setSyncError('请先填写本机游戏工程目标目录路径')
      return
    }

    onBusyChange('sync')
    try {
      const nextCfg: SyncExportConfig = { ...config, targetDir: dir }
      if (dir !== config.targetDir) {
        await onSaveConfig(nextCfg)
      }
      setEditingDir(false)
      const res = await onSyncToDisk(nextCfg)
      if (res) setLocalSyncResult(res)
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err))
    } finally {
      onBusyChange(null)
    }
  }

  const displayTargetPath = config.targetDir
    ? `${config.targetDir}${config.createSubfolder && subfolderSlug ? `/${subfolderSlug}` : ''}`
    : ''

  return (
    <div className="min-w-0 w-full space-y-2.5 border-t border-slate-800/80 pt-3.5">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-200">
          <FolderSync className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
          <span className="truncate">同步到本地引擎目录</span>
        </span>

        {!hideSyncPresetSelector && (
          <div
            role="radiogroup"
            aria-label="同步导出格式预设"
            className="inline-flex max-w-full flex-wrap items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[10px]"
          >
            {SYNC_PRESETS.map((p) => {
              const active = config.preset === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled || isAnyBusy}
                  onClick={() => void handleSavePatch({ preset: p.id })}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
                    active
                      ? 'bg-emerald-500/20 text-emerald-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {editingDir || !config.targetDir ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Input
            type="text"
            name="syncTargetDir"
            autoComplete="off"
            spellCheck={false}
            aria-label="本地游戏工程导出目录路径"
            value={dirInput}
            disabled={disabled || isAnyBusy}
            onChange={(e) => setDirInput(e.target.value)}
            placeholder="/Users/用户名/my_game/assets/sprites"
            className="h-8 min-w-[140px] flex-1 border-slate-700 bg-[#0D111A] px-2.5 font-mono text-[11px] text-slate-100 placeholder:text-slate-500"
          />
          <Button
            type="button"
            size="xs"
            disabled={disabled || isAnyBusy || !dirInput.trim()}
            onClick={() => void handleSync()}
            className="h-8 shrink-0 bg-emerald-500 px-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
          >
            {isSyncing && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
            <span>{isSyncing ? '同步中…' : '保存并同步'}</span>
          </Button>
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || isAnyBusy}
            onClick={() => {
              setDirInput(config.targetDir)
              setEditingDir(true)
            }}
            title={`点击修改目录：${displayTargetPath}`}
            className="min-w-0 flex-1 cursor-pointer truncate rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-left font-mono text-[11px] text-slate-300 transition-colors hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {displayTargetPath}
          </button>

          {disabled && disabledReason ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="inline-flex shrink-0 cursor-not-allowed">
                  <Button
                    type="button"
                    size="xs"
                    disabled
                    className="pointer-events-none h-8 shrink-0 bg-emerald-500 px-2.5 text-xs font-semibold text-slate-950"
                  >
                    <FolderSync className="size-3.5" aria-hidden="true" />
                    <span>立即同步</span>
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top">{disabledReason}</TooltipContent>
            </Tooltip>
          ) : (
            <Button
              type="button"
              size="xs"
              disabled={disabled || isAnyBusy}
              onClick={() => void handleSync()}
              className="h-8 shrink-0 bg-emerald-500 px-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
            >
              {isSyncing ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FolderSync className="size-3.5" aria-hidden="true" />
              )}
              <span>{isSyncing ? '同步中…' : '立即同步'}</span>
            </Button>
          )}
        </div>
      )}

      <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-slate-400">
        <label
          htmlFor="pf-export-subfolder"
          className="min-w-0 flex-1 cursor-pointer break-words select-none"
        >
          按资产自动建子目录{subfolderSlug ? ` (${subfolderSlug}/)` : ''}
        </label>
        <Switch
          id="pf-export-subfolder"
          checked={config.createSubfolder}
          disabled={disabled || isAnyBusy}
          onCheckedChange={(checked) => void handleSavePatch({ createSubfolder: checked })}
        />
      </div>

      <div aria-live="polite" className="min-h-0 min-w-0">
        {disabled && disabledReason && !syncError && (
          <p className="text-[11px] leading-relaxed text-slate-500 [overflow-wrap:anywhere]">
            {disabledReason}
          </p>
        )}
        {syncError && (
          <p className="text-[11px] text-rose-300 [overflow-wrap:anywhere]">{syncError}</p>
        )}
        {effectiveResult && !syncError && (
          <p
            className="text-[11px] text-emerald-300 [overflow-wrap:anywhere]"
            title={`已写入 ${effectiveResult.writtenFiles.length} 个文件至 ${effectiveResult.outputDir}`}
          >
            已写入 {effectiveResult.writtenFiles.length} 个文件至 {effectiveResult.outputDir}
          </p>
        )}
      </div>
    </div>
  )
}

function StudioBackedSyncExportSection(
  props: Omit<SyncExportSectionProps, 'config' | 'onSaveConfig'> & {
    onSaveSyncConfig?: (next: SyncExportConfig) => Promise<void>
  }
) {
  const trpcApi = useTRPC()
  const queryClient = useQueryClient()
  const studioConfigQuery = useQuery(trpcApi.system.getStudioConfig.queryOptions())
  const updateStudioConfigMutation = useMutation(
    trpcApi.system.updateStudioConfig.mutationOptions()
  )

  const config: SyncExportConfig =
    studioConfigQuery.data?.defaultSyncExport ?? DEFAULT_SYNC_CONFIG

  const handleSaveConfig = async (next: SyncExportConfig) => {
    if (props.onSaveSyncConfig) {
      await props.onSaveSyncConfig(next)
      return
    }
    const updated = await updateStudioConfigMutation.mutateAsync({
      defaultSyncExport: next,
    })
    queryClient.setQueryData(trpc.system.getStudioConfig.queryKey(), updated)
  }

  return (
    <SyncExportSection
      {...props}
      config={config}
      onSaveConfig={handleSaveConfig}
    />
  )
}

export function ExportPanel({
  previewSlot,
  primaryAction,
  actions = [],
  actionsTitle = '单项格式下载',
  extraControls,
  onSyncToDisk,
  syncConfig,
  onSaveSyncConfig,
  subfolderSlug,
  lastSyncResult,
  hideSyncPresetSelector = false,
  hideSyncSection = false,
  syncDisabled = false,
  syncDisabledReason,
  className,
}: ExportPanelProps) {
  const [busyExportId, setBusyExportId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const runAction = async (item: ExportActionItem) => {
    if (busyExportId || item.disabled) return
    setActionError(null)
    setBusyExportId(item.id)
    try {
      await item.onExport()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyExportId(null)
    }
  }

  const renderPrimaryAction = () => {
    if (!primaryAction) return null
    const isBusy = busyExportId === primaryAction.id
    const isDisabled = Boolean(busyExportId) || Boolean(primaryAction.disabled)

    const button = (
      <button
        type="button"
        disabled={isDisabled}
        onClick={() => void runAction(primaryAction)}
        className={cn(
          'flex w-full min-w-0 cursor-pointer items-center justify-between gap-2.5 rounded-lg bg-cyan-400 px-3 py-2.5 text-left text-slate-950 transition-colors hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-55',
          isDisabled && primaryAction.disabledReason && 'pointer-events-none'
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {renderExportIcon(primaryAction.icon ?? 'zip', isBusy)}
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-bold">
              {isBusy ? '正在导出…' : primaryAction.label}
            </div>
            {primaryAction.description && (
              <div className="mt-0.5 break-words text-[11px] leading-snug font-medium text-slate-900/80">
                {primaryAction.description}
              </div>
            )}
          </div>
        </div>
        <Download className="size-4 shrink-0" aria-hidden="true" />
      </button>
    )

    if (isDisabled && primaryAction.disabledReason) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="inline-flex w-full cursor-not-allowed">
              {button}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{primaryAction.disabledReason}</TooltipContent>
        </Tooltip>
      )
    }

    return button
  }

  return (
    <div className={cn('@container min-w-0 w-full space-y-4', className)}>
      {previewSlot}

      {renderPrimaryAction()}

      {actions.length > 0 && (
        <div className={cn('min-w-0 space-y-2', primaryAction && 'border-t border-slate-800/80 pt-3.5')}>
          <div className="text-xs font-semibold text-slate-300">{actionsTitle}</div>
          <div className="grid min-w-0 grid-cols-1 gap-1.5 @[340px]:grid-cols-2">
            {actions.map((item) => {
              const isBusy = busyExportId === item.id
              const isDisabled = Boolean(busyExportId) || Boolean(item.disabled)

              const btn = (
                <button
                  key={item.id}
                  type="button"
                  disabled={isDisabled}
                  onClick={() => void runAction(item)}
                  className={cn(
                    'flex min-w-0 w-full cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-2 text-left text-xs text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50',
                    isDisabled && item.disabledReason && 'pointer-events-none'
                  )}
                >
                  {renderExportIcon(item.icon, isBusy)}
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium">{item.label}</span>
                      {item.badge && (
                        <span className="shrink-0 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-300">
                          {item.badge}
                        </span>
                      )}
                    </div>
                    {item.description && (
                      <div
                        title={item.description}
                        className="truncate text-[10px] text-slate-400"
                      >
                        {item.description}
                      </div>
                    )}
                  </div>
                </button>
              )

              if (isDisabled && item.disabledReason) {
                return (
                  <Tooltip key={item.id}>
                    <TooltipTrigger asChild>
                      <span tabIndex={0} className="inline-flex w-full cursor-not-allowed">
                        {btn}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top">{item.disabledReason}</TooltipContent>
                  </Tooltip>
                )
              }

              return btn
            })}
          </div>
        </div>
      )}

      {extraControls && (
        <div className="border-t border-slate-800/80 pt-3">{extraControls}</div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200 [overflow-wrap:anywhere]"
        >
          {actionError}
        </div>
      )}

      {!hideSyncSection &&
        onSyncToDisk &&
        (syncConfig !== undefined ? (
          <SyncExportSection
            config={syncConfig}
            onSaveConfig={onSaveSyncConfig ?? (async () => {})}
            onSyncToDisk={onSyncToDisk}
            subfolderSlug={subfolderSlug}
            lastSyncResult={lastSyncResult}
            hideSyncPresetSelector={hideSyncPresetSelector}
            disabled={syncDisabled}
            disabledReason={syncDisabledReason}
            busyExportId={busyExportId}
            onBusyChange={setBusyExportId}
          />
        ) : (
          <StudioBackedSyncExportSection
            onSaveSyncConfig={onSaveSyncConfig}
            onSyncToDisk={onSyncToDisk}
            subfolderSlug={subfolderSlug}
            lastSyncResult={lastSyncResult}
            hideSyncPresetSelector={hideSyncPresetSelector}
            disabled={syncDisabled}
            disabledReason={syncDisabledReason}
            busyExportId={busyExportId}
            onBusyChange={setBusyExportId}
          />
        ))}
    </div>
  )
}
