import { useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  ExternalLink,
  FolderPlus,
  Gamepad2,
  GitBranch,
  Layers,
  Lock,
  RefreshCw,
  Unlock,
  Users,
} from 'lucide-react'
import {
  extractStyleMediumLabels,
  PERSPECTIVE_LABELS_ZH,
  type StylePack,
} from '@shared/types'
import { adaptStyleBenchmarkAudit, AuditBanner } from '@/components/AuditBanner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { STYLE_BENCHMARK_SLOTS } from '../styleHelpers'

export interface LineupCharacterOption {
  id: string
  gameId: string
  gameName: string
  name: string
  imageUrl: string
  belongsToStyle: boolean
}

type LineupBgMode = 'darkgrid' | 'meadow' | 'dungeon' | 'neutral_gray' | 'style_tile'

export interface LockStepProps {
  pack: StylePack
  characters: readonly LineupCharacterOption[]
  isJobRunning: boolean
  onToggleLock: () => Promise<void>
  onCreateGameWithStyle: () => void
  onOpenGame: (gameId: string) => void
  onSelectStylePack: (styleId: string) => void
  onJumpToStep: (step: 'start' | 'iterate' | 'benchmark' | 'pitch') => void
}

export function LockStep({
  pack,
  characters,
  isJobRunning,
  onToggleLock,
  onCreateGameWithStyle,
  onOpenGame,
  onSelectStylePack,
  onJumpToStep,
}: LockStepProps) {
  const hasSceneTile = Boolean(pack.benchmarks.scene_tile?.imageUrl)
  const [lineupBg, setLineupBg] = useState<LineupBgMode>(hasSceneTile ? 'style_tile' : 'darkgrid')
  const [lineupZoom, setLineupZoom] = useState<number>(1)
  const [showBaselineGuides, setShowBaselineGuides] = useState(true)
  const [extraCompareIds, setExtraCompareIds] = useState<string[]>([])

  useEffect(() => {
    if (hasSceneTile && lineupBg === 'darkgrid') {
      setLineupBg('style_tile')
    } else if (!hasSceneTile && lineupBg === 'style_tile') {
      setLineupBg('darkgrid')
    }
  }, [hasSceneTile, lineupBg])

  const referencedGames = pack.referencedGames ?? []
  const childStylePacks = pack.childStylePacks ?? []
  const mediumLabels = useMemo(() => extractStyleMediumLabels(pack.tags), [pack.tags])
  const mediumSummary = mediumLabels.join(' · ') || '自定义标签风格'
  const isPixel = pack.techSpecs.artRoute === 'pixel'
  const routeSummary =
    isPixel && pack.techSpecs.portraitRoute === 'hd_illustration'
      ? '像素小人 + 高清立绘'
      : isPixel
        ? '像素艺术'
        : '高清 2D'

  const readyBenchmarkCount = useMemo(
    () => STYLE_BENCHMARK_SLOTS.filter((m) => Boolean(pack.benchmarks[m.slot]?.imageUrl)).length,
    [pack.benchmarks]
  )

  const boundCharacters = useMemo(
    () => characters.filter((c) => c.belongsToStyle),
    [characters]
  )
  const otherCharacters = useMemo(
    () => characters.filter((c) => !c.belongsToStyle),
    [characters]
  )

  const lineupMembers = useMemo(() => {
    const items: { id: string; name: string; tag: string; imageUrl: string }[] = []
    if (pack.benchmarks.neutral_char?.imageUrl) {
      items.push({
        id: '__neutral__',
        name: '小人 · 中立标杆',
        tag: '角色样板图',
        imageUrl: pack.benchmarks.neutral_char.imageUrl,
      })
    }
    if (pack.benchmarks.contrast_char?.imageUrl) {
      items.push({
        id: '__contrast__',
        name: '小人 · 反差防抄',
        tag: '防抄样本',
        imageUrl: pack.benchmarks.contrast_char.imageUrl,
      })
    }
    for (const c of boundCharacters) {
      items.push({
        id: `${c.gameId}:${c.id}`,
        name: c.name,
        tag: `本风格 · ${c.gameName}`,
        imageUrl: c.imageUrl,
      })
    }
    for (const extraKey of extraCompareIds) {
      const c = otherCharacters.find((x) => `${x.gameId}:${x.id}` === extraKey)
      if (!c) continue
      items.push({
        id: extraKey,
        name: c.name,
        tag: `对照 · ${c.gameName}`,
        imageUrl: c.imageUrl,
      })
    }
    return items
  }, [pack.benchmarks, boundCharacters, extraCompareIds, otherCharacters])

  const toggleExtraCompare = (key: string) => {
    setExtraCompareIds((prev) =>
      prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]
    )
  }

  const auditReport = useMemo(
    () => (pack.lastAudit ? adaptStyleBenchmarkAudit(pack.lastAudit) : null),
    [pack.lastAudit]
  )

  const iterationsCount = pack.iterations?.length ?? 0
  const latestRound = iterationsCount > 0 ? pack.iterations![iterationsCount - 1] : null

  const readinessItems = [
    {
      id: 'start',
      label: '① 风格标签与技术路线',
      ok: Boolean(pack.name.trim() && pack.tags.length > 0),
      detail: `${routeSummary} · ${mediumSummary} · ${pack.tags.length} 条标签 · ${PERSPECTIVE_LABELS_ZH[pack.techSpecs.perspective].split(' ')[0]}`,
      actionLabel: '调整标签',
      onAction: () => onJumpToStep('start'),
    },
    {
      id: 'iterate',
      label: '② 还原打磨验证（可选）',
      ok: iterationsCount > 0,
      detail: latestRound
        ? `已打磨 ${iterationsCount} 轮 · 最新综合 ${latestRound.overallScore}/100${
            typeof latestRound.csdAvgScore === 'number' ? ` · CSD ${latestRound.csdAvgScore}` : ''
          }`
        : '未跑还原打磨（可跳过，或返回第 2 步精细打磨标签）',
      actionLabel: '去打磨',
      onAction: () => onJumpToStep('iterate'),
    },
    {
      id: 'benchmarks',
      label: '③ 7 槽多品类样板覆盖',
      ok: readyBenchmarkCount > 0,
      detail: `已就绪 ${readyBenchmarkCount}/${STYLE_BENCHMARK_SLOTS.length} 个样板槽位（激活版本即下游工坊样板）`,
      actionLabel: '补全样板',
      onAction: () => onJumpToStep('benchmark'),
    },
    {
      id: 'audit',
      label: 'AI 防抄与一致性体检',
      ok: Boolean(pack.lastAudit?.passed),
      warn: Boolean(pack.lastAudit && !pack.lastAudit.passed),
      detail: pack.lastAudit
        ? `风格一致 ${pack.lastAudit.styleConsistencyScore}/100 · 防抄纯净 ${pack.lastAudit.antiBleedScore}/100`
        : '尚未运行自动体检（可跳过或回第 3 步重跑）',
      actionLabel: '查看试样',
      onAction: () => onJumpToStep('benchmark'),
    },
    {
      id: 'lock',
      label: '④ 正式基准锁定',
      ok: pack.status === 'locked',
      detail:
        pack.status === 'locked'
          ? '已锁定为正式风格基准，可在新建游戏时优先选用'
          : '当前仍为草稿状态，确认满意后点击上方「锁定为正式风格包」',
    },
  ]

  const lineupBgStyle: React.CSSProperties =
    lineupBg === 'style_tile' && pack.benchmarks.scene_tile?.imageUrl
      ? {
          backgroundImage: `url(${pack.benchmarks.scene_tile.imageUrl})`,
          backgroundSize: `${Math.max(48, Math.round(pack.techSpecs.tileUnitPx * 2 * lineupZoom))}px`,
          backgroundRepeat: 'repeat',
        }
      : lineupBg === 'meadow'
        ? {
            backgroundColor: '#2d4c2b',
            backgroundImage:
              'linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.03) 75%)',
            backgroundSize: '32px 32px',
          }
        : lineupBg === 'dungeon'
          ? {
              backgroundColor: '#1b1d29',
              backgroundImage:
                'linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
              backgroundSize: '32px 32px',
            }
          : lineupBg === 'neutral_gray'
            ? { backgroundColor: '#272c38' }
            : {
                backgroundColor: '#0b0f17',
                backgroundImage:
                  'linear-gradient(rgba(34,211,238,0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.08) 1px, transparent 1px)',
                backgroundSize: '32px 32px',
              }

  return (
    <div className="space-y-4 p-4">
      {/* Hero Summary & Lock / Create Game Actions */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex min-w-[240px] items-center gap-3">
          {pack.benchmarks.neutral_char?.imageUrl ? (
            <img
              src={pack.benchmarks.neutral_char.imageUrl}
              alt="中立画风锚点"
              className={cn(
                'size-14 shrink-0 rounded-lg border border-slate-700 object-contain pixel-checker-sm',
                isPixel && 'pixel-crisp'
              )}
            />
          ) : (
            <div className="flex size-14 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#0D111A]">
              <Layers className="size-6 text-slate-500" aria-hidden="true" />
            </div>
          )}

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-white">{pack.name}</h2>
              <Badge
                variant={pack.status === 'locked' ? 'success' : 'warning'}
                className="h-5 gap-1 px-2 text-[10px]"
              >
                {pack.status === 'locked' ? (
                  <>
                    <Lock className="size-2.5" aria-hidden="true" />
                    <span>已锁定 · 正式基准</span>
                  </>
                ) : (
                  <>
                    <Unlock className="size-2.5" aria-hidden="true" />
                    <span>草稿状态</span>
                  </>
                )}
              </Badge>
            </div>
            <p className="font-mono text-[11px] text-slate-400 tabular-nums">
              {routeSummary} · {mediumSummary} ·{' '}
              {PERSPECTIVE_LABELS_ZH[pack.techSpecs.perspective].split(' ')[0]} · 标准人高{' '}
              {pack.techSpecs.defaultSpriteSize}px · 地砖 {pack.techSpecs.tileUnitPx}px · 已绑定{' '}
              {referencedGames.length} 个游戏项目
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isJobRunning}
            onClick={() => void onToggleLock()}
            className={cn(
              'text-xs font-semibold',
              pack.status === 'locked'
                ? 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/50 hover:text-amber-200'
                : 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
            )}
          >
            {pack.status === 'locked' ? (
              <>
                <Unlock className="size-3.5" aria-hidden="true" />
                <span>解锁继续微调</span>
              </>
            ) : (
              <>
                <Lock className="size-3.5" aria-hidden="true" />
                <span>锁定为正式风格包</span>
              </>
            )}
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isJobRunning}
            onClick={() => onJumpToStep('pitch')}
            className="border-amber-500/45 bg-amber-500/10 text-xs font-semibold text-amber-200 hover:bg-amber-500/20"
          >
            <Layers className="size-3.5" aria-hidden="true" />
            <span>去 ⑤ 立项样张</span>
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={isJobRunning}
            onClick={onCreateGameWithStyle}
            className="bg-cyan-400 text-xs font-semibold text-slate-950 hover:bg-cyan-300"
          >
            <FolderPlus className="size-3.5" aria-hidden="true" />
            <span>基于此风格新建游戏 →</span>
          </Button>
        </div>
      </section>

      {/* Readiness Checklist + Bound Games & Children */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-7">
          <h3 className="text-xs font-semibold text-white">风格包完备度核验</h3>
          <div className="space-y-2">
            {readinessItems.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2"
              >
                <div className="flex min-w-0 items-start gap-2">
                  {item.ok ? (
                    <CheckCircle2
                      className="mt-0.5 size-4 shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : item.warn ? (
                    <AlertTriangle
                      className="mt-0.5 size-4 shrink-0 text-amber-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle className="mt-0.5 size-4 shrink-0 text-slate-600" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100">{item.label}</div>
                    <div className="text-[11px] text-slate-400">{item.detail}</div>
                  </div>
                </div>
                {item.onAction && item.actionLabel && (
                  <button
                    type="button"
                    onClick={item.onAction}
                    className="shrink-0 cursor-pointer rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                  >
                    {item.actionLabel}
                  </button>
                )}
              </div>
            ))}
          </div>

          {auditReport && (
            <div className="pt-1">
              <AuditBanner report={auditReport} defaultExpanded={false} />
            </div>
          )}
        </section>

        <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4 xl:col-span-5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                <Gamepad2 className="size-3.5 text-cyan-300" aria-hidden="true" />
                <span>已绑定此风格的游戏项目 ({referencedGames.length})</span>
              </div>
            </div>

            {referencedGames.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A] p-3 text-xs text-slate-400">
                还没有游戏项目绑定这套风格。点击上方「基于此风格新建游戏」即可锁定该风格开始批量制作角色、场景、道具、图标与 UI。
              </div>
            ) : (
              <div className="space-y-1.5">
                {referencedGames.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => onOpenGame(g.id)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-left text-xs text-slate-200 transition-colors hover:border-cyan-400/50 hover:text-cyan-100"
                  >
                    <span className="truncate font-medium">{g.name}</span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-cyan-300">
                      <span>进入项目</span>
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {childStylePacks.length > 0 && (
            <div className="space-y-2 border-t border-slate-800/80 pt-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-violet-200">
                <GitBranch className="size-3.5" aria-hidden="true" />
                <span>基于此风格派生的子风格 ({childStylePacks.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {childStylePacks.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onSelectStylePack(ch.id)}
                    className="cursor-pointer rounded-md border border-violet-500/35 bg-violet-500/12 px-2.5 py-1 text-xs text-violet-200 hover:bg-violet-500/22"
                  >
                    ↳ {ch.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Multi-Character Lineup Check Stage ($0 Local Compositor) */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="size-4 text-cyan-300" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-white">
              多角色同屏排队合影（Lineup Check · 本地 $0）
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]">
              {(
                [
                  ...(hasSceneTile
                    ? [{ id: 'style_tile' as LineupBgMode, label: '本风格实景地砖' }]
                    : []),
                  { id: 'darkgrid' as LineupBgMode, label: '暗网格' },
                  { id: 'meadow' as LineupBgMode, label: '草地' },
                  { id: 'dungeon' as LineupBgMode, label: '石砖' },
                  { id: 'neutral_gray' as LineupBgMode, label: '中性灰' },
                ] as const
              ).map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  aria-pressed={lineupBg === bg.id}
                  onClick={() => setLineupBg(bg.id)}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                    lineupBg === bg.id
                      ? 'bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  {bg.label}
                </button>
              ))}
            </div>

            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={showBaselineGuides}
                onChange={(e) => setShowBaselineGuides(e.target.checked)}
                className="cursor-pointer accent-cyan-400"
              />
              <span>身高/脚底基线</span>
            </label>

            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <span>缩放</span>
              <input
                type="range"
                aria-label="排队合影缩放比例"
                min={0.6}
                max={1.4}
                step={0.1}
                value={lineupZoom}
                onChange={(e) => setLineupZoom(Number(e.target.value))}
                className="w-20"
              />
              <span className="font-mono text-cyan-300 tabular-nums">{lineupZoom.toFixed(1)}x</span>
            </div>
          </div>
        </div>

        {/* Lineup Viewport */}
        <div
          className="relative flex min-h-[280px] items-end justify-center gap-6 overflow-x-auto rounded-lg border border-slate-800 px-8 pt-10 pb-8"
          style={lineupBgStyle}
        >
          {showBaselineGuides && lineupMembers.length > 0 && (() => {
            const pxH = Math.round(184 * lineupZoom)
            const imgBottomOffset = 84
            return (
              <>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 border-b border-dashed border-cyan-400/55"
                  style={{ bottom: `${imgBottomOffset + Math.round(pxH * 0.11)}px` }}
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 border-b border-dashed border-amber-400/40"
                  style={{ bottom: `${imgBottomOffset + Math.round(pxH * 0.81)}px` }}
                />
              </>
            )
          })()}

          {lineupMembers.length === 0 ? (
            <div className="my-auto text-center text-xs text-slate-400">
              先在第 3 步生成试样样本，或用本风格包新建游戏与角色，它们就会按统一脚底基线排成一排供你肉眼验收。
            </div>
          ) : (
            lineupMembers.map((member) => {
              const pxH = Math.round(184 * lineupZoom)
              return (
                <div key={member.id} className="relative flex shrink-0 flex-col items-center">
                  <img
                    src={member.imageUrl}
                    alt={member.name}
                    style={{ height: pxH, width: pxH }}
                    className={cn(
                      'object-contain drop-shadow-[0_6px_8px_rgba(0,0,0,0.45)]',
                      isPixel && 'pixel-crisp'
                    )}
                  />
                  <div className="mt-2 flex h-11 flex-col items-center justify-center rounded-md border border-slate-800/90 bg-slate-950/85 px-2.5 text-center backdrop-blur-xs">
                    <span className="max-w-[140px] truncate text-[11px] font-semibold text-slate-100">
                      {member.name}
                    </span>
                    <span className="max-w-[140px] truncate text-[10px] text-slate-400">
                      {member.tag}
                    </span>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Optional Compare with Existing Characters from Other Games */}
        {otherCharacters.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2.5 text-xs">
            <span className="text-[11px] text-slate-400">拉入其他项目角色并排对比（$0）：</span>
            {otherCharacters.map((c) => {
              const key = `${c.gameId}:${c.id}`
              const selected = extraCompareIds.includes(key)
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleExtraCompare(key)}
                  className={cn(
                    'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors',
                    selected
                      ? 'border-cyan-400/60 bg-cyan-500/18 text-cyan-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <RefreshCw className="size-2.5 opacity-65" aria-hidden="true" />
                  <span>
                    {c.name}（{c.gameName}）
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
