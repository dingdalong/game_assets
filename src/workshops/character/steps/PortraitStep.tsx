import { useState } from 'react'
import {
  ArrowRight,
  Download,
  Expand,
  Image as ImageIcon,
  Link2,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  CHARACTER_PORTRAIT_PRESETS,
  estimateImageUnitUsd,
  type CharacterPortraitKind,
  type GeminiImageSize,
  type StylePack,
} from '@shared/types'
import type { CharacterPortraitView } from '@shared/character'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export interface PortraitStepProps {
  characterId: string | null
  characterName: string
  characterPrompt: string
  hasMaster: boolean
  portraits: readonly CharacterPortraitView[]
  boundStylePack: StylePack | null
  imageSize: GeminiImageSize
  demoMode: boolean
  portraitJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onGeneratePortrait: (params: {
    portraitId?: string
    kind: CharacterPortraitKind
    label: string
    prompt: string
  }) => Promise<void>
  onDeletePortrait: (portraitId: string) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onGoToMaster: () => void
}

const PORTRAIT_KIND_LABELS: Record<CharacterPortraitKind, string> = {
  full_body: '全身立绘 (3:4)',
  bust: '半身对话立绘 (1:1)',
  expression: '表情差分立绘 (1:1)',
}

export function PortraitStep({
  characterId,
  characterName,
  characterPrompt,
  hasMaster,
  portraits,
  boundStylePack,
  imageSize,
  demoMode,
  portraitJob,
  activeJobs,
  onGeneratePortrait,
  onDeletePortrait,
  onCancelJob,
  onGoToMaster,
}: PortraitStepProps) {
  const [selectedPresetId, setSelectedPresetId] = useState<string>('full_body')
  const [kind, setKind] = useState<CharacterPortraitKind>('full_body')
  const [label, setLabel] = useState('全身立绘')
  const [prompt, setPrompt] = useState(CHARACTER_PORTRAIT_PRESETS[0].prompt)
  const [submitting, setSubmitting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<CharacterPortraitView | null>(null)

  const isDualRouteHdPortrait =
    boundStylePack?.techSpecs.artRoute === 'pixel' &&
    boundStylePack?.techSpecs.portraitRoute === 'hd_illustration'
  const isPixelPortrait =
    boundStylePack?.techSpecs.artRoute === 'pixel' &&
    boundStylePack?.techSpecs.portraitRoute !== 'hd_illustration'

  const hasFullBody = portraits.some((p) => p.kind === 'full_body')
  const hasAnyPortrait = portraits.length > 0

  const handleSelectPreset = (presetId: string) => {
    const preset = CHARACTER_PORTRAIT_PRESETS.find((p) => p.id === presetId)
    if (!preset) return
    setSelectedPresetId(preset.id)
    setKind(preset.kind)
    setLabel(preset.label)
    setPrompt(preset.prompt)
  }

  const handleSubmit = async () => {
    if (demoMode) return
    setSubmitting(true)
    try {
      await onGeneratePortrait({
        portraitId:
          kind === 'full_body'
            ? 'full_body'
            : kind === 'bust'
              ? 'bust'
              : selectedPresetId.startsWith('expr_')
                ? selectedPresetId
                : undefined,
        kind,
        label: label.trim() || PORTRAIT_KIND_LABELS[kind],
        prompt: prompt.trim() || characterPrompt.trim() || characterName,
      })
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (portraitId: string) => {
    setDeletingId(portraitId)
    try {
      await onDeletePortrait(portraitId)
    } finally {
      setDeletingId(null)
    }
  }

  const identityHint = (() => {
    if ((kind === 'bust' || kind === 'expression') && hasFullBody) {
      return '双向身份锚点已就绪：生成半身/表情立绘时会自动参考当前「全身立绘」，锁死五官、发型与领口服饰一致！'
    }
    if (hasMaster) {
      return '双向身份锚点已就绪：已检测到「正面定妆图」，生成立绘时会自动参照定妆图的人物特征与穿搭！'
    }
    if (hasAnyPortrait) {
      return '画完立绘后，下一步去「③ 定妆」会自动参考此立绘，确保游戏内小人和立绘是同一个人！'
    }
    return '可以先画「全身立绘」定下颜值与服装，再去「③ 定妆」时会自动带入立绘做参考，保证立绘和小人 100% 同一人。'
  })()

  return (
    <div className="space-y-4">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-white">
              <ImageIcon className="size-4 text-pink-300" aria-hidden="true" />
              <span>第 2 步 · 角色立绘（可选）</span>
            </h2>
            {isDualRouteHdPortrait ? (
              <Badge variant="outline" className="h-5 border-pink-400/45 bg-pink-500/15 text-[10px] text-pink-200">
                双路线激活：高清 2D 插画立绘（像素小人配高清立绘）
              </Badge>
            ) : (
              <Badge variant="outline" className="h-5 border-slate-700 bg-slate-800/80 text-[10px] text-slate-300">
                {isPixelPortrait ? '像素风格立绘' : '高清 2D 立绘'}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            生成用于剧情对话、角色图鉴或宣传图的全身立绘、半身立绘与表情差分，自动遵循风格包的立绘品类规范。
          </p>
        </div>

        <Button
          type="button"
          size="xs"
          onClick={onGoToMaster}
          className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
        >
          <span>{hasAnyPortrait ? '用此立绘去 ③ 定妆' : '跳过，去 ③ 定妆'}</span>
          <ArrowRight className="size-3" aria-hidden="true" />
        </Button>
      </section>

      {/* Bidirectional Identity Anchor Banner */}
      <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/20 px-3.5 py-2.5 text-xs text-emerald-100">
        <Link2 className="size-4 shrink-0 text-emerald-300" aria-hidden="true" />
        <span>{identityHint}</span>
      </div>

      {/* Generator Controls */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-slate-200">快捷立绘模板</legend>
          <div className="flex flex-wrap gap-2">
            {CHARACTER_PORTRAIT_PRESETS.map((preset) => {
              const active = selectedPresetId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectPreset(preset.id)}
                  className={cn(
                    'cursor-pointer rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors',
                    active
                      ? 'border-pink-400/70 bg-pink-500/18 text-pink-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700 hover:text-white'
                  )}
                >
                  <div className="font-medium">{preset.label}</div>
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="space-y-1 md:col-span-4">
            <label htmlFor="portrait-kind" className="text-[11px] font-medium text-slate-300">
              立绘规格
            </label>
            <select
              id="portrait-kind"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as CharacterPortraitKind)
                setSelectedPresetId('')
              }}
              className="w-full cursor-pointer rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-pink-400"
            >
              <option value="full_body">全身立绘 (3:4 竖版)</option>
              <option value="bust">半身对话立绘 (1:1)</option>
              <option value="expression">表情差分立绘 (1:1)</option>
            </select>
          </div>

          <div className="space-y-1 md:col-span-4">
            <label htmlFor="portrait-label" className="text-[11px] font-medium text-slate-300">
              立绘名称
            </label>
            <input
              id="portrait-label"
              type="text"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value)
                if (selectedPresetId.startsWith('expr_')) setSelectedPresetId('')
              }}
              placeholder="如：全身立绘 / 微笑差分"
              className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-pink-400"
            />
          </div>

          <div className="flex items-end md:col-span-4">
            <GenerateButton
              label={`生成「${label.trim() || '角色立绘'}」`}
              icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
              estimatedCostUsd={estimateImageUnitUsd(imageSize)}
              demoMode={demoMode}
              submitting={submitting}
              job={portraitJob}
              requestedLocks={characterId ? [`character:${characterId}/portrait`] : []}
              activeJobs={activeJobs}
              disabled={!characterPrompt.trim() && !hasMaster && !prompt.trim()}
              disabledReason={
                !characterPrompt.trim() && !hasMaster && !prompt.trim()
                  ? '请先在第 1 步填写角色描述或生成定妆图'
                  : undefined
              }
              onClick={handleSubmit}
              onCancel={portraitJob ? () => onCancelJob(portraitJob.id) : undefined}
              variant="primary"
              size="sm"
              fullWidth
            />
          </div>

          <div className="space-y-1 md:col-span-12">
            <label htmlFor="portrait-prompt" className="text-[11px] font-medium text-slate-300">
              姿态与神态补充说明（会自动结合角色设定表与风格标签）
            </label>
            <textarea
              id="portrait-prompt"
              rows={2}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value)
                if (selectedPresetId.startsWith('expr_')) setSelectedPresetId('')
              }}
              placeholder="描述立绘构图、姿态或表情神态…"
              className="w-full resize-none rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-pink-400"
            />
          </div>
        </div>
      </section>

      {/* Portrait Gallery */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-white">
            已生成立绘库（{portraits.length} 张）
          </h3>
          {portraits.length > 0 && (
            <span className="text-[11px] text-slate-400">
              点击图片放大查看，可直接下载透明底 PNG
            </span>
          )}
        </div>

        {portraits.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-[#0D111A]/80 px-6 py-10 text-center">
            <ImageIcon className="mx-auto size-8 text-slate-600" aria-hidden="true" />
            <div className="mt-2 text-xs font-medium text-slate-300">还没有生成角色立绘</div>
            <p className="mx-auto mt-1 max-w-md text-[11px] text-slate-400">
              推荐先点击「全身立绘」定下完整人物造型，后续再按需补充「半身对话立绘」和「表情差分」。不需要立绘也可以直接跳去「③ 定妆」。
            </p>
          </div>
        ) : (
          <div className="@container">
            <div className="grid grid-cols-1 gap-3 @md:grid-cols-2 @2xl:grid-cols-3">
            {portraits.map((p) => (
              <article
                key={p.id}
                className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#0D111A]"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 rounded bg-pink-500/18 px-1.5 py-0.5 text-[10px] font-medium text-pink-200">
                      {p.kind === 'full_body'
                        ? '全身'
                        : p.kind === 'bust'
                          ? '半身'
                          : '表情'}
                    </span>
                    <span className="truncate text-xs font-semibold text-white">{p.label}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-label={`放大查看 ${p.label}`}
                      onClick={() => setLightbox(p)}
                      className="cursor-pointer rounded border border-slate-700 p-1 text-slate-300 hover:border-pink-400/50 hover:text-white"
                    >
                      <Expand className="size-3" aria-hidden="true" />
                    </button>
                    <a
                      href={p.imageUrl}
                      download={`${characterName || 'character'}_${p.id}.png`}
                      aria-label={`下载 ${p.label} PNG`}
                      className="rounded border border-slate-700 p-1 text-slate-300 hover:border-cyan-400/50 hover:text-white"
                    >
                      <Download className="size-3" aria-hidden="true" />
                    </a>
                    {!demoMode && (
                      <button
                        type="button"
                        disabled={deletingId === p.id}
                        aria-label={`删除立绘 ${p.label}`}
                        onClick={() => void handleDelete(p.id)}
                        className="cursor-pointer rounded border border-slate-700 p-1 text-slate-400 hover:border-rose-400/50 hover:text-rose-300 disabled:opacity-40"
                      >
                        <Trash2 className="size-3" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                <div
                  className={cn(
                    'relative overflow-hidden pixel-checker-sm',
                    p.kind === 'full_body' ? 'aspect-[3/4]' : 'aspect-square'
                  )}
                >
                  <button
                    type="button"
                    aria-label={`查看大图：${p.label}`}
                    onClick={() => setLightbox(p)}
                    className="flex size-full cursor-zoom-in items-center justify-center p-2"
                  >
                    <img
                      src={p.imageUrl}
                      alt={p.label}
                      loading="lazy"
                      className={cn(
                        'max-h-full max-w-full object-contain',
                        isPixelPortrait && 'pixel-crisp'
                      )}
                    />
                  </button>
                </div>
              </article>
            ))}
            </div>
          </div>
        )}
      </section>

      {/* Lightbox */}
      <Dialog open={Boolean(lightbox)} onOpenChange={(open) => !open && setLightbox(null)}>
        <DialogContent className="max-w-3xl border-slate-800 bg-[#0D111A] text-slate-100">
          {lightbox && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-semibold text-white">
                  {characterName} · {lightbox.label}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-400">
                  {PORTRAIT_KIND_LABELS[lightbox.kind]} · 透明底 RGBA PNG
                </DialogDescription>
              </DialogHeader>
              <div className="flex max-h-[72vh] items-center justify-center overflow-hidden rounded-lg border border-slate-800 pixel-checker p-3">
                <img
                  src={lightbox.imageUrl}
                  alt={lightbox.label}
                  className={cn(
                    'max-h-[68vh] max-w-full object-contain',
                    isPixelPortrait && 'pixel-crisp'
                  )}
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
