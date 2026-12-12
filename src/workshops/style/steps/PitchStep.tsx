import { useMemo, useState } from 'react'
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Sparkles,
  Users,
  Expand,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  estimateImageUnitUsd,
  PERSPECTIVE_LABELS_ZH,
  type StylePack,
  type StylePackSummary,
  type StylePitchSlot,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { VersionQuickPopover, type VersionPanelEntry } from '@/components/VersionPanel'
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
import { buildStyleArtBibleMarkdown } from '../styleHelpers'
import type { LineupCharacterOption } from './LockStep'

export interface PitchStepProps {
  pack: StylePack
  allStylePacks: readonly StylePackSummary[]
  characters: readonly LineupCharacterOption[]
  versionsBySlot: Readonly<Record<string, VersionPanelEntry[]>>
  activeVersionIdBySlot: Readonly<Record<string, string | undefined>>
  demoMode: boolean
  isJobRunning: boolean
  mockupJob: JobRecord | null
  kvJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onGeneratePitch: (params: {
    slot: StylePitchSlot
    gameId?: string | null
    characterIds?: string[]
    customPrompt?: string
  }) => Promise<void>
  onDerivePack: () => Promise<void>
  onSelectStylePack: (styleId: string) => void
  onActivateVersion: (entry: VersionPanelEntry) => Promise<void>
  onToggleStarVersion: (entry: VersionPanelEntry, starred: boolean) => Promise<void>
  onDeleteVersion: (entry: VersionPanelEntry) => Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
}

export function PitchStep({
  pack,
  allStylePacks,
  characters,
  versionsBySlot,
  activeVersionIdBySlot,
  demoMode,
  isJobRunning,
  mockupJob,
  kvJob,
  activeJobs,
  onGeneratePitch,
  onDerivePack,
  onSelectStylePack,
  onActivateVersion,
  onToggleStarVersion,
  onDeleteVersion,
  onCancelJob,
}: PitchStepProps) {
  const [silhouetteMode, setSilhouetteMode] = useState(false)
  const [silhouetteLightBg, setSilhouetteLightBg] = useState(true)
  const [showBaseline, setShowBaseline] = useState(true)
  const [exportingLineup, setExportingLineup] = useState(false)

  const boundCharacters = useMemo(
    () => characters.filter((c) => c.belongsToStyle),
    [characters]
  )
  const availablePitchChars = useMemo(
    () => (boundCharacters.length > 0 ? boundCharacters : characters),
    [boundCharacters, characters]
  )

  const [selectedCharKeys, setSelectedCharKeys] = useState<string[]>(() =>
    availablePitchChars.slice(0, 3).map((c) => `${c.gameId}:${c.id}`)
  )
  const [mockupPrompt, setMockupPrompt] = useState('')
  const [kvPrompt, setKvPrompt] = useState('')
  const [submittingSlot, setSubmittingSlot] = useState<StylePitchSlot | null>(null)
  const [lightboxImage, setLightboxImage] = useState<{ title: string; url: string } | null>(null)
  const [specPreviewOpen, setSpecPreviewOpen] = useState(false)
  const [copiedSpec, setCopiedSpec] = useState(false)

  const isPixel = pack.techSpecs.artRoute === 'pixel'
  const artBibleMarkdown = useMemo(() => buildStyleArtBibleMarkdown(pack), [pack])

  const lineupMembers = useMemo(() => {
    const out: Array<{ id: string; name: string; tag: string; imageUrl: string }> = []
    if (pack.benchmarks.neutral_char?.imageUrl) {
      out.push({
        id: '__neutral__',
        name: '中立标杆',
        tag: '样板角色',
        imageUrl: pack.benchmarks.neutral_char.imageUrl,
      })
    }
    if (pack.benchmarks.contrast_char?.imageUrl) {
      out.push({
        id: '__contrast__',
        name: '反差角色',
        tag: '防抄样板',
        imageUrl: pack.benchmarks.contrast_char.imageUrl,
      })
    }
    for (const c of availablePitchChars.slice(0, 8)) {
      out.push({
        id: `${c.gameId}:${c.id}`,
        name: c.name,
        tag: c.belongsToStyle ? c.gameName : `对照 · ${c.gameName}`,
        imageUrl: c.imageUrl,
      })
    }
    return out
  }, [pack.benchmarks, availablePitchChars])

  // Related packs for side-by-side pitch comparison (parent, siblings, children, or same-route packs)
  const comparisonPacks = useMemo(() => {
    const relatedIds = new Set<string>([pack.id])
    if (pack.parentStylePackId) relatedIds.add(pack.parentStylePackId)
    for (const child of pack.childStylePacks ?? []) relatedIds.add(child.id)

    const primary: StylePackSummary[] = []
    const others: StylePackSummary[] = []
    for (const s of allStylePacks) {
      if (
        relatedIds.has(s.id) ||
        (pack.parentStylePackId && s.parentStylePackId === pack.parentStylePackId)
      ) {
        primary.push(s)
      } else {
        others.push(s)
      }
    }
    return [...primary, ...others.slice(0, Math.max(0, 4 - primary.length))]
  }, [allStylePacks, pack.id, pack.parentStylePackId, pack.childStylePacks])

  const toggleCharKey = (key: string) => {
    setSelectedCharKeys((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key)
      if (prev.length >= 4) {
        toast.info('立项样张最多同时带入 4 名角色，请先取消勾选 1 名再选。')
        return prev
      }
      return [...prev, key]
    })
  }

  const handleTriggerPitch = async (slot: StylePitchSlot) => {
    if (demoMode) return
    setSubmittingSlot(slot)
    try {
      const pickedObjs = selectedCharKeys
        .map((k) => availablePitchChars.find((c) => `${c.gameId}:${c.id}` === k))
        .filter((x): x is LineupCharacterOption => Boolean(x))
      // Group by first picked gameId (pitch job resolves characters inside one gameId cleanly)
      const primaryGameId = pickedObjs[0]?.gameId ?? null
      const characterIds = primaryGameId
        ? pickedObjs.filter((c) => c.gameId === primaryGameId).map((c) => c.id)
        : []
      await onGeneratePitch({
        slot,
        gameId: primaryGameId,
        characterIds,
        customPrompt: (slot === 'mockup_16_9' ? mockupPrompt : kvPrompt).trim() || undefined,
      })
    } finally {
      setSubmittingSlot(null)
    }
  }

  const handleExportLineupPng = async () => {
    if (lineupMembers.length === 0) return
    setExportingLineup(true)
    try {
      const cellW = 240
      const cellH = 280
      const pad = 32
      const width = Math.max(640, lineupMembers.length * cellW + pad * 2)
      const height = cellH + pad * 2 + 36
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('浏览器 Canvas 上下文不可用')

      ctx.fillStyle = silhouetteMode
        ? silhouetteLightBg
          ? '#F1ECE1'
          : '#0B0F17'
        : '#0F1522'
      ctx.fillRect(0, 0, width, height)

      if (showBaseline) {
        const floorY = height - pad - 34
        ctx.strokeStyle = silhouetteMode && silhouetteLightBg ? 'rgba(15,23,42,0.28)' : 'rgba(56,189,248,0.4)'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(pad, floorY)
        ctx.lineTo(width - pad, floorY)
        ctx.stroke()
      }

      const loadImg = (url: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image()
          img.crossOrigin = 'anonymous'
          img.onload = () => resolve(img)
          img.onerror = () => reject(new Error(`加载图片失败：${url}`))
          img.src = url
        })

      for (let i = 0; i < lineupMembers.length; i++) {
        const m = lineupMembers[i]
        try {
          const img = await loadImg(m.imageUrl)
          const boxX = pad + i * cellW + 16
          const boxY = pad
          const boxW = cellW - 32
          const boxH = cellH - 36
          const scale = Math.min(boxW / img.width, boxH / img.height)
          const drawW = img.width * scale
          const drawH = img.height * scale
          const drawX = boxX + (boxW - drawW) / 2
          const drawY = boxY + (boxH - drawH)

          if (silhouetteMode) {
            const tmp = document.createElement('canvas')
            tmp.width = Math.max(1, Math.round(drawW))
            tmp.height = Math.max(1, Math.round(drawH))
            const tctx = tmp.getContext('2d')!
            tctx.imageSmoothingEnabled = !isPixel
            tctx.drawImage(img, 0, 0, tmp.width, tmp.height)
            tctx.globalCompositeOperation = 'source-in'
            tctx.fillStyle = silhouetteLightBg ? '#111827' : '#F8FAFC'
            tctx.fillRect(0, 0, tmp.width, tmp.height)
            ctx.drawImage(tmp, drawX, drawY)
          } else {
            ctx.imageSmoothingEnabled = !isPixel
            ctx.drawImage(img, drawX, drawY, drawW, drawH)
          }

          ctx.fillStyle = silhouetteMode && silhouetteLightBg ? '#1E293B' : '#CBD5E1'
          ctx.font = '600 13px system-ui, sans-serif'
          ctx.textAlign = 'center'
          ctx.fillText(m.name, boxX + boxW / 2, height - pad - 10)
        } catch {
          // Skip unloadable item
        }
      }

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('导出 PNG 失败')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${pack.id}_${silhouetteMode ? 'silhouette_lineup' : 'character_lineup'}.png`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(silhouetteMode ? '已导出剪影盲测排排站 PNG' : '已导出角色排排站 PNG')
    } catch (err) {
      toast.error('导出排排站失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setExportingLineup(false)
    }
  }

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(artBibleMarkdown)
      setCopiedSpec(true)
      toast.success('已复制美术风格规范 Markdown')
      window.setTimeout(() => setCopiedSpec(false), 2000)
    } catch {
      toast.error('复制失败，请尝试下载 .md 文件')
    }
  }

  const handleDownloadMarkdown = () => {
    const blob = new Blob([artBibleMarkdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${pack.id}_art_direction_spec.md`
    a.click()
    URL.revokeObjectURL(url)
    toast.success('已下载美术风格规范 .md 文档')
  }

  const pitchEstCost = estimateImageUnitUsd('2K')
  const mockupSample = pack.pitchAssets?.mockup_16_9
  const kvSample = pack.pitchAssets?.key_visual

  return (
    <div className="space-y-4 p-4">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-white">
              第 5 步 · 立项样张与美术规范（Pitch Sheets）
            </h2>
            <Badge variant="outline" className="h-5 border-amber-400/40 bg-amber-500/10 text-[10px] text-amber-200">
              团队评审 / 投资立项 / 商店页预览
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            零成本检视角色剪影辨识度、多方向风格比稿与导出规范文档；也可一键结合已做好的场景/UI 锚点与角色，合成 16:9 游戏效果图或宣传主视觉 KV。
          </p>
        </div>
      </section>

      {/* Section 1: Character Lineup + Silhouette Blind Test ($0) */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <Users className="size-3.5 text-cyan-300" aria-hidden="true" />
              <span>1. 角色排排站与剪影盲测（$0 本地实时）</span>
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              打开「剪影盲测」把所有角色抹成纯色剪影——如果光看轮廓也能一眼分清谁是谁，说明你的角色设计剪影过关！
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-pressed={silhouetteMode}
              onClick={() => setSilhouetteMode((v) => !v)}
              className={cn(
                silhouetteMode
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-100'
                  : 'border-slate-700 bg-[#0D111A] text-slate-200 hover:border-amber-400/40'
              )}
            >
              {silhouetteMode ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
              <span>{silhouetteMode ? '剪影盲测：开启中' : '开启剪影盲测'}</span>
            </Button>

            {silhouetteMode && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setSilhouetteLightBg((v) => !v)}
                className="border-slate-700 bg-[#0D111A] text-slate-300"
              >
                {silhouetteLightBg ? '切换暗底白影' : '切换亮底黑影'}
              </Button>
            )}

            <Button
              type="button"
              size="xs"
              variant="outline"
              aria-pressed={showBaseline}
              onClick={() => setShowBaseline((v) => !v)}
              className="border-slate-700 bg-[#0D111A] text-slate-300"
            >
              脚底基准线
            </Button>

            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={exportingLineup || lineupMembers.length === 0}
              onClick={() => void handleExportLineupPng()}
              className="border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>导出排排站 PNG</span>
            </Button>
          </div>
        </div>

        <div
          className={cn(
            'relative flex min-h-[210px] items-end justify-center gap-4 overflow-x-auto rounded-xl border border-slate-800 px-6 py-6 transition-colors',
            silhouetteMode
              ? silhouetteLightBg
                ? 'bg-[#F1ECE1]'
                : 'bg-[#090D16]'
              : 'bg-[#0B0F17]'
          )}
        >
          {showBaseline && (
            <div
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute right-4 bottom-[46px] left-4 h-px',
                silhouetteMode && silhouetteLightBg ? 'bg-slate-900/25' : 'bg-cyan-400/35'
              )}
            />
          )}
          {lineupMembers.length === 0 ? (
            <div className="py-10 text-xs text-slate-500">
              暂无可排排站的角色，请先在第 3 步生成角色样板或绑定游戏项目创建角色。
            </div>
          ) : (
            lineupMembers.map((m) => (
              <div key={m.id} className="relative z-10 flex shrink-0 flex-col items-center gap-1.5">
                <div className="flex h-36 w-28 items-end justify-center">
                  <img
                    src={m.imageUrl}
                    alt={m.name}
                    className={cn(
                      'max-h-full max-w-full object-contain transition-[filter] duration-200',
                      isPixel && 'pixel-crisp'
                    )}
                    style={
                      silhouetteMode
                        ? {
                            filter: silhouetteLightBg
                              ? 'brightness(0)'
                              : 'brightness(0) invert(1)',
                          }
                        : undefined
                    }
                  />
                </div>
                <div className="text-center">
                  <div
                    className={cn(
                      'max-w-[110px] truncate text-[11px] font-semibold',
                      silhouetteMode && silhouetteLightBg ? 'text-slate-900' : 'text-slate-200'
                    )}
                  >
                    {m.name}
                  </div>
                  <div
                    className={cn(
                      'max-w-[110px] truncate text-[10px]',
                      silhouetteMode && silhouetteLightBg ? 'text-slate-600' : 'text-slate-500'
                    )}
                  >
                    {m.tag}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Section 2: 16:9 Gameplay Mockup & Key Visual KV */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div>
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <ImageIcon className="size-3.5 text-amber-300" aria-hidden="true" />
            <span>2. 16:9 游戏效果图 & 宣传主视觉 KV</span>
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            自动汇总本风格包的场景、UI、道具、立绘样板锚点，并可带入下方勾选的已有游戏角色（最多 4 名）一起合成 16:9 大图。
          </p>
        </div>

        {/* Character Selector for Pitch Sheets */}
        {availablePitchChars.length > 0 && (
          <fieldset className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
            <legend className="text-[11px] font-medium text-slate-300">
              出镜角色（可选，最多选 4 名；不选则由 AI 按本风格自动创作原创主角）
            </legend>
            <div className="flex flex-wrap gap-2">
              {availablePitchChars.map((ch) => {
                const key = `${ch.gameId}:${ch.id}`
                const checked = selectedCharKeys.includes(key)
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => toggleCharKey(key)}
                    className={cn(
                      'inline-flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1 text-xs transition-colors',
                      checked
                        ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                        : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                    )}
                  >
                    <img
                      src={ch.imageUrl}
                      alt=""
                      className="size-6 rounded object-contain pixel-checker-sm"
                    />
                    <span className="max-w-[110px] truncate font-medium">{ch.name}</span>
                    {checked && <Check className="size-3 text-cyan-300" aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          </fieldset>
        )}

        {/* Dual 16:9 Cards */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {(
            [
              {
                slot: 'mockup_16_9' as StylePitchSlot,
                title: '16:9 游戏实机效果图（Gameplay Mockup）',
                desc: '按游戏真实视角展示角色站在地砖场景中，搭配同风格简洁 HUD 界面，用于评审实际游玩画面感。',
                placeholder: '例：两位冒险者站在遗迹石阶广场中央准备迎战前方宝箱机关，左上角带简洁血条 HUD',
                prompt: mockupPrompt,
                setPrompt: setMockupPrompt,
                sample: mockupSample,
                job: mockupJob,
                versionSlotKey: 'pitch:mockup_16_9',
              },
              {
                slot: 'key_visual' as StylePitchSlot,
                title: '16:9 宣传主视觉（Key Visual / Steam 封面）',
                desc: '无 UI 遮挡的电影感构图大海报，上方预留标题留白区，适合立项 PPT 封面与商店横幅。',
                placeholder: '例：晨雾古林神殿前的英雄并肩仰望远方浮空塔，柔和金光穿透树冠，上方留出游戏标题空间',
                prompt: kvPrompt,
                setPrompt: setKvPrompt,
                sample: kvSample,
                job: kvJob,
                versionSlotKey: 'pitch:key_visual',
              },
            ] as const
          ).map((card) => {
            const slotVersions = versionsBySlot[card.versionSlotKey] ?? []
            const activeVerId = activeVersionIdBySlot[card.versionSlotKey]
            return (
              <div
                key={card.slot}
                className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-[#0D111A] p-3.5"
              >
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-semibold text-white">{card.title}</h4>
                      <p className="mt-0.5 text-[11px] text-slate-400">{card.desc}</p>
                    </div>
                    {slotVersions.length > 0 && (
                      <VersionQuickPopover
                        entries={slotVersions}
                        activeVersionId={activeVerId}
                        triggerLabel="版本"
                        panelTitle={
                          card.slot === 'mockup_16_9'
                            ? '16:9 效果图 · 切换版本'
                            : '16:9 主视觉 KV · 切换版本'
                        }
                        compact
                        disabled={isJobRunning}
                        onActivate={onActivateVersion}
                        onToggleStar={onToggleStarVersion}
                        onDelete={onDeleteVersion}
                      />
                    )}
                  </div>

                  {/* 16:9 Stage Preview */}
                  <div className="relative aspect-video overflow-hidden rounded-lg border border-slate-800 bg-[#080B12]">
                    {card.sample?.imageUrl ? (
                      <>
                        <button
                          type="button"
                          aria-label={`放大查看 ${card.title}`}
                          onClick={() =>
                            setLightboxImage({
                              title: card.title,
                              url: card.sample!.imageUrl!,
                            })
                          }
                          className="block size-full cursor-zoom-in"
                        >
                          <img
                            src={card.sample.imageUrl}
                            alt={card.title}
                            className="size-full object-cover"
                          />
                        </button>
                        <div className="absolute right-2 bottom-2 flex items-center gap-1.5">
                          <a
                            href={card.sample.imageUrl}
                            download={`${pack.id}_${card.slot}.png`}
                            aria-label={`下载 ${card.title} PNG`}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950/85 px-2 py-1 text-[10px] text-slate-200 hover:border-cyan-400/60 hover:text-white"
                          >
                            <Download className="size-3" aria-hidden="true" />
                            <span>PNG</span>
                          </a>
                          <button
                            type="button"
                            aria-label={`全屏查看 ${card.title}`}
                            onClick={() =>
                              setLightboxImage({
                                title: card.title,
                                url: card.sample!.imageUrl!,
                              })
                            }
                            className="cursor-pointer rounded-md border border-slate-700 bg-slate-950/85 p-1 text-slate-200 hover:border-cyan-400/60 hover:text-white"
                          >
                            <Expand className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex size-full flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-slate-500">
                        <ImageIcon className="size-7 text-slate-700" aria-hidden="true" />
                        <span>尚未生成{card.slot === 'mockup_16_9' ? ' 16:9 效果图' : '主视觉 KV'}</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label htmlFor={`pitch-prompt-${card.slot}`} className="text-[11px] text-slate-300">
                      画面场景补充说明（选填）
                    </label>
                    <textarea
                      id={`pitch-prompt-${card.slot}`}
                      rows={2}
                      value={card.prompt}
                      onChange={(e) => card.setPrompt(e.target.value)}
                      placeholder={card.placeholder}
                      className="w-full resize-none rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-amber-400"
                    />
                  </div>
                </div>

                <GenerateButton
                  label={
                    card.sample?.imageUrl
                      ? `重新生成${card.slot === 'mockup_16_9' ? ' 16:9 效果图' : '主视觉 KV'}`
                      : `生成${card.slot === 'mockup_16_9' ? ' 16:9 效果图' : '主视觉 KV'}`
                  }
                  icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
                  estimatedCostUsd={pitchEstCost}
                  demoMode={demoMode}
                  submitting={submittingSlot === card.slot}
                  job={card.job}
                  requestedLocks={[`style:${pack.id}/pitch/${card.slot}`]}
                  activeJobs={activeJobs}
                  onClick={() => void handleTriggerPitch(card.slot)}
                  onCancel={card.job ? () => onCancelJob(card.job!.id) : undefined}
                  variant="primary"
                  size="sm"
                  fullWidth
                />
              </div>
            )
          })}
        </div>
      </section>

      {/* Section 3: Multi-Direction Side-by-Side Comparison */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <Layers className="size-3.5 text-violet-300" aria-hidden="true" />
              <span>3. 多方向并排比稿（父子派生风格对比）</span>
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              把当前风格和派生对照风格摆在一起看：相同底盘、不同调性，团队立项评审一眼拍板。
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={isJobRunning}
            onClick={() => void onDerivePack()}
            className="border-violet-500/40 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20"
          >
            <GitBranch className="size-3" aria-hidden="true" />
            <span>派生新对照方向</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {comparisonPacks.map((s) => {
            const isCurrent = s.id === pack.id
            const isChild = s.parentStylePackId === pack.id
            const isParent = pack.parentStylePackId === s.id
            return (
              <div
                key={s.id}
                className={cn(
                  'flex flex-col justify-between gap-2 rounded-xl border p-3',
                  isCurrent
                    ? 'border-amber-400/60 bg-amber-500/8'
                    : 'border-slate-800 bg-[#0D111A]'
                )}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-semibold text-white">{s.name}</span>
                    <Badge
                      variant={isCurrent ? 'warning' : 'outline'}
                      className="h-4 shrink-0 px-1.5 text-[9px]"
                    >
                      {isCurrent ? '当前' : isChild ? '派生子方向' : isParent ? '父风格' : '其他'}
                    </Badge>
                  </div>
                  <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-slate-800/80 pixel-checker-sm p-2">
                    {s.previewUrl ? (
                      <img
                        src={s.previewUrl}
                        alt={s.name}
                        className={cn(
                          'max-h-full max-w-full object-contain',
                          s.artRoute === 'pixel' && 'pixel-crisp'
                        )}
                      />
                    ) : (
                      <span className="text-[11px] text-slate-500">暂无样板图</span>
                    )}
                  </div>
                  <div className="space-y-0.5 text-[11px] text-slate-400">
                    <div>
                      {s.artRoute === 'pixel' ? '像素' : '高清 2D'} ·{' '}
                      {PERSPECTIVE_LABELS_ZH[s.perspective].split(' ')[0]}
                    </div>
                    <div className="truncate text-slate-300">
                      {s.mediumLabels.join(' · ') || '自定义标签'}
                    </div>
                    <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {s.tagCount} 标签 · {s.benchmarkCount}/7 样板
                    </div>
                  </div>
                </div>

                {!isCurrent && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onSelectStylePack(s.id)}
                    className="w-full border-slate-700 bg-[#111622] text-slate-200 hover:border-amber-400/50 hover:text-amber-200"
                  >
                    切换到此方向
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      </section>

      {/* Section 4: Art Direction Spec Markdown Export ($0) */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <FileCode2 className="size-3.5 text-emerald-300" aria-hidden="true" />
              <span>4. 导出美术风格规范文档（Markdown · $0 本地）</span>
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              包含世界尺寸标尺、8 维度标签中英文 Prompt、防抄黑名单与下游工坊能力契约，可直接粘贴到 Notion / 飞书或给外包画师。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setSpecPreviewOpen((v) => !v)}
              className="border-slate-700 bg-[#0D111A] text-slate-200"
            >
              {specPreviewOpen ? '收起预览' : '预览 Markdown'}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void handleCopyMarkdown()}
              className="border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
            >
              {copiedSpec ? (
                <Check className="size-3" aria-hidden="true" />
              ) : (
                <Copy className="size-3" aria-hidden="true" />
              )}
              <span>{copiedSpec ? '已复制' : '复制 Markdown'}</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={handleDownloadMarkdown}
              className="border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
            >
              <Download className="size-3" aria-hidden="true" />
              <span>下载 .md</span>
            </Button>
          </div>
        </div>

        {specPreviewOpen && (
          <pre className="max-h-80 overflow-auto rounded-lg border border-slate-800 bg-[#080B12] p-3 font-mono text-[11px] leading-relaxed text-slate-300 whitespace-pre-wrap">
            {artBibleMarkdown}
          </pre>
        )}
      </section>

      {/* Lightbox */}
      <Dialog
        open={Boolean(lightboxImage)}
        onOpenChange={(open) => {
          if (!open) setLightboxImage(null)
        }}
      >
        <DialogContent className="w-[92vw] max-w-5xl border-slate-800 bg-[#0D111A] text-slate-100 sm:max-w-5xl">
          {lightboxImage && (
            <>
              <DialogHeader>
                <DialogTitle className="text-sm font-semibold text-white">
                  {lightboxImage.title}
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-400">
                  {pack.name} · 16:9 立项样张
                </DialogDescription>
              </DialogHeader>
              <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#080B12]">
                <img
                  src={lightboxImage.url}
                  alt={lightboxImage.title}
                  className="max-h-[75vh] w-full object-contain"
                />
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
