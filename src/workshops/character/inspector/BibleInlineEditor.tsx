import { useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import {
  normalizeHexColor,
  type CharacterBible,
  type ChromaKeyColor,
} from '@shared/types'
import { createEmptyBible } from '../constants'

export interface BibleInlineEditorProps {
  bible: CharacterBible | null
  characterName: string
  onBibleChange: (next: CharacterBible) => void
  onRegenerateBible: () => void
  hasMasterImage: boolean
  apiKeyMissing: boolean
  isJobRunning: boolean
  disabled?: boolean
}

const CHROMA_OPTIONS: { hex: ChromaKeyColor; label: string }[] = [
  { hex: '#00FF00', label: '绿幕 #00FF00' },
  { hex: '#FF00FF', label: '洋红 #FF00FF' },
  { hex: '#00FFFF', label: '青幕 #00FFFF' },
]

/**
 * Inline Character Consistency Bible editor inside ① 定妆 Inspector「参数」tab.
 * Replaces the old modal so creators can edit visual identity, left/right asymmetry locks,
 * back design, and palette BEFORE even generating the master image.
 */
export function BibleInlineEditor({
  bible,
  characterName,
  onBibleChange,
  onRegenerateBible,
  hasMasterImage,
  apiKeyMissing,
  isJobRunning,
  disabled = false,
}: BibleInlineEditorProps) {
  const [expanded, setExpanded] = useState(Boolean(bible))
  const [newColorHex, setNewColorHex] = useState('#38BDF8')

  const effectiveBible: CharacterBible = bible ?? createEmptyBible(characterName)
  const normalizedPalette = (effectiveBible.colorPalette || []).map(normalizeHexColor)

  const updateField = <K extends keyof CharacterBible>(key: K, value: CharacterBible[K]) => {
    onBibleChange({ ...effectiveBible, [key]: value })
  }

  const handleAddColor = () => {
    const clean = normalizeHexColor(newColorHex)
    if (!clean.startsWith('#') || normalizedPalette.includes(clean)) return
    updateField('colorPalette', [...normalizedPalette, clean])
  }

  const handleRemoveColor = (idx: number) => {
    updateField(
      'colorPalette',
      normalizedPalette.filter((_, i) => i !== idx)
    )
  }

  return (
    <div className="rounded-lg border border-slate-800/90 bg-[#0D111A]">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-xs font-semibold text-slate-200"
        >
          <Palette className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="truncate">角色设定与一致性约束</span>
          {normalizedPalette.length > 0 && (
            <span className="inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
              {normalizedPalette.slice(0, 3).map((hex, i) => (
                <span
                  key={`${hex}-${i}`}
                  className="h-2 w-2 rounded-xs border border-white/20"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </span>
          )}
          <ChevronDown
            className={`ml-auto h-3.5 w-3.5 shrink-0 text-slate-500 transition-transform duration-150 ${
              expanded ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          disabled={disabled || isJobRunning || apiKeyMissing}
          onClick={onRegenerateBible}
          title={
            apiKeyMissing
              ? '配置 API Key 后可用'
              : hasMasterImage
                ? '让 AI 看当前定妆图重写一致性描述 (<$0.01)'
                : '让 AI 根据提示词先生成角色设定 (<$0.01)'
          }
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-cyan-500/35 bg-cyan-500/12 px-2 py-1 text-[10px] font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isJobRunning ? (
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{hasMasterImage ? 'AI 看图重写' : 'AI 提炼设定'}</span>
        </button>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-slate-800/80 p-3 text-xs">
          <div className="space-y-1">
            <label htmlFor="inline-bible-name" className="block text-[11px] font-medium text-slate-400">
              角色名称
            </label>
            <input
              id="inline-bible-name"
              type="text"
              value={effectiveBible.name}
              onChange={(e) => updateField('name', e.target.value)}
              placeholder="输入角色名（生成前即可锁定）"
              className="w-full rounded-md border border-slate-800 bg-[#111622] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#111622] px-2.5 py-2">
            <span className="flex items-center gap-1.5 text-[11px] text-slate-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
              <span>含左右非对称特征（武器/盾牌/眼罩）</span>
            </span>
            <input
              type="checkbox"
              checked={effectiveBible.isAsymmetrical}
              onChange={(e) => updateField('isAsymmetrical', e.target.checked)}
              className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-amber-400"
            />
          </label>

          <div className="grid grid-cols-1 gap-2">
            <div className="space-y-1">
              <label
                htmlFor="inline-bible-right"
                className="block text-[11px] font-medium text-amber-200/90"
              >
                角色自身右侧（正面图左侧）
              </label>
              <textarea
                id="inline-bible-right"
                rows={2}
                value={effectiveBible.characterRightSide || ''}
                onChange={(e) => updateField('characterRightSide', e.target.value)}
                placeholder="如：右手握长枪、右侧单肩甲…"
                className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 placeholder-slate-500 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="inline-bible-left"
                className="block text-[11px] font-medium text-sky-200/90"
              >
                角色自身左侧（正面图右侧）
              </label>
              <textarea
                id="inline-bible-left"
                rows={2}
                value={effectiveBible.characterLeftSide || ''}
                onChange={(e) => updateField('characterLeftSide', e.target.value)}
                placeholder="如：左手空手拳套、左侧马尾…"
                className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="inline-bible-back"
                className="block text-[11px] font-medium text-indigo-200/90"
              >
                背面外观锁定（N 向生成后自动同步）
              </label>
              <textarea
                id="inline-bible-back"
                rows={2}
                value={effectiveBible.backDesign || ''}
                onChange={(e) => updateField('backDesign', e.target.value)}
                placeholder="如：整块绯红披风从肩垂至小腿、发尾垂落…"
                className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 placeholder-slate-500 focus:border-indigo-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Locked Palette */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-400">
                锁定色板 ({normalizedPalette.length})
              </span>
              <div className="flex items-center gap-1">
                <input
                  type="color"
                  aria-label="选择锁定颜色"
                  value={newColorHex}
                  onChange={(e) => setNewColorHex(e.target.value.toUpperCase())}
                  className="h-5 w-6 cursor-pointer rounded border border-slate-700 bg-transparent"
                />
                <input
                  type="text"
                  aria-label="十六进制色值"
                  value={newColorHex}
                  onChange={(e) => setNewColorHex(e.target.value)}
                  className="w-18 rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                />
                <button
                  type="button"
                  onClick={handleAddColor}
                  className="inline-flex cursor-pointer items-center rounded border border-slate-700 bg-[#111622] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </div>
            {normalizedPalette.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {normalizedPalette.map((hex, idx) => (
                  <span
                    key={`${hex}-${idx}`}
                    className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#111622] px-1.5 py-0.5 font-mono text-[10px] text-slate-200"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-xs border border-white/20"
                      style={{ backgroundColor: hex }}
                      aria-hidden="true"
                    />
                    <span>{hex}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveColor(idx)}
                      aria-label={`移除颜色 ${hex}`}
                      className="cursor-pointer text-slate-500 hover:text-rose-300"
                    >
                      <X className="h-2.5 w-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label htmlFor="inline-bible-outfit" className="block text-[11px] font-medium text-slate-400">
              服装与材质细节
            </label>
            <textarea
              id="inline-bible-outfit"
              rows={2}
              value={effectiveBible.outfitDetails}
              onChange={(e) => updateField('outfitDetails', e.target.value)}
              className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="inline-bible-gear" className="block text-[11px] font-medium text-slate-400">
              装备与武器
            </label>
            <textarea
              id="inline-bible-gear"
              rows={2}
              value={effectiveBible.accessoriesAndWeapons}
              onChange={(e) => updateField('accessoriesAndWeapons', e.target.value)}
              className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="inline-bible-sil" className="block text-[11px] font-medium text-slate-400">
              剪影与比例约束
            </label>
            <textarea
              id="inline-bible-sil"
              rows={2}
              value={effectiveBible.silhouetteSummary}
              onChange={(e) => updateField('silhouetteSummary', e.target.value)}
              className="w-full resize-y rounded-md border border-slate-800 bg-[#111622] p-2 text-[11px] leading-relaxed text-slate-200 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <details className="group rounded-md border border-slate-800/80 bg-[#111622] px-2.5 py-2">
            <summary className="flex cursor-pointer list-none items-center justify-between text-[11px] font-medium text-slate-400 select-none">
              <span>高级：英文主词 / 禁画项 / 视频色幕</span>
              <ChevronDown
                className="h-3.5 w-3.5 transition-transform duration-150 group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="mt-2.5 space-y-2 border-t border-slate-800/80 pt-2.5">
              <div className="grid grid-cols-3 gap-1">
                {CHROMA_OPTIONS.map((opt) => (
                  <button
                    key={opt.hex}
                    type="button"
                    aria-pressed={effectiveBible.recommendedChromaHex === opt.hex}
                    onClick={() => updateField('recommendedChromaHex', opt.hex)}
                    className={`flex cursor-pointer items-center justify-center gap-1 rounded border px-1.5 py-1 font-mono text-[10px] ${
                      effectiveBible.recommendedChromaHex === opt.hex
                        ? 'border-cyan-400/65 bg-cyan-500/18 text-cyan-100'
                        : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="h-2 w-2 rounded-xs border border-white/25"
                      style={{ backgroundColor: opt.hex }}
                      aria-hidden="true"
                    />
                    <span>{opt.label.split(' ')[0]}</span>
                  </button>
                ))}
              </div>
              <textarea
                rows={3}
                aria-label="英文主描述"
                value={effectiveBible.englishPrompt}
                onChange={(e) => updateField('englishPrompt', e.target.value)}
                placeholder="englishPrompt..."
                className="w-full resize-y rounded border border-slate-800 bg-[#0D111A] p-2 font-mono text-[10px] leading-relaxed text-slate-200 focus:border-cyan-400 focus:outline-none"
              />
              <textarea
                rows={2}
                aria-label="禁画项"
                value={effectiveBible.negativeConstraints}
                onChange={(e) => updateField('negativeConstraints', e.target.value)}
                placeholder="negativeConstraints..."
                className="w-full resize-y rounded border border-slate-800 bg-[#0D111A] p-2 font-mono text-[10px] leading-relaxed text-slate-200 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          </details>
        </div>
      )}
    </div>
  )
}
