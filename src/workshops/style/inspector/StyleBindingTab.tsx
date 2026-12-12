import { useState } from 'react'
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderPlus,
  Gamepad2,
  GitBranch,
  Lock,
  ShieldCheck,
  Unlock,
} from 'lucide-react'
import { toast } from 'sonner'
import { downloadTextFile } from '@/lib/download'
import {
  extractStyleMediumLabels,
  PERSPECTIVE_LABELS_ZH,
  type StylePack,
} from '@shared/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime } from '@/lib/format'
import { countPackOverrides, isStyleChassisLocked } from '../styleHelpers'

export interface StyleBindingTabProps {
  pack: StylePack
  canLock?: boolean
  lockBlockedReason?: string
  isJobRunning?: boolean
  onToggleLock: () => Promise<void>
  onCreateGameWithStyle: () => void
  onSelectStylePack: (styleId: string) => void
  onOpenGame: (gameId: string) => void
}

export function StyleBindingTab({
  pack,
  canLock = true,
  lockBlockedReason,
  isJobRunning = false,
  onToggleLock,
  onCreateGameWithStyle,
  onSelectStylePack,
  onOpenGame,
}: StyleBindingTabProps) {
  const [copied, setCopied] = useState(false)

  const referencedGames = pack.referencedGames ?? []
  const childStylePacks = pack.childStylePacks ?? []
  const ancestorChain = pack.ancestorChain ?? []
  const isDerived = Boolean(pack.parentStylePackId)
  const isChassisLocked = isStyleChassisLocked(pack)
  const overrideCount = countPackOverrides(pack.overrides)
  const mediumLabels = extractStyleMediumLabels(pack.tags)
  const routeLabel =
    pack.techSpecs.artRoute === 'pixel' && pack.techSpecs.portraitRoute === 'hd_illustration'
      ? '像素小人 + 高清立绘'
      : pack.techSpecs.artRoute === 'pixel'
        ? '像素艺术'
        : '高清 2D'

  const buildExportJson = () => {
    const {
      parentStylePackName: _pn,
      ancestorChain: _anc,
      inheritedBenchmarkSlots: _inh,
      referencedGames: _rg,
      childStylePacks: _ch,
      ...clean
    } = pack
    return JSON.stringify(clean, null, 2)
  }

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(buildExportJson())
      setCopied(true)
      toast.success('已复制风格包 JSON 到剪贴板')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      toast.error('复制失败，请检查浏览器剪贴板权限')
    }
  }

  const handleDownloadJson = () => {
    const filename = `${pack.id || 'style_pack'}.style.json`
    downloadTextFile(buildExportJson(), filename, 'application/json;charset=utf-8')
    toast.success(`已导出 ${filename}`)
  }

  return (
    <div className="@container min-w-0 space-y-4">
      {/* Status & Primary Game Creation CTA */}
      <section className="space-y-2.5 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-100">风格状态与项目创建</span>
          <Badge
            variant={pack.status === 'locked' ? 'success' : 'warning'}
            className="h-5 gap-1 px-1.5 text-[10px]"
          >
            {pack.status === 'locked' ? (
              <>
                <Lock className="size-2.5" aria-hidden="true" />
                <span>已锁定基准</span>
              </>
            ) : (
              <>
                <Unlock className="size-2.5" aria-hidden="true" />
                <span>草稿中</span>
              </>
            )}
          </Badge>
        </div>

        <div className="space-y-1 text-[11px] text-slate-400">
          <div>
            路线：<span className="text-slate-200">{routeLabel}</span>
            {mediumLabels.length > 0 && (
              <>
                {' '}
                · <span className="text-slate-200">{mediumLabels.join(' / ')}</span>
              </>
            )}
          </div>
          <div>
            标签：<span className="text-slate-200 tabular-nums">{pack.tags.length} 条</span> · 防抄{' '}
            <span className="text-slate-200 tabular-nums">{pack.excludedContentTags.length} 条</span>
          </div>
          <div>
            视角：<span className="text-slate-200">{PERSPECTIVE_LABELS_ZH[pack.techSpecs.perspective]}</span>
          </div>
          <div className="font-mono text-[10px] text-slate-500 tabular-nums">
            更新于 {formatDateTime(pack.updatedAt)}
          </div>
        </div>

        <div className="flex flex-col gap-1.5 pt-1">
          <Button
            type="button"
            size="sm"
            disabled={isJobRunning}
            onClick={onCreateGameWithStyle}
            className="w-full justify-center bg-cyan-400 text-xs font-semibold text-slate-950 hover:bg-cyan-300"
          >
            <FolderPlus className="size-3.5 shrink-0" aria-hidden="true" />
            <span>基于此风格新建游戏</span>
          </Button>
          {pack.status !== 'locked' && !canLock ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} className="inline-flex w-full cursor-not-allowed">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled
                    className="pointer-events-none w-full justify-center border-slate-800 bg-[#111622] text-slate-500"
                  >
                    <Lock className="size-3" aria-hidden="true" />
                    <span>锁定为正式基准</span>
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="left">
                {lockBlockedReason ?? '请先在第 3 步完成至少 1 张风格试样后再锁定'}
              </TooltipContent>
            </Tooltip>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isJobRunning}
              onClick={() => void onToggleLock()}
              className="w-full justify-center border-slate-700 bg-[#111622] text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
            >
              {pack.status === 'locked' ? (
                <>
                  <Unlock className="size-3" aria-hidden="true" />
                  <span>解锁回到草稿</span>
                </>
              ) : (
                <>
                  <Lock className="size-3" aria-hidden="true" />
                  <span>锁定为正式基准</span>
                </>
              )}
            </Button>
          )}
        </div>
      </section>

      {/* Chassis Lock & Bound Game Projects */}
      <section className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Gamepad2 className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>已绑定游戏项目</span>
          </div>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 tabular-nums">
            {referencedGames.length}
          </span>
        </div>

        {referencedGames.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-slate-500">
            尚无游戏项目绑定此风格包。创建游戏并锁定该风格后，列表会自动在此展示。
          </p>
        ) : (
          <ul className="space-y-1.5">
            {referencedGames.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => onOpenGame(g.id)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-left text-xs text-slate-200 transition-colors hover:border-cyan-400/45 hover:text-cyan-100"
                >
                  <span className="min-w-0 truncate font-medium">{g.name}</span>
                  <ExternalLink className="size-3 shrink-0 text-slate-400" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {isChassisLocked && (
          <div className="rounded-md border border-amber-500/30 bg-amber-950/18 px-2.5 py-2 text-[10px] leading-relaxed text-amber-200/90">
            <div className="flex items-center gap-1 font-semibold">
              <ShieldCheck className="size-3 shrink-0 text-amber-300" aria-hidden="true" />
              <span>分层底盘保护生效</span>
            </div>
            <p className="mt-0.5 text-slate-300">
              已锁死「高清 2D / 像素路线」与「标准视角」；若被项目或子风格引用同时禁止删除。
            </p>
          </div>
        )}
      </section>

      {/* Inheritance Tree (Ancestors & Direct Children) */}
      <section className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
          <GitBranch className="size-3.5 text-violet-300" aria-hidden="true" />
          <span>继承谱系</span>
        </div>

        {isDerived ? (
          <div className="space-y-1.5 text-[11px]">
            <div className="text-slate-400">祖先链（点击可切换）：</div>
            <div className="flex flex-wrap items-center gap-1">
              {ancestorChain.map((anc) => (
                <span key={anc.id} className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectStylePack(anc.id)}
                    className="cursor-pointer rounded border border-violet-500/35 bg-violet-500/12 px-1.5 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/22"
                  >
                    {anc.name}
                  </button>
                  <span className="text-slate-600">→</span>
                </span>
              ))}
              <span className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                当前
              </span>
            </div>
            <p className="text-[10px] text-slate-400">
              {overrideCount > 0
                ? `已覆写 ${overrideCount} 项差异，其余实时同步父风格。`
                : '0 项覆写（100% 实时继承父风格标签与样板图）。'}
            </p>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">当前为独立根风格包（未继承父风格）。</p>
        )}

        {childStylePacks.length > 0 && (
          <div className="space-y-1.5 border-t border-slate-800/80 pt-2">
            <div className="text-[11px] text-slate-400">
              派生子风格（{childStylePacks.length}）：
            </div>
            <div className="flex flex-wrap gap-1">
              {childStylePacks.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => onSelectStylePack(ch.id)}
                  className="cursor-pointer rounded border border-violet-500/35 bg-violet-500/12 px-2 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/22"
                >
                  ↳ {ch.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* JSON Export */}
      <section className="space-y-2 rounded-lg border border-slate-800/90 bg-[#0D111A] p-3">
        <div className="text-xs font-semibold text-slate-100">风格标签包 JSON 导出</div>
        <p className="text-[11px] leading-relaxed text-slate-400">
          导出包含 8 维度风格标签、画法禁忌、内容防抄黑名单、技术规格与能力契约的完整配置（$0 本地导出）。
        </p>
        <div className="grid grid-cols-1 gap-1.5 @[240px]:grid-cols-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void handleCopyJson()}
            className="w-full justify-center border-slate-700 bg-[#111622] text-slate-200 hover:border-cyan-400/50"
          >
            {copied ? (
              <Check className="size-3 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
            <span>{copied ? '已复制' : '复制 JSON'}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={handleDownloadJson}
            className="w-full justify-center border-slate-700 bg-[#111622] text-slate-200 hover:border-cyan-400/50"
          >
            <Download className="size-3" aria-hidden="true" />
            <span>下载 .json</span>
          </Button>
        </div>
      </section>
    </div>
  )
}
