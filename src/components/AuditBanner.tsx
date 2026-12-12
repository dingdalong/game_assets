import { useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wand2,
  XCircle,
} from 'lucide-react'
import type {
  CrossAssetStyleAudit,
  MasterEntryAuditReport,
  ModularFusionAudit,
  PropIconReadabilityAudit,
  QAFrameReport,
  SceneAuditAutoAction,
  SceneReadabilityAudit,
  StyleBenchmarkQA,
  UiAssetReadabilityAudit,
} from '@shared/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime, formatRelativeTime, formatUsd } from '@/lib/format'
import { cn } from '@/lib/utils'

export type AuditKind =
  | 'master_entry'
  | 'action_qa'
  | 'style_benchmark'
  | 'scene_layers'
  | 'relight'
  | 'prop_silhouette'
  | 'ui_readability'
  | 'bundle_cross_asset'
  | 'modular_fusion'

export type AuditVerdict = 'pass' | 'warn' | 'fail'
export type AuditSeverity = 'error' | 'warn' | 'info'

export interface AuditMetricItem {
  label: string
  value: string | number
  tone?: 'default' | 'good' | 'warn' | 'bad'
}

export interface AuditIssueItem {
  id?: string
  severity: AuditSeverity
  /** Short badge text such as '硬阻断' / '需修复' / '建议' / '高' */
  severityLabel?: string
  /** Optional target scope tag such as direction 'E', category, layer name, or asset name */
  tag?: string
  message: string
  /** Optional actionable fix guidance */
  fixHint?: string
  /** Optional one-click fix handler for this specific issue */
  onFix?: () => void
  fixLabel?: string
}

export interface UnifiedAuditReport {
  kind: AuditKind
  title?: string
  verdict: AuditVerdict
  /** Overall 0..100 score when available */
  score?: number
  /** Optional override for the verdict pill text */
  verdictLabel?: string
  summary: string
  metrics?: AuditMetricItem[]
  issues: AuditIssueItem[]
  suggestions?: string[]
  /** Optional suggested edit prompt (e.g. from MasterEntryAuditReport) */
  suggestedPrompt?: string
  auditedAt?: string
}

/** Input contract for relight PBR / normal-depth-metalness map audits */
export interface RelightAuditReport {
  passed: boolean
  normalQualityScore?: number
  depthConsistencyScore?: number
  metalnessAccuracyScore?: number
  overallScore?: number
  summary: string
  issues?: {
    severity: 'error' | 'warn' | 'info'
    channel?: 'normal' | 'depth' | 'metalness' | 'skin' | 'lighting' | string
    message: string
  }[]
  suggestions?: string[]
  auditedAt?: string
}

const AUDIT_KIND_TITLES: Record<AuditKind, string> = {
  master_entry: '定妆入口体检',
  action_qa: '动作视觉 QA',
  style_benchmark: '风格试样体检',
  scene_layers: '场景拆层审计',
  relight: '重光照贴图体检',
  prop_silhouette: '道具剪影体检',
  ui_readability: 'UI 可读性体检',
  bundle_cross_asset: '整包跨资产审计',
  modular_fusion: '体模融合体检',
}

const MASTER_CATEGORY_LABELS: Record<string, string> = {
  framing: '构图',
  transparency: '透明/抠图',
  pose_symmetry: '站姿对称',
  occlusion: '遮挡',
  art_quality: '画质',
}

// ============================================================================
// Pure Adapters for All 8 (+1) Audit Report Types
// ============================================================================

export function adaptMasterEntryAudit(report: MasterEntryAuditReport): UnifiedAuditReport {
  const hasBlocker = report.issues.some((i) => i.severity === 'blocker')
  const avgScore = Math.round(
    (report.artQualityScore + report.anchorReadinessScore + report.framingScore) / 3
  )
  const metrics: AuditMetricItem[] = [
    { label: '画质', value: report.artQualityScore, tone: scoreTone(report.artQualityScore) },
    {
      label: '锚点就绪',
      value: report.anchorReadinessScore,
      tone: scoreTone(report.anchorReadinessScore),
    },
    { label: '构图安全', value: report.framingScore, tone: scoreTone(report.framingScore) },
  ]
  if (report.pixelStats) {
    metrics.push({
      label: '主体占比',
      value: `${Math.round(report.pixelStats.opaqueFillRatio * 100)}%`,
    })
  }

  return {
    kind: 'master_entry',
    verdict: report.strictPass ? 'pass' : hasBlocker || !report.passed ? 'fail' : 'warn',
    score: avgScore,
    verdictLabel: report.strictPass ? '入口通过' : hasBlocker ? '存在阻断项' : '建议微调',
    summary: report.summary,
    metrics,
    issues: report.issues.map((iss, idx) => ({
      id: `master-${idx}`,
      severity:
        iss.severity === 'blocker' ? 'error' : iss.severity === 'major' ? 'warn' : 'info',
      severityLabel:
        iss.severity === 'blocker' ? '硬阻断' : iss.severity === 'major' ? '需修复' : '建议',
      tag: MASTER_CATEGORY_LABELS[iss.category] ?? iss.category,
      message: iss.description,
    })),
    suggestedPrompt: report.suggestedEditPrompt,
    auditedAt: report.auditedAt,
  }
}

export function adaptActionQaAudit(report: QAFrameReport): UnifiedAuditReport {
  const hasError = report.issues.some((i) => i.severity === 'error')
  const hasWarn = report.issues.some((i) => i.severity === 'warn')
  const verdict: AuditVerdict =
    hasError || report.overallScore < 70
      ? 'fail'
      : hasWarn || report.overallScore < 85
        ? 'warn'
        : 'pass'

  return {
    kind: 'action_qa',
    verdict,
    score: report.overallScore,
    verdictLabel: verdict === 'pass' ? '动作达标' : verdict === 'warn' ? '局部可优化' : '需修复',
    summary: report.suggestion || '已完成多方向帧序列一致性与剪影清晰度检查。',
    metrics: [
      { label: '综合', value: `${report.overallScore}/100`, tone: scoreTone(report.overallScore) },
      { label: '一致性', value: report.consistencyScore, tone: scoreTone(report.consistencyScore) },
      { label: '剪影清晰', value: report.silhouetteScore, tone: scoreTone(report.silhouetteScore) },
    ],
    issues: report.issues.map((iss, idx) => ({
      id: `qa-${idx}`,
      severity: iss.severity,
      severityLabel:
        iss.severity === 'error' ? '错误' : iss.severity === 'warn' ? '警告' : '提示',
      tag: iss.direction === 'ALL' ? '全方向' : `${iss.direction} 向`,
      message: iss.message,
    })),
  }
}

export function adaptStyleBenchmarkAudit(
  report: StyleBenchmarkQA,
  opts?: { includeCsdError?: boolean }
): UnifiedAuditReport {
  const score = Math.round((report.styleConsistencyScore + report.antiBleedScore) / 2)
  const issues: AuditIssueItem[] = report.leakedElements.map((el, idx) => ({
    id: `bleed-${idx}`,
    severity: report.passed ? 'warn' : 'error',
    severityLabel: '串味元素',
    message: el,
  }))

  const metrics: AuditMetricItem[] = [
    {
      label: '风格一致',
      value: report.styleConsistencyScore,
      tone: scoreTone(report.styleConsistencyScore),
    },
    {
      label: '防串味',
      value: report.antiBleedScore,
      tone: scoreTone(report.antiBleedScore),
    },
  ]

  const scoredCsd = (report.csdScores ?? []).filter(
    (s) => s.status === 'scored' && typeof s.score === 'number'
  )
  if (scoredCsd.length > 0) {
    const avgCsd = Math.round(
      scoredCsd.reduce((acc, s) => acc + (s.score ?? 0), 0) / scoredCsd.length
    )
    metrics.push({
      label: 'CSD 相似度',
      value: avgCsd,
      tone: scoreTone(avgCsd),
    })
  }

  if (report.csdError && opts?.includeCsdError !== false) {
    issues.push({
      id: 'csd-error',
      severity: 'warn',
      severityLabel: 'CSD 异常',
      tag: '画风相似度打分',
      message: report.csdError,
    })
  }

  return {
    kind: 'style_benchmark',
    verdict: report.passed ? (issues.length > 0 ? 'warn' : 'pass') : 'fail',
    score,
    verdictLabel: report.passed ? '试样通过' : '风格待校准',
    summary: report.summary,
    metrics,
    issues,
    suggestions: report.suggestions,
  }
}

export function adaptSceneLayersAudit(
  report: SceneReadabilityAudit,
  onAutoAction?: (action: SceneAuditAutoAction) => void
): UnifiedAuditReport {
  const score = Math.round(
    (report.styleCohesionScore + report.figureGroundScore + report.layerCleanlinessScore) / 3
  )
  const metrics: AuditMetricItem[] = [
    { label: '画风一致', value: report.styleCohesionScore, tone: scoreTone(report.styleCohesionScore) },
    { label: '角色退让', value: report.figureGroundScore, tone: scoreTone(report.figureGroundScore) },
    {
      label: '拆层纯净',
      value: report.layerCleanlinessScore,
      tone: scoreTone(report.layerCleanlinessScore),
    },
  ]

  const pm = report.pixelMetrics
  if (pm) {
    metrics.push({
      label: '最高重叠',
      value: `${Math.round(pm.maxPairOverlapRatio * 100)}%`,
      tone:
        pm.maxPairOverlapRatio > 0.14
          ? 'bad'
          : pm.maxPairOverlapRatio > 0.1
            ? 'warn'
            : 'good',
    })
    if (pm.recompositeDiffRatio !== null) {
      metrics.push({
        label: '回叠偏差',
        value: `${Math.round(pm.recompositeDiffRatio * 100)}%`,
        tone: pm.recompositeDiffRatio > 0.12 ? 'warn' : 'good',
      })
    }
  }

  const issues: AuditIssueItem[] = []
  if (report.autoActions) {
    for (const [idx, act] of report.autoActions.entries()) {
      issues.push({
        id: `scene-act-${act.layerId}-${idx}`,
        severity:
          act.severity === 'blocker' ? 'error' : act.severity === 'major' ? 'warn' : 'info',
        severityLabel:
          act.severity === 'blocker' ? '硬阻断' : act.severity === 'major' ? '需重拆' : '建议',
        tag: act.layerLabel,
        message: act.reason,
        fixHint: act.instruction,
        onFix: onAutoAction ? () => onAutoAction(act) : undefined,
        fixLabel: '重拆该层',
      })
    }
  }

  if (pm && pm.overlapPairs.length > 0) {
    for (const [idx, pair] of pm.overlapPairs.entries()) {
      issues.push({
        id: `scene-overlap-${idx}`,
        severity: pair.overlapRatio > 0.14 ? 'error' : 'warn',
        severityLabel: '层间重叠',
        tag: `${pair.layerALabel} × ${pair.layerBLabel}`,
        message: `不透明像素重叠率 ${Math.round(pair.overlapRatio * 100)}%（${pair.overlapPixels} px）`,
      })
    }
  }

  const verdict: AuditVerdict = report.strictPass
    ? 'pass'
    : report.passed
      ? issues.some((i) => i.severity === 'error')
        ? 'warn'
        : 'pass'
      : 'fail'

  return {
    kind: 'scene_layers',
    verdict,
    score,
    verdictLabel: verdict === 'pass' ? '拆层干净' : verdict === 'warn' ? '存在轻度重叠' : '建议重拆',
    summary: report.summary,
    metrics,
    issues,
    suggestions: report.suggestions,
  }
}

export function adaptRelightAudit(report: RelightAuditReport): UnifiedAuditReport {
  const metrics: AuditMetricItem[] = []
  const scoreParts: number[] = []
  if (typeof report.normalQualityScore === 'number') {
    metrics.push({
      label: '法线贴图',
      value: report.normalQualityScore,
      tone: scoreTone(report.normalQualityScore),
    })
    scoreParts.push(report.normalQualityScore)
  }
  if (typeof report.depthConsistencyScore === 'number') {
    metrics.push({
      label: '深度连续',
      value: report.depthConsistencyScore,
      tone: scoreTone(report.depthConsistencyScore),
    })
    scoreParts.push(report.depthConsistencyScore)
  }
  if (typeof report.metalnessAccuracyScore === 'number') {
    metrics.push({
      label: '金属/肤色',
      value: report.metalnessAccuracyScore,
      tone: scoreTone(report.metalnessAccuracyScore),
    })
    scoreParts.push(report.metalnessAccuracyScore)
  }
  const computedScore =
    report.overallScore ??
    (scoreParts.length > 0
      ? Math.round(scoreParts.reduce((a, b) => a + b, 0) / scoreParts.length)
      : undefined)

  const issues: AuditIssueItem[] = (report.issues ?? []).map((iss, idx) => ({
    id: `relight-${idx}`,
    severity: iss.severity,
    severityLabel:
      iss.severity === 'error' ? '异常' : iss.severity === 'warn' ? '告警' : '提示',
    tag: iss.channel,
    message: iss.message,
  }))

  return {
    kind: 'relight',
    verdict: report.passed
      ? issues.some((i) => i.severity === 'warn')
        ? 'warn'
        : 'pass'
      : 'fail',
    score: computedScore,
    verdictLabel: report.passed ? '贴图就绪' : '光照贴图异常',
    summary: report.summary,
    metrics,
    issues,
    suggestions: report.suggestions,
    auditedAt: report.auditedAt,
  }
}

export function adaptPropSilhouetteAudit(report: PropIconReadabilityAudit): UnifiedAuditReport {
  const score = Math.round(
    (report.silhouetteScore + report.smallSizeReadabilityScore + report.styleCohesionScore) / 3
  )
  return {
    kind: 'prop_silhouette',
    verdict: report.passed ? 'pass' : score >= 70 ? 'warn' : 'fail',
    score,
    verdictLabel: report.passed ? '剪影清晰' : '辨识度待提高',
    summary: report.summary,
    metrics: [
      { label: '剪影辨识', value: report.silhouetteScore, tone: scoreTone(report.silhouetteScore) },
      {
        label: '小图可读',
        value: report.smallSizeReadabilityScore,
        tone: scoreTone(report.smallSizeReadabilityScore),
      },
      {
        label: '风格契合',
        value: report.styleCohesionScore,
        tone: scoreTone(report.styleCohesionScore),
      },
    ],
    issues: [],
    suggestions: report.suggestions,
  }
}

export function adaptUiReadabilityAudit(report: UiAssetReadabilityAudit): UnifiedAuditReport {
  const score = Math.round(
    (report.orthographicFlatnessScore +
      report.textContrastScore +
      report.nineSliceReadinessScore +
      report.styleCohesionScore) /
      4
  )
  return {
    kind: 'ui_readability',
    verdict: report.passed ? 'pass' : score >= 70 ? 'warn' : 'fail',
    score,
    verdictLabel: report.passed ? 'UI 达标' : '建议调整',
    summary: report.summary,
    metrics: [
      {
        label: '正视平面',
        value: report.orthographicFlatnessScore,
        tone: scoreTone(report.orthographicFlatnessScore),
      },
      {
        label: '文字对比',
        value: report.textContrastScore,
        tone: scoreTone(report.textContrastScore),
      },
      {
        label: '九宫格',
        value: report.nineSliceReadinessScore,
        tone: scoreTone(report.nineSliceReadinessScore),
      },
      {
        label: '画风契合',
        value: report.styleCohesionScore,
        tone: scoreTone(report.styleCohesionScore),
      },
    ],
    issues: [],
    suggestions: report.suggestions,
  }
}

export function adaptBundleCrossAssetAudit(
  report: CrossAssetStyleAudit,
  onFixAsset?: (issue: CrossAssetStyleAudit['issues'][number]) => void
): UnifiedAuditReport {
  return {
    kind: 'bundle_cross_asset',
    verdict:
      report.verdict === 'pass' ? 'pass' : report.verdict === 'warn' ? 'warn' : 'fail',
    score: report.overallScore,
    verdictLabel:
      report.verdict === 'pass'
        ? '整包协调'
        : report.verdict === 'warn'
          ? '轻度偏差'
          : '建议统一调色',
    summary: report.summary,
    metrics: [
      { label: '综合', value: report.overallScore, tone: scoreTone(report.overallScore) },
      { label: '角色统一', value: report.characterCohesion, tone: scoreTone(report.characterCohesion) },
      { label: '场景退让', value: report.sceneRecession, tone: scoreTone(report.sceneRecession) },
      { label: '道具和谐', value: report.propHarmony, tone: scoreTone(report.propHarmony) },
      { label: 'UI 融入', value: report.uiIntegration, tone: scoreTone(report.uiIntegration) },
      { label: '调色统一', value: report.paletteUnity, tone: scoreTone(report.paletteUnity) },
    ],
    issues: report.issues.map((iss, idx) => ({
      id: `bundle-${iss.assetId}-${idx}`,
      severity:
        iss.severity === 'high' ? 'error' : iss.severity === 'medium' ? 'warn' : 'info',
      severityLabel:
        iss.severity === 'high' ? '高' : iss.severity === 'medium' ? '中' : '低',
      tag: iss.assetName,
      message: iss.problem,
      fixHint: iss.fixAction,
      onFix: onFixAsset ? () => onFixAsset(iss) : undefined,
      fixLabel: '查看资产',
    })),
    suggestions: report.recommendedReason
      ? [`推荐调色预设（${report.recommendedPresetId}）：${report.recommendedReason}`]
      : undefined,
    auditedAt: report.auditedAt,
  }
}

export function adaptModularFusionAudit(report: ModularFusionAudit): UnifiedAuditReport {
  const score = Math.round(
    (report.proportionLockScore + report.fusionNaturalnessScore + report.partFidelityScore) / 3
  )
  return {
    kind: 'modular_fusion',
    verdict: report.passed ? 'pass' : 'fail',
    score,
    verdictLabel: report.passed ? '穿戴贴合' : '穿戴待优化',
    summary: report.summary,
    metrics: [
      {
        label: '体型锁定',
        value: report.proportionLockScore,
        tone: scoreTone(report.proportionLockScore),
      },
      {
        label: '融合自然',
        value: report.fusionNaturalnessScore,
        tone: scoreTone(report.fusionNaturalnessScore),
      },
      {
        label: '装备还原',
        value: report.partFidelityScore,
        tone: scoreTone(report.partFidelityScore),
      },
    ],
    issues: report.missingParts.map((part, idx) => ({
      id: `mod-miss-${idx}`,
      severity: 'error',
      severityLabel: '漏件',
      message: `未检测到装备部件：${part}`,
    })),
    suggestions: report.suggestions,
  }
}

function scoreTone(score: number): AuditMetricItem['tone'] {
  if (score >= 85) return 'good'
  if (score >= 70) return 'warn'
  return 'bad'
}

// ============================================================================
// Presentation Component
// ============================================================================

export interface AuditBannerProps {
  /** Normalized audit report (use any `adapt*Audit` helper or construct directly) */
  report: UnifiedAuditReport | null
  /** Optional title override when report is null or custom */
  title?: string
  /** Whether detail list starts expanded (defaults to true when verdict !== 'pass' and issues exist) */
  defaultExpanded?: boolean
  /** One-click re-audit trigger */
  onReaudit?: () => void | Promise<void>
  reauditLabel?: string
  isReauditRunning?: boolean
  reauditCostUsd?: number
  reauditDisabled?: boolean
  reauditDisabledReason?: string
  /** Missing API key disables AI re-audit unless cost is $0 */
  apiKeyMissing?: boolean
  /** Optional handler for `report.suggestedPrompt` (e.g. fill edit prompt input) */
  onApplySuggestedPrompt?: (prompt: string) => void
  applySuggestedPromptLabel?: string
  /** Extra buttons rendered beside the re-audit button */
  extraActions?: ReactNode
  /** Empty state prompt when `report === null` */
  emptyText?: string
  /** Return null when `report === null` instead of showing an empty trigger bar */
  hideWhenEmpty?: boolean
  className?: string
}

function metricToneClass(tone?: AuditMetricItem['tone']): string {
  switch (tone) {
    case 'good':
      return 'text-emerald-300'
    case 'warn':
      return 'text-amber-300'
    case 'bad':
      return 'text-rose-300'
    default:
      return 'text-slate-200'
  }
}

function severityRowStyle(severity: AuditSeverity): {
  row: string
  badge: string
  icon: typeof XCircle
  defaultLabel: string
} {
  switch (severity) {
    case 'error':
      return {
        row: 'border-rose-500/30 bg-rose-500/8 text-rose-100',
        badge: 'border-rose-500/40 bg-rose-500/20 text-rose-200',
        icon: XCircle,
        defaultLabel: '严重',
      }
    case 'warn':
      return {
        row: 'border-amber-500/30 bg-amber-500/8 text-amber-100',
        badge: 'border-amber-500/40 bg-amber-500/20 text-amber-200',
        icon: AlertTriangle,
        defaultLabel: '告警',
      }
    default:
      return {
        row: 'border-sky-500/25 bg-sky-500/8 text-sky-100',
        badge: 'border-sky-500/35 bg-sky-500/18 text-sky-200',
        icon: Info,
        defaultLabel: '提示',
      }
  }
}

export function AuditBanner({
  report,
  title,
  defaultExpanded,
  onReaudit,
  reauditLabel,
  isReauditRunning = false,
  reauditCostUsd,
  reauditDisabled = false,
  reauditDisabledReason,
  apiKeyMissing = false,
  onApplySuggestedPrompt,
  applySuggestedPromptLabel = '填入微调指令',
  extraActions,
  emptyText = '尚未执行质量体检',
  hideWhenEmpty = false,
  className,
}: AuditBannerProps) {
  const initialOpen =
    defaultExpanded ??
    Boolean(report && report.verdict !== 'pass' && (report.issues.length > 0 || (report.suggestions?.length ?? 0) > 0))
  const [expanded, setExpanded] = useState(initialOpen)

  if (!report && hideWhenEmpty) return null

  const isFreeReaudit = reauditCostUsd === 0
  const effectiveReauditDisabled =
    reauditDisabled || isReauditRunning || (apiKeyMissing && !isFreeReaudit)
  const effectiveReauditReason =
    reauditDisabledReason ||
    (apiKeyMissing && !isFreeReaudit ? '配置 API Key 后可执行 AI 体检' : undefined)

  const renderReauditButton = () => {
    if (!onReaudit) return null
    const costSuffix =
      typeof reauditCostUsd === 'number' && Number.isFinite(reauditCostUsd)
        ? reauditCostUsd === 0
          ? ' ($0)'
          : ` (~${formatUsd(reauditCostUsd)})`
        : ''
    const labelText = isReauditRunning
      ? '体检中…'
      : `${reauditLabel ?? (report ? '重新体检' : '开始体检')}${costSuffix}`

    const btn = (
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={effectiveReauditDisabled}
        onClick={() => void onReaudit()}
        className="border-slate-700/90 bg-[#0D111A] text-slate-200 hover:border-cyan-400/50 hover:text-white"
      >
        {isReauditRunning ? (
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
        ) : (
          <RefreshCw className="size-3" aria-hidden="true" />
        )}
        <span className="tabular-nums">{labelText}</span>
      </Button>
    )

    if (effectiveReauditDisabled && effectiveReauditReason) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} className="inline-flex cursor-not-allowed">
              <span className="pointer-events-none inline-flex">{btn}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{effectiveReauditReason}</TooltipContent>
        </Tooltip>
      )
    }

    return btn
  }

  // Empty state (no audit report yet)
  if (!report) {
    return (
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111622] px-3 py-2 text-xs text-slate-300',
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
          <span className="font-medium text-slate-200">{title ?? '质量体检'}</span>
          <span className="truncate text-[11px] text-slate-400">{emptyText}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {extraActions}
          {renderReauditButton()}
        </div>
      </div>
    )
  }

  const displayTitle = title ?? report.title ?? AUDIT_KIND_TITLES[report.kind]
  const issueCount = report.issues.length
  const suggestionCount = report.suggestions?.length ?? 0
  const hasExpandableDetails =
    issueCount > 0 || suggestionCount > 0 || Boolean(report.suggestedPrompt)

  const containerTone =
    report.verdict === 'pass'
      ? 'border-emerald-500/35 bg-emerald-500/8'
      : report.verdict === 'warn'
        ? 'border-amber-500/40 bg-amber-500/9'
        : 'border-rose-500/40 bg-rose-500/10'

  const verdictBadgeVariant =
    report.verdict === 'pass'
      ? 'success'
      : report.verdict === 'warn'
        ? 'warning'
        : 'destructive'

  const verdictText =
    report.verdictLabel ??
    (report.verdict === 'pass' ? '通过' : report.verdict === 'warn' ? '告警' : '未通过')

  const VerdictIcon =
    report.verdict === 'pass'
      ? ShieldCheck
      : report.verdict === 'warn'
        ? AlertTriangle
        : ShieldAlert

  const verdictIconColor =
    report.verdict === 'pass'
      ? 'text-emerald-400'
      : report.verdict === 'warn'
        ? 'text-amber-300'
        : 'text-rose-400'

  return (
    <Collapsible
      open={expanded}
      onOpenChange={setExpanded}
      className={cn('rounded-lg border text-xs', containerTone, className)}
    >
      {/* Top Summary Header */}
      <div className="space-y-1.5 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {hasExpandableDetails ? (
              <CollapsibleTrigger asChild>
                <button
                  type="button"
                  aria-label={expanded ? '收起审计明细' : '展开审计明细'}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded text-left font-semibold text-slate-100 hover:text-white"
                >
                  {expanded ? (
                    <ChevronDown className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  )}
                  <VerdictIcon className={cn('size-3.5 shrink-0', verdictIconColor)} aria-hidden="true" />
                  <span>{displayTitle}</span>
                </button>
              </CollapsibleTrigger>
            ) : (
              <div className="inline-flex items-center gap-1.5 font-semibold text-slate-100">
                <VerdictIcon className={cn('size-3.5 shrink-0', verdictIconColor)} aria-hidden="true" />
                <span>{displayTitle}</span>
              </div>
            )}

            <Badge variant={verdictBadgeVariant} className="h-5 px-1.5 py-0 text-[10px] tabular-nums">
              {verdictText}
              {typeof report.score === 'number' ? ` · ${report.score}` : ''}
            </Badge>

            {issueCount > 0 && (
              <Badge
                variant="outline"
                className="h-5 border-slate-700 bg-slate-950/50 px-1.5 py-0 font-mono text-[10px] text-slate-200 tabular-nums"
              >
                {issueCount} 项问题
              </Badge>
            )}

            {report.auditedAt && (
              <span
                title={formatDateTime(report.auditedAt)}
                className="font-mono text-[10px] text-slate-400 tabular-nums"
              >
                {formatRelativeTime(report.auditedAt)}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {extraActions}
            {renderReauditButton()}
          </div>
        </div>

        {/* Metrics Strip */}
        {report.metrics && report.metrics.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums">
            {report.metrics.map((m, idx) => (
              <span
                key={`${m.label}-${idx}`}
                className="rounded border border-slate-800/90 bg-slate-950/65 px-1.5 py-0.5 text-slate-400"
              >
                {m.label}{' '}
                <strong className={cn('font-semibold', metricToneClass(m.tone))}>{m.value}</strong>
              </span>
            ))}
          </div>
        )}

        {/* Concise Summary Line */}
        {report.summary && (
          <p className="text-[11px] leading-relaxed text-slate-200/95">{report.summary}</p>
        )}
      </div>

      {/* Collapsible Detail Body */}
      {hasExpandableDetails && (
        <CollapsibleContent className="space-y-2 border-t border-slate-800/70 bg-[#0B0E14]/65 px-3 py-2.5">
          {report.issues.length > 0 && (
            <ul className="space-y-1.5">
              {report.issues.map((issue, idx) => {
                const style = severityRowStyle(issue.severity)
                const IssueIcon = style.icon
                return (
                  <li
                    key={issue.id ?? `${issue.severity}-${idx}`}
                    className={cn(
                      'flex flex-wrap items-start justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px]',
                      style.row
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <IssueIcon className="size-3 shrink-0" aria-hidden="true" />
                        <span
                          className={cn(
                            'rounded border px-1 py-0.5 text-[10px] leading-tight font-semibold',
                            style.badge
                          )}
                        >
                          {issue.severityLabel ?? style.defaultLabel}
                        </span>
                        {issue.tag && (
                          <span className="rounded bg-slate-900/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                            {issue.tag}
                          </span>
                        )}
                        <span className="leading-snug">{issue.message}</span>
                      </div>

                      {issue.fixHint && (
                        <p className="pl-4.5 text-[10px] leading-snug text-slate-300/85">
                          建议：{issue.fixHint}
                        </p>
                      )}
                    </div>

                    {issue.onFix && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={issue.onFix}
                        className="h-6 shrink-0 border-cyan-500/40 bg-cyan-500/12 px-2 text-[10px] text-cyan-200 hover:bg-cyan-500/22"
                      >
                        {issue.fixLabel ?? '修复'}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}

          {report.suggestions && report.suggestions.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                优化建议
              </div>
              <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-slate-300">
                {report.suggestions.map((tip, idx) => (
                  <li key={idx}>{tip}</li>
                ))}
              </ul>
            </div>
          )}

          {report.suggestedPrompt && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-cyan-500/25 bg-cyan-500/8 px-2.5 py-1.5 text-[11px]">
              <span className="min-w-0 flex-1 text-slate-200">
                <strong className="font-semibold text-cyan-200">推荐微调：</strong>
                {report.suggestedPrompt}
              </span>
              {onApplySuggestedPrompt && !apiKeyMissing && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onApplySuggestedPrompt(report.suggestedPrompt!)}
                  className="h-6 shrink-0 border-cyan-400/45 bg-cyan-500/15 px-2 text-[10px] text-cyan-100 hover:bg-cyan-500/25"
                >
                  <Wand2 className="size-3" aria-hidden="true" />
                  <span>{applySuggestedPromptLabel}</span>
                </Button>
              )}
            </div>
          )}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}
