import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  Loader2,
  Palette,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react'
import {
  normalizeHexColor,
  type CharacterBible,
  type ChromaKeyColor,
} from '@shared/types'

interface CharacterBibleModalProps {
  open: boolean
  onClose: () => void
  bible: CharacterBible | null
  onBibleChange: (next: CharacterBible) => void
  onRegenerateBible: () => Promise<void>
  hasMasterImage: boolean
  demoMode: boolean
  busy: boolean
  regenerating: boolean
}

const CHROMA_OPTIONS: { hex: ChromaKeyColor; label: string }[] = [
  { hex: '#00FF00', label: '绿幕 #00FF00' },
  { hex: '#FF00FF', label: '洋红 #FF00FF' },
  { hex: '#00FFFF', label: '青幕 #00FFFF' },
]

export function CharacterBibleModal({
  open,
  onClose,
  bible,
  onBibleChange,
  onRegenerateBible,
  hasMasterImage,
  demoMode,
  busy,
  regenerating,
}: CharacterBibleModalProps) {
  const [newColorHex, setNewColorHex] = useState('#38BDF8')

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const updateField = <K extends keyof CharacterBible>(key: K, value: CharacterBible[K]) => {
    if (!bible) return
    onBibleChange({ ...bible, [key]: value })
  }

  const normalizedPalette = (bible?.colorPalette || []).map(normalizeHexColor)

  const handleAddColor = () => {
    if (!bible) return
    const clean = normalizeHexColor(newColorHex)
    if (!clean.startsWith('#')) return
    if (normalizedPalette.includes(clean)) return
    updateField('colorPalette', [...normalizedPalette, clean])
  }

  const handleRemoveColor = (idx: number) => {
    if (!bible) return
    updateField(
      'colorPalette',
      normalizedPalette.filter((_, i) => i !== idx)
    )
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bible-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#111622] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10">
              <Palette className="h-4.5 w-4.5 text-amber-300" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="bible-modal-title" className="text-sm font-semibold text-white">
                一致性描述（防后续走样与左右拿反）
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-400">
                第 2 步转 8 方位、第 3 步生动作都会读这份一致性描述来锁定正/侧/背细节、左右手与配色
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy || regenerating || demoMode}
              onClick={() => void onRegenerateBible()}
              title={
                demoMode
                  ? '切到顶部「AI 实时」模式后可让 AI 重写一致性描述'
                  : hasMasterImage
                    ? '调用 Gemini 4 观察当前正面定妆图，重新提炼正/侧/背与左右侧一致性描述（预估 <$0.01）'
                    : '调用 Gemini 4 按角色描述重新生成一致性描述（预估 <$0.01）'
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/12 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition-colors duration-150 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {regenerating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>AI 分析重写中…</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="tabular-nums">
                    {hasMasterImage
                      ? demoMode
                        ? 'AI 看图重写'
                        : 'AI 看图重写 (<$0.01)'
                      : demoMode
                        ? 'AI 生成描述'
                        : 'AI 生成描述 (<$0.01)'}
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭一致性描述窗口"
              className="cursor-pointer rounded-lg p-1.5 text-slate-400 transition-colors duration-150 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="studio-scroll flex-1 space-y-4 overflow-y-auto p-5">
          {/* Plain-Language Scope Banner */}
          <div className="rounded-lg border border-cyan-500/25 bg-cyan-500/8 px-3.5 py-2.5 text-xs leading-relaxed text-slate-300">
            <span className="font-semibold text-cyan-200">什么时候更新与生效？</span>
            每次点「生成/重新生成正面定妆」或「局部微调」后，系统都会自动看图同步这份一致性描述；手动修改条目不会重画现有定妆图，而是立即用于下一步「8 向锚点」与「动画生成」。历史老角色可点右上角
            <span className="mx-1 font-semibold text-cyan-200">AI 看图重写</span>
            一键补齐。
          </div>

          {!bible ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-800 bg-[#0D111A] p-8 text-center">
              <Sparkles className="h-6 w-6 text-slate-500" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-xs font-medium text-slate-200">当前角色还没有一致性描述</p>
                <p className="text-[11px] text-slate-400">
                  生成正面定妆图时会自动同步生成，或者点右上角「AI 生成描述」立刻生成。
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Row 1: Character Name */}
              <div className="space-y-1">
                <label htmlFor="bible-name" className="block text-[11px] font-medium text-slate-300">
                  角色名称
                </label>
                <input
                  id="bible-name"
                  type="text"
                  value={bible.name}
                  onChange={(e) => updateField('name', e.target.value)}
                  className="w-full rounded-lg border border-slate-700/80 bg-[#0D111A] px-3 py-1.5 text-xs text-slate-100 transition-colors duration-150 focus:border-cyan-400"
                />
              </div>

              {/* Asymmetry Toggle + Universal Anatomical Left/Right Lock */}
              <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
                  <span className="flex items-center gap-2 text-slate-200">
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0 text-amber-400"
                      aria-hidden="true"
                    />
                    <span>
                      角色含左右非对称特征
                      <span className="ml-1.5 text-[11px] text-slate-400">
                        （武器、盾牌、眼罩、单肩甲、偏分马尾等；开启后第 2 步自动提醒用「独立 8 方向」）
                      </span>
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={bible.isAsymmetrical}
                    onChange={(e) => updateField('isAsymmetrical', e.target.checked)}
                    className="h-4 w-4 shrink-0 cursor-pointer accent-amber-400"
                  />
                </label>

                <div className="grid grid-cols-1 gap-2.5 border-t border-slate-800/80 pt-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="bible-modal-right-side"
                      className="flex items-center gap-1.5 text-[11px] font-medium text-amber-200"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full bg-amber-400"
                        aria-hidden="true"
                      />
                      <span>角色自身右侧（正面图在画面左半边）</span>
                    </label>
                    <textarea
                      id="bible-modal-right-side"
                      rows={2}
                      value={bible.characterRightSide || ''}
                      onChange={(e) => updateField('characterRightSide', e.target.value)}
                      placeholder="例如：右手握蓝晶长枪、右侧单肩甲、右眼伤疤…（定妆出图或点「AI 看图重写」自动填入）"
                      className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#111622] p-2 text-xs leading-relaxed text-slate-200 placeholder-slate-500 transition-colors duration-150 focus:border-amber-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="bible-modal-left-side"
                      className="flex items-center gap-1.5 text-[11px] font-medium text-sky-200"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full bg-slate-500 ring-1 ring-sky-300/60"
                        aria-hidden="true"
                      />
                      <span>角色自身左侧（正面图在画面右半边）</span>
                    </label>
                    <textarea
                      id="bible-modal-left-side"
                      rows={2}
                      value={bible.characterLeftSide || ''}
                      onChange={(e) => updateField('characterLeftSide', e.target.value)}
                      placeholder="例如：左手空手拳套、左侧马尾飘落、左眼眼罩…（转身到 8 方位会自动投影到对应侧）"
                      className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#111622] p-2 text-xs leading-relaxed text-slate-200 placeholder-slate-500 transition-colors duration-150 focus:border-cyan-400"
                    />
                  </div>
                </div>

                <div className="space-y-1 border-t border-slate-800/80 pt-2.5">
                  <label
                    htmlFor="bible-modal-back-design"
                    className="flex items-center gap-1.5 text-[11px] font-medium text-indigo-200"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full bg-indigo-400"
                      aria-hidden="true"
                    />
                    <span>背面外观锁定（正北 N 生成/微调后自动看图锁定，供 NW / NE / 侧面与背面动画共用）</span>
                  </label>
                  <textarea
                    id="bible-modal-back-design"
                    rows={2}
                    value={bible.backDesign || ''}
                    onChange={(e) => updateField('backDesign', e.target.value)}
                    placeholder="例如：整块外披从肩部连贯垂至小腿、发尾垂落、背包/箭袋/翅膀/背甲结构…（留空将自动从正北 N 图提取）"
                    className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#111622] p-2 text-xs leading-relaxed text-slate-200 placeholder-slate-500 transition-colors duration-150 focus:border-indigo-400"
                  />
                </div>
              </div>

              {/* Editable Color Palette */}
              <div className="space-y-2 rounded-lg border border-slate-800 bg-[#0D111A] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-300">
                    锁定主色板（共 {normalizedPalette.length} 色 · 点 × 移除）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      aria-label="选择要添加的锁定色"
                      value={newColorHex}
                      onChange={(e) => setNewColorHex(e.target.value.toUpperCase())}
                      className="h-6 w-7 cursor-pointer rounded border border-slate-700 bg-transparent"
                    />
                    <input
                      type="text"
                      aria-label="输入十六进制色值"
                      value={newColorHex}
                      onChange={(e) => setNewColorHex(e.target.value)}
                      className="w-20 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 font-mono text-[11px] text-slate-200"
                    />
                    <button
                      type="button"
                      onClick={handleAddColor}
                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-[#111622] px-2 py-0.5 text-[11px] text-slate-200 transition-colors duration-150 hover:border-cyan-400/50 hover:text-cyan-200"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>添加</span>
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {normalizedPalette.map((hex, idx) => (
                    <span
                      key={`${hex}-${idx}`}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#111622] px-2 py-1 font-mono text-[11px] text-slate-200"
                    >
                      <span
                        className="h-3 w-3 rounded-xs border border-white/20"
                        style={{ backgroundColor: hex }}
                        aria-hidden="true"
                      />
                      <span>{hex}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveColor(idx)}
                        aria-label={`移除颜色 ${hex}`}
                        className="cursor-pointer text-slate-500 transition-colors hover:text-rose-300"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              {/* Outfit Details (Front / Side / Back) */}
              <div className="space-y-1">
                <label
                  htmlFor="bible-modal-outfit"
                  className="block text-[11px] font-medium text-slate-300"
                >
                  正 / 侧 / 背服装一致性描述（重点约束背面与侧面）
                </label>
                <textarea
                  id="bible-modal-outfit"
                  rows={4}
                  value={bible.outfitDetails}
                  onChange={(e) => updateField('outfitDetails', e.target.value)}
                  className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#0D111A] p-2.5 text-xs leading-relaxed text-slate-200 transition-colors duration-150 focus:border-cyan-400"
                />
              </div>

              {/* Accessories + Proportions */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label
                    htmlFor="bible-modal-gear"
                    className="block text-[11px] font-medium text-slate-300"
                  >
                    装备与武器（注明左右手持）
                  </label>
                  <textarea
                    id="bible-modal-gear"
                    rows={3}
                    value={bible.accessoriesAndWeapons}
                    onChange={(e) => updateField('accessoriesAndWeapons', e.target.value)}
                    className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#0D111A] p-2.5 text-xs leading-relaxed text-slate-200 transition-colors duration-150 focus:border-cyan-400"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="bible-modal-proportions"
                    className="block text-[11px] font-medium text-slate-300"
                  >
                    头身比例与轮廓约束
                  </label>
                  <textarea
                    id="bible-modal-proportions"
                    rows={3}
                    value={bible.proportionsNote}
                    onChange={(e) => updateField('proportionsNote', e.target.value)}
                    className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#0D111A] p-2.5 text-xs leading-relaxed text-slate-200 transition-colors duration-150 focus:border-cyan-400"
                  />
                </div>
              </div>

              {/* Silhouette Summary */}
              <div className="space-y-1">
                <label
                  htmlFor="bible-modal-silhouette"
                  className="block text-[11px] font-medium text-slate-300"
                >
                  核心剪影特征
                </label>
                <textarea
                  id="bible-modal-silhouette"
                  rows={2}
                  value={bible.silhouetteSummary}
                  onChange={(e) => updateField('silhouetteSummary', e.target.value)}
                  className="w-full resize-y rounded-lg border border-slate-700/80 bg-[#0D111A] p-2.5 text-xs leading-relaxed text-slate-200 transition-colors duration-150 focus:border-cyan-400"
                />
              </div>

              {/* Advanced Underlying English Prompt, Negative Constraints & Video Chroma Key */}
              <details className="group rounded-lg border border-slate-800 bg-[#0D111A] px-3.5 py-2.5">
                <summary className="flex cursor-pointer list-none items-center justify-between text-xs font-medium text-slate-300 select-none">
                  <span>高级：底层英文主提示词、禁画约束与第 3 步视频纯色幕</span>
                  <ChevronDown
                    className="h-4 w-4 text-slate-500 transition-transform duration-150 group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <div className="mt-3 space-y-3 border-t border-slate-800/80 pt-3">
                  <div className="space-y-1">
                    <span className="block text-[11px] font-medium text-slate-400">
                      第 3 步 Omni 视频纯色幕（仅 MP4 视频抠图时使用，第 1/2 步透明图不用）
                    </span>
                    <div className="grid max-w-sm grid-cols-3 gap-1.5">
                      {CHROMA_OPTIONS.map((opt) => (
                        <button
                          key={opt.hex}
                          type="button"
                          aria-pressed={bible.recommendedChromaHex === opt.hex}
                          onClick={() => updateField('recommendedChromaHex', opt.hex)}
                          className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 font-mono text-[10px] transition-colors duration-150 ${
                            bible.recommendedChromaHex === opt.hex
                              ? 'border-cyan-400/65 bg-cyan-500/18 text-cyan-100'
                              : 'border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-xs border border-white/25"
                            style={{ backgroundColor: opt.hex }}
                            aria-hidden="true"
                          />
                          <span>{opt.label.split(' ')[0]}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="bible-modal-en-prompt"
                      className="block text-[11px] font-medium text-slate-400"
                    >
                      英文主描述（englishPrompt）
                    </label>
                    <textarea
                      id="bible-modal-en-prompt"
                      rows={4}
                      value={bible.englishPrompt}
                      onChange={(e) => updateField('englishPrompt', e.target.value)}
                      className="w-full resize-y rounded-lg border border-slate-800 bg-[#111622] p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 focus:border-cyan-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="bible-modal-neg"
                      className="block text-[11px] font-medium text-slate-400"
                    >
                      禁画项（negativeConstraints）
                    </label>
                    <textarea
                      id="bible-modal-neg"
                      rows={2}
                      value={bible.negativeConstraints}
                      onChange={(e) => updateField('negativeConstraints', e.target.value)}
                      className="w-full resize-y rounded-lg border border-slate-800 bg-[#111622] p-2.5 font-mono text-[11px] leading-relaxed text-slate-200 focus:border-cyan-400"
                    />
                  </div>
                </div>
              </details>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-800 bg-[#0D111A] px-5 py-3">
          <span className="text-[11px] text-slate-400">
            修改实时生效并自动保存至当前角色文件夹
          </span>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-lg bg-cyan-400 px-4 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-cyan-300"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
