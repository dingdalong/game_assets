import { useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  GitBranch,
  ImagePlus,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react'
import {
  computeCanonicalBodyPx,
  normalizeStyleCapabilities,
  PERSPECTIVE_LABELS_ZH,
  resolveWorldMetrics,
  STYLE_ACCENT_OPTIONS,
  STYLE_GENRE_OPTIONS,
  STYLE_LIGHTING_OPTIONS,
  STYLE_MEDIUM_OPTIONS,
  STYLE_MOOD_OPTIONS,
  type PerspectiveMode,
  type SpriteSize,
  type StyleArtRoute,
  type StyleBible,
  type StyleCapabilities,
  type StyleFusionSpec,
  type StylePack,
  type StyleTechSpecs,
  type WorldMetricsSpec,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { cn } from '@/lib/utils'
import {
  BIBLE_ADVANCED_FIELDS,
  countPackOverrides,
  isStyleChassisLocked,
  isStyleReferenced,
  PERSPECTIVE_OPTIONS,
  summarizeStyleCapabilitiesPills,
  type OverrideRevertSection,
} from '../styleHelpers'
import type { StyleReferenceItem } from '../inspector/StyleParamsTab'
import { StyleCapabilitiesTab } from '../inspector/StyleCapabilitiesTab'

export interface ExtractCharacterOption {
  gameId: string
  gameName: string
  characterId: string
  characterName: string
}

export interface ConfigureStepProps {
  pack: StylePack
  references: readonly StyleReferenceItem[]
  characterOptions: readonly ExtractCharacterOption[]
  demoMode: boolean
  isJobRunning: boolean
  uploadingRef: boolean
  extractJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onNameChange: (name: string) => void
  onFusionNoteChange: (note: string) => void
  onPatchFusionAndTech: (
    fusionPatch: Partial<StyleFusionSpec>,
    techPatch?: Partial<StyleTechSpecs>,
    forceRecompileAllBible?: boolean
  ) => void
  onPatchBibleField: <K extends keyof StyleBible>(key: K, value: StyleBible[K]) => void
  onAddBlacklistTag: (tag: string) => void
  onRemoveBlacklistTag: (tag: string) => void
  onPatchCapabilities: (
    patch: Partial<Omit<StyleCapabilities, 'outputMode' | 'upscaleMode'>>
  ) => void
  onResetCapabilitiesDefault: () => void
  onRevertOverrideSection: (section: OverrideRevertSection) => Promise<void>
  onSelectStylePack: (styleId: string) => void
  onUploadReferenceFiles: (files: FileList) => Promise<void>
  onRemoveReference: (refId: string) => Promise<void>
  onExtractStyle: (params: {
    referenceIds?: string[]
    characterRef?: { gameId: string; characterId: string }
    fusionNote?: string
    preferredArtRoute?: StyleArtRoute
  }) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onOpenCapabilitiesInspector?: () => void
}

export function ConfigureStep({
  pack,
  references,
  characterOptions,
  demoMode,
  isJobRunning,
  uploadingRef,
  extractJob,
  activeJobs,
  onNameChange,
  onFusionNoteChange,
  onPatchFusionAndTech,
  onPatchBibleField,
  onAddBlacklistTag,
  onRemoveBlacklistTag,
  onPatchCapabilities,
  onResetCapabilitiesDefault,
  onRevertOverrideSection,
  onSelectStylePack,
  onUploadReferenceFiles,
  onRemoveReference,
  onExtractStyle,
  onCancelJob,
  onOpenCapabilitiesInspector,
}: ConfigureStepProps) {
  const [sourceMode, setSourceMode] = useState<'fusion' | 'extract'>('fusion')
  const [selectedCharKey, setSelectedCharKey] = useState('')
  const [newBlacklistTag, setNewBlacklistTag] = useState('')
  const [bibleExpanded, setBibleExpanded] = useState(false)
  const [capsInlineExpanded, setCapsInlineExpanded] = useState(false)
  const [submittingExtract, setSubmittingExtract] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const isDerived = Boolean(pack.parentStylePackId)
  const referencedGames = pack.referencedGames ?? []
  const childStylePacks = pack.childStylePacks ?? []
  const isReferenced = isStyleReferenced(pack)
  const isChassisLocked = isStyleChassisLocked(pack)
  const overrideCount = useMemo(() => countPackOverrides(pack.overrides), [pack.overrides])

  const resolvedCapabilities = useMemo(
    () =>
      normalizeStyleCapabilities(
        pack.fusion.artRoute,
        pack.capabilities,
        pack.techSpecs.defaultSpriteSize
      ),
    [pack.fusion.artRoute, pack.capabilities, pack.techSpecs.defaultSpriteSize]
  )

  const routeMediums = useMemo(
    () => STYLE_MEDIUM_OPTIONS.filter((m) => m.route === pack.fusion.artRoute),
    [pack.fusion.artRoute]
  )

  const sizeOptions: SpriteSize[] = resolvedCapabilities.allowedSpriteSizes
  const tileUnitOptions = pack.fusion.artRoute === 'pixel' ? [16, 32, 48, 64] : [32, 64, 128]
  const capabilityPills = useMemo(
    () =>
      summarizeStyleCapabilitiesPills(
        pack.fusion.artRoute,
        pack.capabilities,
        pack.techSpecs.defaultSpriteSize
      ),
    [pack.fusion.artRoute, pack.capabilities, pack.techSpecs.defaultSpriteSize]
  )

  const selectedChar = useMemo(() => {
    if (!selectedCharKey) return null
    return (
      characterOptions.find((c) => `${c.gameId}::${c.characterId}` === selectedCharKey) ?? null
    )
  }, [characterOptions, selectedCharKey])

  const canExtract = references.length > 0 || Boolean(selectedChar)

  const handleSubmitExtract = async () => {
    if (!canExtract || demoMode) return
    setSubmittingExtract(true)
    try {
      await onExtractStyle({
        referenceIds: !selectedChar ? references.slice(0, 3).map((r) => r.id) : undefined,
        characterRef: selectedChar
          ? { gameId: selectedChar.gameId, characterId: selectedChar.characterId }
          : undefined,
        fusionNote: pack.fusion.fusionNote,
        preferredArtRoute: pack.fusion.artRoute,
      })
    } finally {
      setSubmittingExtract(false)
    }
  }

  const wm = resolveWorldMetrics(pack, pack.fusion.artRoute === 'pixel')
  const stdBodyPx = computeCanonicalBodyPx(pack.techSpecs.defaultSpriteSize, wm, 1.0)
  const patchWm = (partial: Partial<WorldMetricsSpec>) => {
    const nextWm: WorldMetricsSpec = { ...wm, ...partial }
    onPatchFusionAndTech({}, { tileUnitPx: nextWm.tileUnitPx, worldMetrics: nextWm })
  }

  return (
    <div className="space-y-4 p-4">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            setSelectedCharKey('')
            void onUploadReferenceFiles(e.target.files)
          }
          e.target.value = ''
        }}
      />

      {/* Style Pack Name Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div className="flex min-w-[220px] flex-1 flex-wrap items-center gap-2.5">
          <div className="min-w-[200px] flex-1">
            <label htmlFor="style-pack-name" className="sr-only">
              风格包名称
            </label>
            <input
              id="style-pack-name"
              type="text"
              value={pack.name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="输入本游戏风格包名称，如：东方水墨仙侠 v1"
              className="w-full max-w-md rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1 text-sm font-semibold text-white outline-none transition-colors focus-visible:border-amber-400"
            />
          </div>
          {pack.sourceSummary && (
            <span className="text-[11px] text-slate-400">来源：{pack.sourceSummary}</span>
          )}
        </div>

        <div
          role="group"
          aria-label="风格设定方式"
          className="inline-flex shrink-0 items-center rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={sourceMode === 'fusion'}
            onClick={() => setSourceMode('fusion')}
            className={cn(
              'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
              sourceMode === 'fusion'
                ? 'bg-amber-500/20 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            三层自由融合
          </button>
          <button
            type="button"
            aria-pressed={sourceMode === 'extract'}
            onClick={() => setSourceMode('extract')}
            className={cn(
              'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
              sourceMode === 'extract'
                ? 'bg-amber-500/20 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            参考图反推（防抄）
          </button>
        </div>
      </section>

      {/* Inheritance Chain Banner */}
      {isDerived && (
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-violet-500/35 bg-violet-950/20 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 text-violet-100">
            <GitBranch className="size-3.5 shrink-0 text-violet-300" aria-hidden="true" />
            <span className="font-semibold">继承链：</span>
            {(pack.ancestorChain ?? []).map((anc) => (
              <span key={anc.id} className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSelectStylePack(anc.id)}
                  className="cursor-pointer rounded border border-violet-400/35 bg-violet-500/15 px-2 py-0.5 text-[11px] font-medium text-violet-100 hover:bg-violet-500/25"
                >
                  {anc.name}
                </button>
                <span className="text-slate-500">→</span>
              </span>
            ))}
            <span className="rounded border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
              {pack.name}（当前）
            </span>
            <span className="ml-1 text-[11px] text-slate-300">
              {overrideCount > 0
                ? `已覆写 ${overrideCount} 项差异，其余字段与父风格实时同步`
                : '尚未覆写任何字段（100% 实时继承父风格与标杆图）'}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
            <Lock className="size-3 text-violet-300" aria-hidden="true" />
            <span>底盘（高清 2D / 像素路线 + 视角）继承自父风格，不可单独切换</span>
          </span>
        </section>
      )}

      {/* Layered Chassis-Lock Banner */}
      {isReferenced && (
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-950/18 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-amber-100">
            <Lock className="size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span className="font-semibold">分层底盘保护已启用：</span>
            {referencedGames.length > 0 && (
              <span className="text-[11px] text-slate-200">
                正被 <strong className="text-amber-200">{referencedGames.length}</strong> 个游戏项目使用（
                {referencedGames.map((g) => g.name).join('、')}）
              </span>
            )}
            {childStylePacks.length > 0 && (
              <span className="inline-flex flex-wrap items-center gap-1 text-[11px] text-slate-200">
                <span>被 {childStylePacks.length} 个子风格继承：</span>
                {childStylePacks.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onSelectStylePack(ch.id)}
                    className="cursor-pointer rounded border border-violet-500/35 bg-violet-500/12 px-1.5 py-0.5 text-[10px] text-violet-200 hover:bg-violet-500/22"
                  >
                    {ch.name}
                  </button>
                ))}
              </span>
            )}
          </div>
          <span className="text-[11px] text-slate-400">
            锁定底盘路线/视角且禁止删除；同路线画风配方与后期能力开关可随时调整并自动同步。
          </span>
        </section>
      )}

      {/* Optional Reference Extraction Card */}
      {sourceMode === 'extract' && (
        <section className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-950/15 p-4">
          <div className="space-y-0.5">
            <h2 className="text-xs font-semibold text-amber-200">
              上传 1~3 张风格参考图，或选一个已有标杆角色反推纯画法
            </h2>
            <p className="text-[11px] text-slate-400">
              参考图先通过二进制上传保存到风格库；AI 只提取笔触、描边、打光与比例尺，并自动把原图的服装/发型/武器列进「防抄内容黑名单」。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isJobRunning || uploadingRef || references.length >= 3}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0D111A] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-400/50 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {uploadingRef ? (
                <Loader2 className="size-3.5 animate-spin text-amber-300" aria-hidden="true" />
              ) : (
                <ImagePlus className="size-3.5" aria-hidden="true" />
              )}
              <span>上传参考图 ({references.length}/3)</span>
            </button>

            {characterOptions.length > 0 && (
              <select
                aria-label="从已有角色定妆图提取风格"
                value={selectedCharKey}
                onChange={(e) => setSelectedCharKey(e.target.value)}
                className="max-w-[260px] cursor-pointer rounded-lg border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-200 outline-none focus-visible:border-amber-400"
              >
                <option value="">或从已有游戏角色选定妆图…</option>
                {characterOptions.map((c) => {
                  const val = `${c.gameId}::${c.characterId}`
                  return (
                    <option key={val} value={val}>
                      {c.characterName}（{c.gameName}）
                    </option>
                  )
                })}
              </select>
            )}
          </div>

          {references.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {references.map((ref, idx) => (
                <div
                  key={ref.id}
                  className="relative size-16 overflow-hidden rounded-lg border border-slate-700 bg-[#0D111A]"
                >
                  <img
                    src={ref.url}
                    alt={ref.label || `参考图 ${idx + 1}`}
                    className="size-full object-contain"
                  />
                  <button
                    type="button"
                    aria-label={`移除参考图 ${idx + 1}`}
                    onClick={() => void onRemoveReference(ref.id)}
                    className="absolute top-0.5 right-0.5 cursor-pointer rounded bg-slate-950/85 p-0.5 text-slate-300 hover:text-rose-300"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="extract-fusion-note" className="text-[11px] font-medium text-slate-300">
              融合 / 强调方向（选填）
            </label>
            <input
              id="extract-fusion-note"
              type="text"
              value={pack.fusion.fusionNote || ''}
              onChange={(e) => onFusionNoteChange(e.target.value)}
              placeholder="例：保留图 1 干净赛璐璐描边，但融入东方仙侠青绿矿石质感与克制饱和度"
              className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
            />
          </div>

          <GenerateButton
            label="AI 反推纯画风并剥离内容"
            icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
            estimatedCostUsd={0.002}
            demoMode={demoMode}
            submitting={submittingExtract}
            job={extractJob}
            requestedLocks={[`style:${pack.id}`]}
            activeJobs={activeJobs}
            disabled={!canExtract}
            disabledReason={!canExtract ? '请先上传至少 1 张参考图，或选择一个已有角色定妆图' : undefined}
            onClick={handleSubmitExtract}
            onCancel={extractJob ? () => onCancelJob(extractJob.id) : undefined}
            variant="primary"
            size="sm"
          />
        </section>
      )}

      {/* Main 2-Column Configuration Area */}
      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-12">
        {/* LEFT COLUMN: 3-Layer Orthogonal Fusion & World Metrics */}
        <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 2xl:col-span-6">
          {/* Layer 1: Rendering Medium */}
          <div className="space-y-2.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-cyan-200">
                  ① 表现画法（Medium · 全游戏锁死工艺）
                </span>
                {isDerived &&
                  (pack.overrides?.fusion?.primaryMedium !== undefined ||
                  pack.overrides?.fusion?.secondaryAccent !== undefined ||
                  pack.overrides?.fusion?.mediumPrimaryWeight !== undefined ? (
                    <button
                      type="button"
                      disabled={isJobRunning}
                      onClick={() => void onRevertOverrideSection('medium')}
                      className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                    >
                      已覆写 · 恢复继承
                    </button>
                  ) : (
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-400">
                      继承自父风格
                    </span>
                  ))}
              </div>

              <div
                className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#111622] p-0.5 text-[11px]"
                title={
                  isChassisLocked
                    ? '底盘路线已锁定；如需切换高清 2D / 像素路线请点击右侧「独立复制」或「脱离继承」'
                    : undefined
                }
              >
                {isChassisLocked && <Lock className="ml-1 size-3 text-amber-300" aria-hidden="true" />}
                {(
                  [
                    { id: 'hd_2d', label: '高清 2D' },
                    { id: 'pixel', label: '像素艺术' },
                  ] as const
                ).map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    disabled={isChassisLocked && pack.fusion.artRoute !== rt.id}
                    aria-pressed={pack.fusion.artRoute === rt.id}
                    onClick={() => {
                      if (!isChassisLocked) onPatchFusionAndTech({ artRoute: rt.id })
                    }}
                    className={cn(
                      'rounded px-2.5 py-0.5 font-medium transition-colors',
                      pack.fusion.artRoute === rt.id
                        ? 'bg-cyan-500/20 text-cyan-200'
                        : isChassisLocked
                          ? 'cursor-not-allowed text-slate-600'
                          : 'cursor-pointer text-slate-400 hover:text-slate-200'
                    )}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {routeMediums.map((m) => {
                const active = pack.fusion.primaryMedium === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onPatchFusionAndTech({ primaryMedium: m.id })}
                    className={cn(
                      'cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors',
                      active
                        ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="mt-0.5 text-[10px] text-slate-400">{m.desc}</div>
                  </button>
                )
              })}
            </div>

            <div className="space-y-1.5 border-t border-slate-800/70 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-400">叠加辅风味（可选 · 防同层打架）</span>
                {pack.fusion.secondaryAccent !== 'none' && (
                  <span className="font-mono text-cyan-300 tabular-nums">
                    主 {pack.fusion.mediumPrimaryWeight}% / 辅{' '}
                    {100 - pack.fusion.mediumPrimaryWeight}%
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {STYLE_ACCENT_OPTIONS.map((a) => {
                  const active = pack.fusion.secondaryAccent === a.id
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onPatchFusionAndTech({ secondaryAccent: a.id })}
                      title={a.desc}
                      className={cn(
                        'cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                        active
                          ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                          : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {a.label}
                    </button>
                  )
                })}
              </div>
              {pack.fusion.secondaryAccent !== 'none' && (
                <input
                  type="range"
                  aria-label="主画法与辅风味融合权重"
                  min={60}
                  max={90}
                  step={5}
                  value={pack.fusion.mediumPrimaryWeight}
                  onChange={(e) =>
                    onPatchFusionAndTech({ mediumPrimaryWeight: Number(e.target.value) })
                  }
                  className="w-full"
                />
              )}
            </div>
          </div>

          {/* Layer 2: Worldbuilding Genre Fusion */}
          <div className="space-y-2.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-amber-200">
                  ② 世界观题材（Genre · 支持双题材跨界融合）
                </span>
                {isDerived &&
                  (pack.overrides?.fusion?.primaryGenre !== undefined ||
                  pack.overrides?.fusion?.secondaryGenre !== undefined ||
                  pack.overrides?.fusion?.genrePrimaryWeight !== undefined ? (
                    <button
                      type="button"
                      disabled={isJobRunning}
                      onClick={() => void onRevertOverrideSection('genre')}
                      className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                    >
                      已覆写 · 恢复继承
                    </button>
                  ) : (
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-400">
                      继承自父风格
                    </span>
                  ))}
              </div>
              {pack.fusion.secondaryGenre !== 'none' && (
                <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                  主 {pack.fusion.genrePrimaryWeight}% / 混搭 {100 - pack.fusion.genrePrimaryWeight}%
                </span>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {STYLE_GENRE_OPTIONS.map((g) => {
                const active = pack.fusion.primaryGenre === g.id
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      onPatchFusionAndTech({
                        primaryGenre: g.id,
                        secondaryGenre:
                          pack.fusion.secondaryGenre === g.id ? 'none' : pack.fusion.secondaryGenre,
                      })
                    }
                    title={g.desc}
                    className={cn(
                      'cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'border-amber-400/60 bg-amber-500/18 text-amber-100'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    {g.label}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-800/70 pt-2">
              <label htmlFor="secondary-genre-select" className="text-[11px] text-slate-400">
                混搭第二题材（如仙侠+赛博）
              </label>
              <select
                id="secondary-genre-select"
                value={pack.fusion.secondaryGenre}
                onChange={(e) =>
                  onPatchFusionAndTech({
                    secondaryGenre: e.target.value as StyleFusionSpec['secondaryGenre'],
                  })
                }
                className="cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-xs text-slate-200 outline-none focus-visible:border-amber-400"
              >
                <option value="none">不混搭（单一纯正题材）</option>
                {STYLE_GENRE_OPTIONS.filter((g) => g.id !== pack.fusion.primaryGenre).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.label}（{g.desc}）
                  </option>
                ))}
              </select>
            </div>
            {pack.fusion.secondaryGenre !== 'none' && (
              <input
                type="range"
                aria-label="主题材与混搭题材权重"
                min={55}
                max={85}
                step={5}
                value={pack.fusion.genrePrimaryWeight}
                onChange={(e) =>
                  onPatchFusionAndTech({ genrePrimaryWeight: Number(e.target.value) })
                }
                className="w-full"
              />
            )}
          </div>

          {/* Layer 3: Mood, Lighting & Unified World Metrics Ruler */}
          <div className="space-y-3 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-200">
                ③ 光影基调与全游戏比例尺（Mood & Scale）
              </span>
              {isDerived && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(pack.overrides?.fusion?.lightingAngle !== undefined ||
                    pack.overrides?.fusion?.mood !== undefined) && (
                    <button
                      type="button"
                      disabled={isJobRunning}
                      onClick={() => void onRevertOverrideSection('mood_lighting')}
                      className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                    >
                      光影已覆写 · 恢复继承
                    </button>
                  )}
                  {pack.overrides?.techSpecs && Object.keys(pack.overrides.techSpecs).length > 0 && (
                    <button
                      type="button"
                      disabled={isJobRunning}
                      onClick={() => void onRevertOverrideSection('techSpecs')}
                      className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                    >
                      标尺已覆写 · 恢复继承
                    </button>
                  )}
                  {pack.overrides?.fusion?.lightingAngle === undefined &&
                    pack.overrides?.fusion?.mood === undefined &&
                    !pack.overrides?.techSpecs && (
                      <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-400">
                        继承自父风格
                      </span>
                    )}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-slate-400">全游戏统一主光方向</span>
              <div className="grid grid-cols-3 gap-1.5">
                {STYLE_LIGHTING_OPTIONS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    aria-pressed={pack.fusion.lightingAngle === l.id}
                    onClick={() => onPatchFusionAndTech({ lightingAngle: l.id })}
                    title={l.desc}
                    className={cn(
                      'cursor-pointer rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors',
                      pack.fusion.lightingAngle === l.id
                        ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-[11px] text-slate-400">色彩与阴影色温基调</span>
              <div className="flex flex-wrap gap-1.5">
                {STYLE_MOOD_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={pack.fusion.mood === m.id}
                    onClick={() => onPatchFusionAndTech({ mood: m.id })}
                    title={m.desc}
                    className={cn(
                      'cursor-pointer rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                      pack.fusion.mood === m.id
                        ? 'border-emerald-400/55 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 border-t border-slate-800/70 pt-2.5 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="style-persp" className="flex items-center gap-1 text-[11px] text-slate-400">
                  <span>全游戏标准视角</span>
                  {isChassisLocked && <Lock className="size-2.5 text-amber-300" aria-hidden="true" />}
                </label>
                <select
                  id="style-persp"
                  disabled={isChassisLocked}
                  title={
                    isChassisLocked
                      ? '视角属于底盘结构，已锁定；如需切换视角请使用「独立复制」新建风格'
                      : undefined
                  }
                  value={pack.techSpecs.perspective}
                  onChange={(e) =>
                    onPatchFusionAndTech({}, { perspective: e.target.value as PerspectiveMode })
                  }
                  className={cn(
                    'w-full rounded-md border border-slate-800 bg-[#111622] px-2 py-1 text-xs outline-none focus-visible:border-cyan-400',
                    isChassisLocked ? 'cursor-not-allowed text-slate-500' : 'cursor-pointer text-slate-200'
                  )}
                >
                  {PERSPECTIVE_OPTIONS.map((p) => (
                    <option key={p} value={p}>
                      {PERSPECTIVE_LABELS_ZH[p]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="style-char-size" className="text-[11px] text-slate-400">
                  标准角色输出尺寸
                </label>
                <select
                  id="style-char-size"
                  value={pack.techSpecs.defaultSpriteSize}
                  onChange={(e) =>
                    onPatchFusionAndTech({}, { defaultSpriteSize: Number(e.target.value) as SpriteSize })
                  }
                  className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                >
                  {sizeOptions.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}×{sz}px
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="style-tile-unit" className="text-[11px] text-slate-400">
                  场景地砖比例尺 (PPU)
                </label>
                <select
                  id="style-tile-unit"
                  value={pack.techSpecs.tileUnitPx}
                  onChange={(e) => {
                    const nextTile = Number(e.target.value)
                    onPatchFusionAndTech(
                      {},
                      { tileUnitPx: nextTile, worldMetrics: { ...wm, tileUnitPx: nextTile } }
                    )
                  }}
                  className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-xs text-slate-200 outline-none focus-visible:border-cyan-400"
                >
                  {tileUnitOptions.map((u) => (
                    <option key={u} value={u}>
                      {u}×{u}px / 格
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Unified 3-Layer World Metrics Ruler */}
            <div className="space-y-2.5 rounded-lg border border-amber-500/25 bg-amber-950/12 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-amber-200">
                  统一世界标尺（角色 / 场景道具 / UI 屏幕三层联动）
                </span>
                <span className="font-mono text-[10px] text-emerald-300 tabular-nums">
                  1.0H 成人净高 = {stdBodyPx}px（占 {pack.techSpecs.defaultSpriteSize}px 格{' '}
                  {Math.round(wm.heroBodyFillRatio * 100)}%）
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="space-y-1">
                  <label htmlFor="wm-fill-ratio" className="text-[10px] text-slate-400">
                    单帧人物净高占比
                  </label>
                  <select
                    id="wm-fill-ratio"
                    value={String(wm.heroBodyFillRatio)}
                    onChange={(e) => patchWm({ heroBodyFillRatio: Number(e.target.value) })}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                  >
                    <option value="0.55">55%（大武器余量）</option>
                    <option value="0.625">62.5%（高清推荐）</option>
                    <option value="0.667">66.7%（像素推荐）</option>
                    <option value="0.72">72%（紧凑满格）</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="wm-scene-heroes" className="text-[10px] text-slate-400">
                    场景纵深（标准人高）
                  </label>
                  <select
                    id="wm-scene-heroes"
                    value={String(wm.sceneHeightHeroes)}
                    onChange={(e) => patchWm({ sceneHeightHeroes: Number(e.target.value) })}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                  >
                    <option value="3.5">3.5×H（近景特写）</option>
                    <option value="4.5">4.5×H（标准 RPG）</option>
                    <option value="6">6.0×H（大地图俯视）</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="wm-tile-span" className="text-[10px] text-slate-400">
                    单块地砖跨格数
                  </label>
                  <select
                    id="wm-tile-span"
                    value={String(wm.tileSpanUnits)}
                    onChange={(e) => patchWm({ tileSpanUnits: Number(e.target.value) })}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                  >
                    <option value="2">2×2 地砖</option>
                    <option value="4">4×4 地砖（推荐）</option>
                    <option value="6">6×6 大地砖</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="wm-icon-fill" className="text-[10px] text-slate-400">
                    图标安全区占比 (L3)
                  </label>
                  <select
                    id="wm-icon-fill"
                    value={String(wm.iconFillRatio)}
                    onChange={(e) => patchWm({ iconFillRatio: Number(e.target.value) })}
                    className="w-full cursor-pointer rounded border border-slate-800 bg-[#111622] px-1.5 py-1 font-mono text-[11px] text-slate-200"
                  >
                    <option value="0.72">72%（宽松边距）</option>
                    <option value="0.78">78%（RPG 推荐）</option>
                    <option value="0.84">84%（饱满紧凑）</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
                <span>
                  L1 角色：锁死跨动作净高 {stdBodyPx}px（1格={wm.tileUnitPx}px，成人≈
                  {wm.heroHeightTiles}格）
                </span>
                <span>
                  L3 UI 屏幕空间：{wm.uiRefWidth}×{wm.uiRefHeight}（与世界 PPU 独立解耦）
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Visual Grammar StyleBible, Anti-Copy Blacklist & Capabilities Summary */}
        <section className="space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 2xl:col-span-6">
          {/* Visual Grammar Zone */}
          <div className="space-y-2.5 rounded-lg border border-cyan-500/25 bg-[#0D111A] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="size-4 text-cyan-300" aria-hidden="true" />
                <h2 className="text-xs font-semibold text-cyan-200">
                  保留的「视觉语法」（全游戏统一 · 只管怎么画）
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {isDerived &&
                  pack.overrides?.bible &&
                  Object.keys(pack.overrides.bible).some((k) => k !== 'excludedContentTags') && (
                    <button
                      type="button"
                      disabled={isJobRunning}
                      onClick={() => void onRevertOverrideSection('bible')}
                      className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                    >
                      已覆写 · 恢复继承
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => onPatchFusionAndTech({}, {}, true)}
                  title="按左侧三层参数重新编译右侧标准画风文案（保留防抄黑名单）"
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] text-slate-300 transition-colors hover:border-cyan-400/50 hover:text-cyan-200"
                >
                  <RotateCcw className="size-3" aria-hidden="true" />
                  <span>按左侧重生成文案 ($0)</span>
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="space-y-1">
                <label htmlFor="sb-craft" className="text-[11px] font-medium text-slate-300">
                  渲染媒介与笔触工艺
                </label>
                <textarea
                  id="sb-craft"
                  rows={2}
                  value={pack.bible.renderingCraft}
                  onChange={(e) => onPatchBibleField('renderingCraft', e.target.value)}
                  className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="sb-linework" className="text-[11px] font-medium text-slate-300">
                    描边与轮廓规则
                  </label>
                  <textarea
                    id="sb-linework"
                    rows={2}
                    value={pack.bible.lineworkRules}
                    onChange={(e) => onPatchBibleField('lineworkRules', e.target.value)}
                    className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sb-lighting" className="text-[11px] font-medium text-slate-300">
                    打光角度与阴影色温
                  </label>
                  <textarea
                    id="sb-lighting"
                    rows={2}
                    value={pack.bible.lightingAndShading}
                    onChange={(e) => onPatchBibleField('lightingAndShading', e.target.value)}
                    className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="sb-motifs" className="text-[11px] font-medium text-slate-300">
                  世界观装饰母题（不含单一角色服饰）
                </label>
                <textarea
                  id="sb-motifs"
                  rows={2}
                  value={pack.bible.worldMotifs}
                  onChange={(e) => onPatchBibleField('worldMotifs', e.target.value)}
                  className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                />
              </div>

              <button
                type="button"
                aria-expanded={bibleExpanded}
                onClick={() => setBibleExpanded((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-cyan-200"
              >
                {bibleExpanded ? (
                  <ChevronUp className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                )}
                <span>
                  {bibleExpanded ? '收起进阶视觉规范' : '展开进阶视觉规范（比例/材质/明度分层/禁用项）'}
                </span>
              </button>

              {bibleExpanded && (
                <div className="space-y-2 border-t border-slate-800/80 pt-2">
                  {BIBLE_ADVANCED_FIELDS.map((field) => (
                    <div key={field.id} className="space-y-1">
                      <label htmlFor={`sb-${field.id}`} className="text-[11px] font-medium text-slate-400">
                        {field.label}
                      </label>
                      <textarea
                        id={`sb-${field.id}`}
                        rows={2}
                        value={pack.bible[field.id]}
                        onChange={(e) => onPatchBibleField(field.id, e.target.value)}
                        className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs leading-relaxed text-slate-200 outline-none focus-visible:border-cyan-400"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Anti-Copy Content Blacklist Firewall */}
          <div className="space-y-2.5 rounded-lg border border-rose-500/30 bg-rose-950/12 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="size-4 text-rose-300" aria-hidden="true" />
                <h2 className="text-xs font-semibold text-rose-200">
                  防抄内容黑名单（自动剥离原图主体 · 严禁继承）
                </h2>
              </div>
              {isDerived && pack.overrides?.bible?.excludedContentTags !== undefined && (
                <button
                  type="button"
                  disabled={isJobRunning}
                  onClick={() => void onRevertOverrideSection('blacklist')}
                  className="cursor-pointer rounded border border-amber-500/35 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/22"
                >
                  已覆写 · 恢复继承
                </button>
              )}
            </div>
            <p className="text-[11px] leading-relaxed text-slate-400">
              从参考图反推时，原图的具体发型、披风、武器、配色会被自动隔离在这里；生成新角色或场景时系统会自动屏蔽，确保「只学画法，绝不抄内容」。
            </p>

            <div className="flex flex-wrap gap-1.5">
              {pack.bible.excludedContentTags.length === 0 ? (
                <span className="text-[11px] text-slate-500">
                  暂无隔离词（纯三层融合无需隔离；参考图反推后会自动填入，也可手动补充）
                </span>
              ) : (
                pack.bible.excludedContentTags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-200"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      aria-label={`移除防抄词 ${tag}`}
                      onClick={() => onRemoveBlacklistTag(tag)}
                      className="cursor-pointer rounded p-0.5 text-rose-300/80 hover:bg-rose-500/20 hover:text-white"
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))
              )}
            </div>

            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                if (!newBlacklistTag.trim()) return
                onAddBlacklistTag(newBlacklistTag)
                setNewBlacklistTag('')
              }}
            >
              <input
                type="text"
                value={newBlacklistTag}
                onChange={(e) => setNewBlacklistTag(e.target.value)}
                placeholder="手动补充严禁抄袭的内容词，回车添加（例：红色披风）"
                className="flex-1 rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-rose-400"
              />
              <button
                type="submit"
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>加入黑名单</span>
              </button>
            </form>
          </div>

          {/* Layer 4: Capabilities Contract Summary & Inline Expandable Editor */}
          <div className="space-y-2.5 rounded-lg border border-indigo-500/30 bg-indigo-950/12 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <SlidersHorizontal className="size-4 text-indigo-300" aria-hidden="true" />
                <h2 className="text-xs font-semibold text-indigo-200">
                  ④ 后期能力契约（StyleCapabilities · 硬控下游工坊）
                </h2>
              </div>
              <div className="flex items-center gap-1.5">
                {onOpenCapabilitiesInspector && (
                  <button
                    type="button"
                    onClick={onOpenCapabilitiesInspector}
                    className="cursor-pointer rounded border border-indigo-500/35 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-200 hover:bg-indigo-500/25"
                  >
                    在右侧检视器编辑
                  </button>
                )}
                <button
                  type="button"
                  aria-expanded={capsInlineExpanded}
                  onClick={() => setCapsInlineExpanded((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#0D111A] px-2 py-0.5 text-[10px] text-slate-300 hover:border-indigo-400/50 hover:text-indigo-200"
                >
                  {capsInlineExpanded ? (
                    <>
                      <ChevronUp className="size-3" aria-hidden="true" />
                      <span>收起开关</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="size-3" aria-hidden="true" />
                      <span>展开精细开关</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {capabilityPills.map((pill) => (
                <span
                  key={pill}
                  className="rounded border border-indigo-500/30 bg-[#0D111A] px-2 py-0.5 font-mono text-[10px] text-indigo-200"
                >
                  {pill}
                </span>
              ))}
            </div>

            {capsInlineExpanded && (
              <div className="border-t border-indigo-500/20 pt-3">
                <StyleCapabilitiesTab
                  pack={pack}
                  disabled={isJobRunning}
                  onPatchCapabilities={onPatchCapabilities}
                  onResetRouteDefault={onResetCapabilitiesDefault}
                  onRevertOverride={
                    isDerived ? () => onRevertOverrideSection('capabilities') : undefined
                  }
                />
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
