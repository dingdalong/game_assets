import { useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Image as ImageIcon,
  Palette,
  Ruler,
  Sparkles,
  User,
} from 'lucide-react'
import {
  CHARACTER_SCALE_CLASS_OPTIONS,
  type CharacterBible,
  type CharacterConfig,
  type CharacterScaleClass,
  type StylePack,
} from '@shared/types'
import type { JobRecord } from '@shared/jobs'
import { GenerateButton } from '@/components/GenerateButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useStudioPricing } from '@/hooks/useStudioPricing'
import { cn } from '@/lib/utils'

export interface DesignStepProps {
  characterId: string | null
  characterName: string
  onCharacterNameChange: (name: string) => void
  config: CharacterConfig
  onConfigChange: (next: CharacterConfig) => void
  bible: CharacterBible | null
  onBibleChange: (next: CharacterBible | null) => void
  boundStylePack: StylePack | null
  hasPortrait: boolean
  hasMaster: boolean
  apiKeyMissing: boolean
  bibleJob: JobRecord | null
  activeJobs: readonly JobRecord[]
  onRegenerateBible: () => void | Promise<void>
  onCancelJob: (jobId: string) => Promise<void>
  onGoToPortrait: () => void
  onGoToMaster: () => void
}

export function DesignStep({
  characterId,
  characterName,
  onCharacterNameChange,
  config,
  onConfigChange,
  bible,
  onBibleChange,
  boundStylePack,
  hasPortrait,
  hasMaster,
  apiKeyMissing,
  bibleJob,
  activeJobs,
  onRegenerateBible,
  onCancelJob,
  onGoToPortrait,
  onGoToMaster,
}: DesignStepProps) {
  const { estimateText } = useStudioPricing()
  const bibleEstUsd = estimateText('bible_generate', { expectedOutputTokens: 1200 })
  const [submittingBible, setSubmittingBible] = useState(false)

  const handleGenerateBibleClick = async () => {
    if (apiKeyMissing) return
    setSubmittingBible(true)
    try {
      await onRegenerateBible()
    } finally {
      setSubmittingBible(false)
    }
  }

  const updateBibleField = <K extends keyof CharacterBible>(field: K, value: CharacterBible[K]) => {
    if (!bible) return
    onBibleChange({ ...bible, [field]: value })
  }

  const handleSelectScaleClass = (scaleClass: CharacterScaleClass) => {
    const preset = CHARACTER_SCALE_CLASS_OPTIONS.find((o) => o.id === scaleClass)
    onConfigChange({
      ...config,
      scaleClass,
      heightScale: preset?.heightScale ?? 1.0,
    })
  }

  return (
    <div className="space-y-4">
      {/* Header & Next-Step Actions */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold text-white">
              <User className="size-4 text-cyan-300" aria-hidden="true" />
              <span>第 1 步 · 角色设定与形象方案</span>
            </h2>
            {boundStylePack && (
              <Badge variant="outline" className="h-5 border-amber-400/35 bg-amber-500/10 text-[10px] text-amber-200">
                风格：{boundStylePack.name}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            先写清角色定位、外貌穿搭与左右手武器特征；AI 会整理成结构化设定表，供后续「立绘」与「定妆」保持完全一致。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={onGoToPortrait}
            className="border-pink-500/40 bg-pink-500/10 text-pink-200 hover:bg-pink-500/20"
          >
            <ImageIcon className="size-3" aria-hidden="true" />
            <span>{hasPortrait ? '查看 ② 角色立绘' : '去 ② 画立绘（可选）'}</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="xs"
            onClick={onGoToMaster}
            className="bg-cyan-400 font-semibold text-slate-950 hover:bg-cyan-300"
          >
            <span>{hasMaster ? '去 ③ 查看定妆图' : '直接去 ③ 定妆'}</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </section>

      {/* Core Concept Card */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="space-y-1 md:col-span-5">
            <label htmlFor="char-design-name" className="text-xs font-medium text-slate-200">
              角色名称
            </label>
            <input
              id="char-design-name"
              type="text"
              value={characterName}
              onChange={(e) => onCharacterNameChange(e.target.value)}
              placeholder="如：林青羽 / 圣殿女骑士"
              className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs font-semibold text-white outline-none focus-visible:border-cyan-400"
            />
          </div>

          <div className="space-y-1 md:col-span-7">
            <label htmlFor="char-design-palette" className="flex items-center gap-1 text-xs font-medium text-slate-200">
              <Palette className="size-3.5 text-amber-300" aria-hidden="true" />
              <span>角色专属配色倾向（60-30-10，选填）</span>
            </label>
            <input
              id="char-design-palette"
              type="text"
              value={config.palettePreference || ''}
              onChange={(e) =>
                onConfigChange({ ...config, palettePreference: e.target.value })
              }
              placeholder="例：象牙白风衣主色 + 钴蓝披肩辅色 + 暖金徽章点缀"
              className="w-full rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
            />
          </div>

          <div className="space-y-1 md:col-span-12">
            <label htmlFor="char-design-prompt" className="text-xs font-medium text-slate-200">
              角色外貌与装备描述（中文即可，越具体越好）
            </label>
            <textarea
              id="char-design-prompt"
              rows={3}
              value={config.prompt}
              onChange={(e) => onConfigChange({ ...config, prompt: e.target.value })}
              placeholder="例：银色高马尾的年轻星界女法师，身穿藏青与金边刺绣斗篷，右手持镶嵌蓝晶石的月牙法杖，左腰挂皮革星图卷轴，棕色短战靴"
              className="w-full resize-none rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-xs leading-relaxed text-slate-100 outline-none focus-visible:border-cyan-400"
            />
          </div>
        </div>

        {/* Height / Scale Class */}
        <fieldset className="space-y-2 rounded-lg border border-slate-800/80 bg-[#0D111A] p-3">
          <legend className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <Ruler className="size-3.5 text-cyan-300" aria-hidden="true" />
            <span>体型身高档位（与同游戏其他角色自动对齐世界比例尺）</span>
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {CHARACTER_SCALE_CLASS_OPTIONS.map((opt) => {
              const active = (config.scaleClass || 'standard') === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSelectScaleClass(opt.id)}
                  className={cn(
                    'cursor-pointer rounded-lg border px-2.5 py-1 text-xs transition-colors',
                    active
                      ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-100'
                      : 'border-slate-800 bg-[#111622] text-slate-300 hover:border-slate-700'
                  )}
                >
                  <span className="font-medium">{opt.shortLabel}</span>
                  <span className="ml-1.5 text-[10px] text-slate-400">{opt.label}</span>
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-[11px] text-slate-400">
            {bible
              ? '已生成结构化设定表：可直接在下方微调细节，或随时重新 AI 扩写。'
              : '提示：可以先让 AI 生成结构化设定表锁定左右手武器与配色，也可以直接去画立绘或定妆（届时会自动生成）。'}
          </span>
          <GenerateButton
            label={bible ? 'AI 重新扩写设定表' : 'AI 扩写结构化设定表'}
            icon={<Sparkles className="size-3.5 shrink-0" aria-hidden="true" />}
            estimatedCostUsd={bibleEstUsd}
            apiKeyMissing={apiKeyMissing}
            submitting={submittingBible}
            job={bibleJob}
            requestedLocks={characterId ? [`character:${characterId}/bible`] : []}
            activeJobs={activeJobs}
            disabled={!config.prompt.trim() && !hasMaster}
            disabledReason={!config.prompt.trim() && !hasMaster ? '请先输入角色描述' : undefined}
            onClick={handleGenerateBibleClick}
            onCancel={bibleJob ? () => onCancelJob(bibleJob.id) : undefined}
            variant="secondary"
            size="sm"
          />
        </div>
      </section>

      {/* Editable Character Bible */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-white">
            <BookOpen className="size-3.5 text-amber-300" aria-hidden="true" />
            <span>角色视觉设定表（Character Bible）</span>
          </h3>
          {bible && bible.colorPalette.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-slate-400">锁定色板：</span>
              {bible.colorPalette.slice(0, 6).map((hex, i) => (
                <span
                  key={`${hex}_${i}`}
                  title={hex}
                  className="inline-block size-4 rounded border border-slate-700"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          )}
        </div>

        {!bible ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0D111A]/80 px-4 py-6 text-center text-xs text-slate-400">
            尚未生成结构化设定表。点击上方「AI 扩写结构化设定表」，或直接前往「立绘」/「定妆」步骤自动生成。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="bible-silhouette" className="text-[11px] text-slate-300">
                核心剪影特征
              </label>
              <textarea
                id="bible-silhouette"
                rows={2}
                value={bible.silhouetteSummary}
                onChange={(e) => updateBibleField('silhouetteSummary', e.target.value)}
                className="w-full resize-none rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="bible-outfit" className="text-[11px] text-slate-300">
                服饰与材质细节
              </label>
              <textarea
                id="bible-outfit"
                rows={2}
                value={bible.outfitDetails}
                onChange={(e) => updateBibleField('outfitDetails', e.target.value)}
                className="w-full resize-none rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="bible-gear" className="text-[11px] text-slate-300">
                武器与饰品配件
              </label>
              <textarea
                id="bible-gear"
                rows={2}
                value={bible.accessoriesAndWeapons}
                onChange={(e) => updateBibleField('accessoriesAndWeapons', e.target.value)}
                className="w-full resize-none rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="bible-proportions" className="text-[11px] text-slate-300">
                头身比与体态说明
              </label>
              <textarea
                id="bible-proportions"
                rows={2}
                value={bible.proportionsNote}
                onChange={(e) => updateBibleField('proportionsNote', e.target.value)}
                className="w-full resize-none rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="bible-right" className="text-[11px] text-slate-300">
                角色右手侧特征（正面看在画面左侧）
              </label>
              <input
                id="bible-right"
                type="text"
                value={bible.characterRightSide || ''}
                onChange={(e) => updateBibleField('characterRightSide', e.target.value)}
                placeholder="如：右手握蓝晶法杖、右肩带金属护肩"
                className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="bible-left" className="text-[11px] text-slate-300">
                角色左手侧特征（正面看在画面右侧）
              </label>
              <input
                id="bible-left"
                type="text"
                value={bible.characterLeftSide || ''}
                onChange={(e) => updateBibleField('characterLeftSide', e.target.value)}
                placeholder="如：左手空手展开、左腰悬挂星图卷轴"
                className="w-full rounded-md border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs text-slate-100 outline-none focus-visible:border-cyan-400"
              />
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
