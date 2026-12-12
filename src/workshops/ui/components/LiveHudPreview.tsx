import { useEffect, useMemo, useState } from 'react'
import { Heart, Layers, Moon, Sparkles } from 'lucide-react'
import type { CharacterSummary } from '@shared/character'
import {
  UI_CATEGORY_META,
  type SceneRecord,
  type SceneSummary,
  type StylePack,
  type UiAsset,
  type UiHudThemeBinding,
} from '@shared/types'
import {
  PlayableCharacterCanvas,
  type PlayableSceneBackdrop,
} from '@/components/PlayableCharacterCanvas'
import { useCharacterRuntime } from '@/workshops/character/hooks/useCharacterRuntime'
import { NineSliceBox } from './NineSliceBox'
import type { HudHotbarIconItem } from './NineSliceStretchCanvas'

export interface LiveHudPreviewProps {
  gameId: string | null
  activeStylePack: StylePack | null
  uiAssets: readonly UiAsset[]
  selectedAsset: UiAsset | null
  hotbarIcons: readonly HudHotbarIconItem[]
  characters: readonly CharacterSummary[]
  preferredCharacterId?: string | null
  scenes: readonly SceneSummary[]
  activeScene: SceneRecord | null
  selectedSceneId: string | null
  onSelectSceneId: (sceneId: string) => void
  hudBinding?: UiHudThemeBinding | null
  onHudBindingChange: (next: UiHudThemeBinding) => void
  active: boolean
}

export function LiveHudPreview({
  gameId,
  activeStylePack,
  uiAssets,
  selectedAsset,
  hotbarIcons,
  characters,
  preferredCharacterId,
  scenes,
  activeScene,
  selectedSceneId,
  onSelectSceneId,
  hudBinding,
  onHudBindingChange,
  active,
}: LiveHudPreviewProps) {
  const isPixelStyle = activeStylePack?.techSpecs.artRoute === 'pixel'
  const [stageMode, setStageMode] = useState<'dark_hud' | 'playable_scene'>('playable_scene')
  const [hpPct, setHpPct] = useState(82)
  const [hpTrailPct, setHpTrailPct] = useState(82)
  const [mpPct, setMpPct] = useState(66)
  const [showHudDialog, setShowHudDialog] = useState(true)
  const [selectedCharacterId, setSelectedCharacterId] = useState<string>(
    preferredCharacterId ?? characters[0]?.id ?? '__demo__'
  )

  // Keep selectedCharacterId valid when characters list loads
  useEffect(() => {
    if (selectedCharacterId === '__demo__') {
      if (preferredCharacterId && characters.some((c) => c.id === preferredCharacterId)) {
        setSelectedCharacterId(preferredCharacterId)
      } else if (characters[0]) {
        setSelectedCharacterId(characters[0].id)
      }
      return
    }
    if (characters.length > 0 && !characters.some((c) => c.id === selectedCharacterId)) {
      setSelectedCharacterId(preferredCharacterId ?? characters[0].id)
    }
  }, [characters, preferredCharacterId, selectedCharacterId])

  useEffect(() => {
    if (hpTrailPct <= hpPct) {
      setHpTrailPct(hpPct)
      return
    }
    const timer = window.setTimeout(() => setHpTrailPct(hpPct), 380)
    return () => window.clearTimeout(timer)
  }, [hpPct, hpTrailPct])

  const effectiveCharId = selectedCharacterId === '__demo__' ? null : selectedCharacterId
  const {
    runtime: activeCharacterRuntime,
    previewUrl: activeCharacterPreviewUrl,
  } = useCharacterRuntime(gameId, effectiveCharId, activeStylePack)

  const panels = useMemo(() => uiAssets.filter((a) => a.category === 'panel'), [uiAssets])
  const buttons = useMemo(() => uiAssets.filter((a) => a.category === 'button'), [uiAssets])
  const bars = useMemo(() => uiAssets.filter((a) => a.category === 'bar_frame'), [uiAssets])
  const slots = useMemo(() => uiAssets.filter((a) => a.category === 'slot_frame'), [uiAssets])

  const hudPanel =
    panels.find((a) => a.id === hudBinding?.panelId) ||
    (selectedAsset?.category === 'panel' ? selectedAsset : null) ||
    panels[0] ||
    null
  const hudButton =
    buttons.find((a) => a.id === hudBinding?.buttonId) ||
    (selectedAsset?.category === 'button' ? selectedAsset : null) ||
    buttons[0] ||
    null
  const hudBar =
    bars.find((a) => a.id === hudBinding?.barFrameId) ||
    (selectedAsset?.category === 'bar_frame' ? selectedAsset : null) ||
    bars[0] ||
    null
  const hudSlot =
    slots.find((a) => a.id === hudBinding?.slotFrameId) ||
    (selectedAsset?.category === 'slot_frame' ? selectedAsset : null) ||
    slots[0] ||
    null

  const updateSlot = (slot: keyof UiHudThemeBinding, value: string) => {
    onHudBindingChange({
      panelId: hudBinding?.panelId ?? hudPanel?.id ?? null,
      buttonId: hudBinding?.buttonId ?? hudButton?.id ?? null,
      barFrameId: hudBinding?.barFrameId ?? hudBar?.id ?? null,
      slotFrameId: hudBinding?.slotFrameId ?? hudSlot?.id ?? null,
      [slot]: value || null,
    })
  }

  const hudBackdrop: PlayableSceneBackdrop = useMemo(() => {
    if (activeScene && activeScene.layers.length > 0) {
      return { kind: 'scene_layers', layers: activeScene.layers, isPixelStyle }
    }
    if (activeScene?.masterUrl) {
      return { kind: 'master_image', imageUrl: activeScene.masterUrl, isPixelStyle }
    }
    return { kind: 'tile', tileUrl: activeScene?.tileUrl || '', isPixelStyle }
  }, [activeScene, isPixelStyle])

  const renderHudOverlay = (topOffsetClass: string) => (
    <div
      className={`pointer-events-none absolute inset-x-0 ${topOffsetClass} bottom-0 z-20 flex flex-col justify-between p-3.5`}
    >
      {/* Top-Left: Hero Portrait + Real Generated HP/MP Bar Frame */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 rounded-xl bg-slate-950/50 p-1.5 backdrop-blur-[2px]">
          <NineSliceBox
            imageUrl={hudSlot?.imageUrl}
            margins={hudSlot?.sliceMargins || UI_CATEGORY_META.slot_frame.defaultMargins}
            width={54}
            height={54}
            pixelCrisp={hudSlot?.isPixelStyle}
          >
            {activeCharacterPreviewUrl && (
              <img
                src={activeCharacterPreviewUrl}
                alt={activeCharacterRuntime.name}
                className="h-10 w-10 rounded object-contain"
              />
            )}
          </NineSliceBox>

          <div className="space-y-1">
            <div className="text-[11px] font-bold text-white drop-shadow">
              {activeCharacterRuntime.name} · Lv.24
            </div>
            {/* HP Bar */}
            <div className="relative h-6 w-48">
              <div className="absolute inset-x-2.5 inset-y-1.5 overflow-hidden rounded-xs bg-slate-950/90">
                <div
                  className="absolute inset-y-0 left-0 bg-amber-200/90 transition-[width] duration-300"
                  style={{ width: `${hpTrailPct}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 bg-gradient-to-b from-rose-400 to-rose-700 transition-[width] duration-150"
                  style={{ width: `${hpPct}%` }}
                />
              </div>
              <NineSliceBox
                imageUrl={hudBar?.imageUrl}
                margins={hudBar?.sliceMargins || UI_CATEGORY_META.bar_frame.defaultMargins}
                width={192}
                height={24}
                pixelCrisp={hudBar?.isPixelStyle}
                cornerScale={0.28}
              >
                <span className="font-mono text-[9px] font-bold text-white drop-shadow tabular-nums">
                  HP {hpPct}%
                </span>
              </NineSliceBox>
            </div>

            {/* MP Bar */}
            <div className="relative h-4 w-40">
              <div className="absolute inset-x-2 inset-y-1 overflow-hidden rounded-xs bg-slate-950/90">
                <div
                  className="absolute inset-y-0 left-0 bg-gradient-to-b from-sky-400 to-blue-700 transition-[width] duration-150"
                  style={{ width: `${mpPct}%` }}
                />
              </div>
              <NineSliceBox
                imageUrl={hudBar?.imageUrl}
                margins={hudBar?.sliceMargins || UI_CATEGORY_META.bar_frame.defaultMargins}
                width={160}
                height={16}
                pixelCrisp={hudBar?.isPixelStyle}
                cornerScale={0.22}
              />
            </div>
          </div>
        </div>

        {stageMode === 'dark_hud' && (
          <div className="rounded-lg border border-sky-500/30 bg-slate-950/75 px-2.5 py-1.5 text-right text-[10px] text-sky-200">
            <div className="font-semibold">深色 HUD 透明底质检（L-015）</div>
            <div className="text-slate-400">检查面板/按钮/血条/槽框外缘无白框与白雾</div>
          </div>
        )}
      </div>

      {/* Bottom HUD: Optional 9-Slice RPG Dialog Panel + 1-6 Skill Hotbar */}
      <div className="flex flex-col items-center gap-2 pb-4">
        {showHudDialog && (
          <div className="pointer-events-auto max-w-full">
            <NineSliceBox
              imageUrl={hudPanel?.imageUrl}
              margins={hudPanel?.sliceMargins || UI_CATEGORY_META.panel.defaultMargins}
              width={520}
              height={92}
              pixelCrisp={hudPanel?.isPixelStyle}
              cornerScale={0.35}
            >
              <div className="flex w-full items-center justify-between gap-4 px-7 py-3">
                <div className="min-w-0 flex-1 space-y-0.5 text-left">
                  <div className="text-[11px] font-bold text-amber-200 drop-shadow">
                    {activeCharacterRuntime.name}
                  </div>
                  <p className="truncate text-xs text-slate-100 drop-shadow">
                    「遗迹入口的封印已经解开，前方发现一座秘银宝箱与未知魔力波动……」
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowHudDialog(false)}
                  className="shrink-0 cursor-pointer border-0 bg-transparent p-0"
                >
                  <NineSliceBox
                    imageUrl={hudButton?.imageUrl}
                    margins={hudButton?.sliceMargins || UI_CATEGORY_META.button.defaultMargins}
                    width={108}
                    height={36}
                    pixelCrisp={hudButton?.isPixelStyle}
                    cornerScale={0.32}
                  >
                    <span className="text-[11px] font-bold text-white drop-shadow">继续探索</span>
                  </NineSliceBox>
                </button>
              </div>
            </NineSliceBox>
          </div>
        )}

        {/* Bottom 1-6 Action Bar using Real Slot Frame + Game Prop/Equipment Icons */}
        <div className="flex items-center gap-1.5 rounded-xl bg-slate-950/55 px-2.5 py-1.5 backdrop-blur-[2px]">
          {Array.from({ length: 6 }).map((_, idx) => {
            const icon = hotbarIcons[idx] || null
            return (
              <NineSliceBox
                key={idx}
                imageUrl={hudSlot?.imageUrl}
                margins={hudSlot?.sliceMargins || UI_CATEGORY_META.slot_frame.defaultMargins}
                width={46}
                height={46}
                pixelCrisp={hudSlot?.isPixelStyle}
                cornerScale={0.32}
              >
                {icon && (
                  <img
                    src={icon.imageUrl}
                    alt={icon.name}
                    className="h-8 w-8 rounded-xs object-contain"
                  />
                )}
                <span className="pointer-events-none absolute top-0.5 left-1.5 font-mono text-[9px] font-bold text-slate-100 drop-shadow">
                  {idx + 1}
                </span>
              </NineSliceBox>
            )
          })}
        </div>
      </div>
    </div>
  )

  return (
    <div className="space-y-3.5">
      {/* Top Action & Mode Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="HUD 底图模式"
            className="inline-flex rounded-lg border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={stageMode === 'playable_scene'}
              onClick={() => setStageMode('playable_scene')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold ${
                stageMode === 'playable_scene'
                  ? 'bg-sky-500/20 text-sky-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="size-3" aria-hidden="true" />
              <span>全工坊实景试玩</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={stageMode === 'dark_hud'}
              onClick={() => setStageMode('dark_hud')}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 font-semibold ${
                stageMode === 'dark_hud'
                  ? 'bg-indigo-500/25 text-indigo-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Moon className="size-3" aria-hidden="true" />
              <span>纯暗 HUD 透底质检</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setHpPct((v) => Math.max(8, v - 22))}
            className="inline-flex cursor-pointer items-center gap-1 rounded border border-rose-500/45 bg-rose-500/18 px-2.5 py-1 font-semibold text-rose-100 hover:bg-rose-500/28"
          >
            <Heart className="size-3" aria-hidden="true" />
            <span>受击掉血 (-22%)</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setHpPct(100)
              setMpPct(100)
            }}
            className="cursor-pointer rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-100 hover:bg-emerald-500/25"
          >
            喝药回满
          </button>
          <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
            <input
              type="checkbox"
              checked={showHudDialog}
              onChange={(e) => setShowHudDialog(e.target.checked)}
              className="accent-sky-400"
            />
            <span>叠放 NPC 对话框</span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {stageMode === 'playable_scene' && (
            <>
              <select
                aria-label="选择实景角色"
                value={selectedCharacterId}
                onChange={(e) => setSelectedCharacterId(e.target.value)}
                className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
              >
                {characters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    角色：{ch.name}
                  </option>
                ))}
                <option value="__demo__">演示角色（圣焰女武神）</option>
              </select>

              {scenes.length > 0 && (
                <select
                  aria-label="选择实景底图场景"
                  value={selectedSceneId || ''}
                  onChange={(e) => onSelectSceneId(e.target.value)}
                  className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
                >
                  {scenes.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      场景：{sc.name}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>
      </div>

      {/* Persistent Per-Game HUD Theme Binding Selector */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800/90 bg-[#111622] px-4 py-2.5 text-[11px] sm:grid-cols-4">
        <label className="space-y-1">
          <span className="text-slate-400">对话面板（自动保存）</span>
          <select
            value={hudPanel?.id || ''}
            onChange={(e) => updateSlot('panelId', e.target.value)}
            className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
          >
            {panels.length === 0 && <option value="">未生成面板</option>}
            {panels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">主确认按钮</span>
          <select
            value={hudButton?.id || ''}
            onChange={(e) => updateSlot('buttonId', e.target.value)}
            className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
          >
            {buttons.length === 0 && <option value="">未生成按钮</option>}
            {buttons.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">HP / MP 条框</span>
          <select
            value={hudBar?.id || ''}
            onChange={(e) => updateSlot('barFrameId', e.target.value)}
            className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
          >
            {bars.length === 0 && <option value="">未生成条框</option>}
            {bars.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1">
          <span className="text-slate-400">头像 / 技能方槽</span>
          <select
            value={hudSlot?.id || ''}
            onChange={(e) => updateSlot('slotFrameId', e.target.value)}
            className="w-full cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-1 text-slate-100"
          >
            {slots.length === 0 && <option value="">未生成方槽</option>}
            {slots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Main Live Stage */}
      {stageMode === 'playable_scene' ? (
        <div className="relative mx-auto max-w-[854px]">
          <PlayableCharacterCanvas
            runtime={activeCharacterRuntime}
            backdrop={hudBackdrop}
            active={active && stageMode === 'playable_scene'}
          />
          {renderHudOverlay('top-[46px]')}
        </div>
      ) : (
        <div className="relative mx-auto aspect-video w-full max-w-[854px] overflow-hidden rounded-xl border border-slate-800 bg-[radial-gradient(ellipse_at_center,_#161E2E_0%,_#090C12_72%,_#05070B_100%)] shadow-xl">
          {/* Subtle dark dungeon spatial grid for checking subtle halo/white-box artifacts */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(148,163,184,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.12) 1px, transparent 1px)',
              backgroundSize: '32px 32px',
            }}
          />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex flex-col items-center gap-1.5 text-center opacity-55">
              <Sparkles className="size-6 text-slate-500" aria-hidden="true" />
              <span className="text-xs font-medium text-slate-400">
                纯暗游戏 HUD 叠加验视面（#090C12）
              </span>
              <span className="text-[10px] text-slate-500">
                可直接核验透明 PNG 与 svg_layering 产物外缘无任何白框、灰雾或锯齿
              </span>
            </div>
          </div>
          {renderHudOverlay('top-0')}
        </div>
      )}
    </div>
  )
}
