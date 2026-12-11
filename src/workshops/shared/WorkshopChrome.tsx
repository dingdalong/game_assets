/**
 * Shared lightweight UI chrome reused across workshops:
 * - `WorkshopNoKeyBanner`: consistent unconfigured Gemini API Key banner
 * - `WorkshopNewAssetScreen`: consistent `/new` auto-creation loading / error screen
 * - `WorkshopDraftSaveFooter`: consistent Inspector draft autosave status footer
 */

import { KeyRound, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SaveStatus } from './useDebouncedDraftAutosave'

export function WorkshopNoKeyBanner({
  message,
  onOpenSettings,
  className = 'mx-4 mt-3',
}: {
  message: string
  onOpenSettings: () => void
  className?: string
}) {
  return (
    <div
      className={`${className} flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200`}
    >
      <div className="flex items-center gap-2">
        <KeyRound className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={onOpenSettings}
        className="border-amber-400/50 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25"
      >
        配置 API Key
      </Button>
    </div>
  )
}

export function WorkshopNewAssetScreen({
  error,
  errorPrefix,
  loadingLabel,
  backLabel,
  spinnerClassName = 'text-cyan-400',
  onBack,
}: {
  error: string | null
  errorPrefix: string
  loadingLabel: string
  backLabel: string
  spinnerClassName?: string
  onBack: () => void
}) {
  return (
    <main
      id="studio-main"
      className="flex flex-1 items-center justify-center bg-[#0B0E14] p-8 text-xs text-slate-400"
    >
      {error ? (
        <div className="space-y-3 text-center">
          <p className="text-rose-300">
            {errorPrefix}：{error}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={onBack}>
            {backLabel}
          </Button>
        </div>
      ) : (
        <div className="inline-flex items-center gap-2">
          <Loader2 className={`size-4 animate-spin ${spinnerClassName}`} aria-hidden="true" />
          <span>{loadingLabel}</span>
        </div>
      )}
    </main>
  )
}

export function WorkshopDraftSaveFooter({
  saveStatus,
  lastSyncedAt,
}: {
  saveStatus: SaveStatus
  lastSyncedAt?: string | null
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-[10px]">
      <span className="truncate text-slate-400">
        {saveStatus === 'saving'
          ? '正在自动保存草稿…'
          : saveStatus === 'dirty'
            ? '草稿有未同步改动…'
            : saveStatus === 'error'
              ? '草稿保存异常'
              : '草稿已同步本地'}
      </span>
      {lastSyncedAt && (
        <span className="shrink-0 font-mono text-emerald-300/85">已同步引擎</span>
      )}
    </div>
  )
}
