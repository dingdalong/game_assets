import { useEffect, useState } from 'react'
import { Heart, Maximize2 } from 'lucide-react'
import type { NineSliceMargins, UiAsset } from '@shared/types'
import type { UiButtonState } from '@/lib/uiExport'
import { NineSliceBox } from './NineSliceBox'
import type { UiCanvasBackdrop } from './InteractiveNineSliceEditor'

export interface HudHotbarIconItem {
  id: string
  name: string
  imageUrl: string
  fullBleed?: boolean
}

export interface NineSliceStretchCanvasProps {
  asset: UiAsset
  margins: NineSliceMargins
  characterName: string
  hotbarIcons: readonly HudHotbarIconItem[]
  backdrop: UiCanvasBackdrop
  stretchW: number
  stretchH: number
  onStretchWChange: (w: number) => void
  onStretchHChange: (h: number) => void
}

const MULTI_SIZE_PRESETS: Record<
  UiAsset['category'],
  readonly { id: string; label: string; w: number; h: number; sample: string }[]
> = {
  panel: [
    { id: 'tag', label: '紧凑提示框', w: 196, h: 64, sample: '获得秘银钥匙 ×1' },
    { id: 'banner', label: '宽幅对话栏', w: 348, h: 92, sample: '「遗迹封印已解开，请前往圣殿中庭。」' },
    { id: 'tall', label: '竖长物品栏', w: 172, h: 148, sample: '力量 +18\n暴击 +6%\n护甲 +24' },
  ],
  button: [
    { id: 'sm', label: '紧凑按钮', w: 112, h: 36, sample: '确认' },
    { id: 'md', label: '标准主按钮', w: 188, h: 48, sample: '开启冒险' },
    { id: 'lg', label: '通栏大按钮', w: 284, h: 56, sample: '进入圣殿秘境' },
  ],
  bar_frame: [
    { id: 'mini', label: '小怪头顶血条', w: 140, h: 20, sample: '' },
    { id: 'hero', label: '主角标准血条', w: 240, h: 32, sample: 'HP 980 / 1200' },
    { id: 'boss', label: 'BOSS 宽幅血条', w: 380, h: 40, sample: '古林守护者 · 76%' },
  ],
  slot_frame: [
    { id: 's44', label: '44px 快捷栏', w: 44, h: 44, sample: '1' },
    { id: 's64', label: '64px 背包格', w: 64, h: 64, sample: '2' },
    { id: 's96', label: '96px 装备大槽', w: 96, h: 96, sample: '3' },
  ],
}

export function NineSliceStretchCanvas({
  asset,
  margins,
  characterName,
  hotbarIcons,
  backdrop,
  stretchW,
  stretchH,
  onStretchWChange,
  onStretchHChange,
}: NineSliceStretchCanvasProps) {
  const [interactiveBtnState, setInteractiveBtnState] = useState<UiButtonState>('normal')
  const [hpPct, setHpPct] = useState(82)
  const [hpTrailPct, setHpTrailPct] = useState(82)

  // Smooth delayed HP damage-trail animation
  useEffect(() => {
    if (hpTrailPct <= hpPct) {
      setHpTrailPct(hpPct)
      return
    }
    const timer = window.setTimeout(() => setHpTrailPct(hpPct), 380)
    return () => window.clearTimeout(timer)
  }, [hpPct, hpTrailPct])

  const backdropClass =
    backdrop === 'dark_hud'
      ? 'bg-[#070A10]'
      : backdrop === 'light'
        ? 'bg-slate-200'
        : 'pixel-checker'

  const multiSizes = MULTI_SIZE_PRESETS[asset.category]

  return (
    <div className="space-y-4">
      {/* Main Interactive Stretch Stage */}
      <section className="space-y-3 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Maximize2 className="size-3.5 text-sky-300" aria-hidden="true" />
            <span className="text-xs font-semibold text-white">
              Retina 实时 9-Slice 拉伸画布：{asset.name}
            </span>
            <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-sky-200 tabular-nums">
              {stretchW}×{stretchH}px CSS
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                onStretchWChange(240)
                onStretchHChange(72)
              }}
              className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50 hover:text-white"
            >
              紧凑尺寸
            </button>
            <button
              type="button"
              onClick={() => {
                onStretchWChange(520)
                onStretchHChange(156)
              }}
              className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50 hover:text-white"
            >
              宽对话框
            </button>
            <button
              type="button"
              onClick={() => {
                onStretchWChange(260)
                onStretchHChange(240)
              }}
              className="cursor-pointer rounded border border-slate-800 bg-[#0D111A] px-2 py-0.5 text-slate-300 hover:border-sky-400/50 hover:text-white"
            >
              竖长列表
            </button>
          </div>
        </div>

        {/* Sliders */}
        <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800/80 bg-[#0D111A] px-3 py-2.5 text-xs sm:grid-cols-2">
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">拉伸宽度 (W)</span>
              <span className="font-mono text-sky-300 tabular-nums">{stretchW}px</span>
            </div>
            <input
              type="range"
              min={64}
              max={640}
              step={4}
              value={stretchW}
              onChange={(e) => onStretchWChange(Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>
          <label className="block space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-300">拉伸高度 (H)</span>
              <span className="font-mono text-sky-300 tabular-nums">{stretchH}px</span>
            </div>
            <input
              type="range"
              min={32}
              max={300}
              step={4}
              value={stretchH}
              onChange={(e) => onStretchHChange(Number(e.target.value))}
              className="w-full accent-sky-400"
            />
          </label>
        </div>

        {/* Interactive Render Container */}
        <div
          className={`pf-contain-widget flex min-h-[260px] items-center justify-center overflow-auto rounded-xl border border-slate-800 p-6 ${backdropClass}`}
        >
          {asset.category === 'panel' && (
            <NineSliceBox
              imageUrl={asset.imageUrl}
              margins={margins}
              width={stretchW}
              height={stretchH}
              pixelCrisp={asset.isPixelStyle}
            >
              <div className="w-full space-y-1.5 px-7 py-5 text-left">
                <div className="text-xs font-bold tracking-wide text-amber-200 drop-shadow">
                  {characterName}
                </div>
                <p className="text-xs leading-relaxed text-slate-100 drop-shadow">
                  「晨雾古林深处的秘银宝箱已感应到圣光符文——拖动上方宽高滑块，观察四角纹饰在 Retina 屏下是否始终保持锐利不变形。」
                </p>
              </div>
            </NineSliceBox>
          )}

          {asset.category === 'button' && (
            <div className="space-y-5">
              <div className="flex flex-col items-center gap-2">
                <span className="text-[11px] text-slate-400">
                  实时交互测试（悬停 / 按下体验反馈）
                </span>
                <button
                  type="button"
                  onPointerEnter={() => setInteractiveBtnState('hover')}
                  onPointerLeave={() => setInteractiveBtnState('normal')}
                  onPointerDown={() => setInteractiveBtnState('pressed')}
                  onPointerUp={() => setInteractiveBtnState('hover')}
                  className="cursor-pointer border-0 bg-transparent p-0"
                >
                  <NineSliceBox
                    imageUrl={asset.imageUrl}
                    margins={margins}
                    width={stretchW}
                    height={stretchH}
                    pixelCrisp={asset.isPixelStyle}
                    buttonState={interactiveBtnState}
                  >
                    <span className="text-sm font-bold tracking-wider text-white drop-shadow">
                      开启圣殿冒险
                    </span>
                  </NineSliceBox>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(
                  [
                    { st: 'normal', label: 'Normal 常态' },
                    { st: 'hover', label: 'Hover 悬停' },
                    { st: 'pressed', label: 'Pressed 按下' },
                    { st: 'disabled', label: 'Disabled 禁用' },
                  ] as const
                ).map((item) => (
                  <div key={item.st} className="flex flex-col items-center gap-1.5">
                    <NineSliceBox
                      imageUrl={asset.imageUrl}
                      margins={margins}
                      width={136}
                      height={44}
                      pixelCrisp={asset.isPixelStyle}
                      buttonState={item.st}
                    >
                      <span
                        className={`text-[11px] font-bold drop-shadow ${
                          item.st === 'disabled' ? 'text-slate-400' : 'text-white'
                        }`}
                      >
                        确认
                      </span>
                    </NineSliceBox>
                    <span className="font-mono text-[10px] text-slate-400">{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {asset.category === 'bar_frame' && (
            <div className="space-y-4">
              <div className="relative" style={{ width: stretchW, height: stretchH }}>
                <div
                  className="absolute overflow-hidden rounded-sm bg-slate-950/85"
                  style={{
                    left: `${Math.max(5, margins.left * 42)}%`,
                    right: `${Math.max(5, margins.right * 42)}%`,
                    top: `${Math.max(16, margins.top * 75)}%`,
                    bottom: `${Math.max(16, margins.bottom * 75)}%`,
                  }}
                >
                  <div
                    className="absolute inset-y-0 left-0 bg-amber-200/90 transition-[width] duration-300"
                    style={{ width: `${hpTrailPct}%` }}
                  />
                  <div
                    className="absolute inset-y-0 left-0 bg-gradient-to-b from-rose-400 via-rose-500 to-rose-700 transition-[width] duration-150"
                    style={{ width: `${hpPct}%` }}
                  />
                </div>
                <NineSliceBox
                  imageUrl={asset.imageUrl}
                  margins={margins}
                  width={stretchW}
                  height={stretchH}
                  pixelCrisp={asset.isPixelStyle}
                  className="pointer-events-none"
                >
                  <span className="font-mono text-xs font-bold text-white drop-shadow tabular-nums">
                    HP {hpPct * 12} / 1200
                  </span>
                </NineSliceBox>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setHpPct((v) => Math.max(0, v - 25))}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-rose-500/45 bg-rose-500/18 px-3 py-1 text-xs font-semibold text-rose-100 hover:bg-rose-500/28"
                >
                  <Heart className="size-3" aria-hidden="true" />
                  <span>模拟受击 (-25%)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHpPct(100)}
                  className="cursor-pointer rounded-md border border-emerald-500/45 bg-emerald-500/18 px-3 py-1 text-xs font-semibold text-emerald-100 hover:bg-emerald-500/28"
                >
                  回满生命
                </button>
              </div>
            </div>
          )}

          {asset.category === 'slot_frame' && (
            <div className="flex flex-wrap items-center justify-center gap-4">
              {(hotbarIcons.length > 0
                ? hotbarIcons.slice(0, 4)
                : [{ id: 'empty', name: '空槽位', imageUrl: '', fullBleed: false }]
              ).map((icon, idx) => (
                <NineSliceBox
                  key={icon.id}
                  imageUrl={asset.imageUrl}
                  margins={margins}
                  width={stretchW}
                  height={stretchH}
                  pixelCrisp={asset.isPixelStyle}
                >
                  {icon.imageUrl && (
                    <img
                      src={icon.imageUrl}
                      alt={icon.name}
                      style={{
                        width: Math.round(stretchW * 0.72),
                        height: Math.round(stretchH * 0.72),
                      }}
                      className="rounded object-contain"
                    />
                  )}
                  <span className="pointer-events-none absolute top-1.5 left-2 font-mono text-[10px] font-bold text-slate-200 drop-shadow">
                    {idx + 1}
                  </span>
                </NineSliceBox>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Multi-Size Retina Matrix (Simultaneous Aspect-Ratio Verification) */}
      <section className="space-y-2.5 rounded-xl border border-slate-800/90 bg-[#111622] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-100">
            多尺寸拉伸同步比对（Retina 物理像素直出 · 零 512px 糊化）
          </span>
          <span className="text-[10px] text-slate-400">
            同时检验极端宽高比下四角圆弧、边线厚度与中心填色
          </span>
        </div>

        <div
          className={`flex flex-wrap items-end justify-around gap-4 overflow-x-auto rounded-lg border border-slate-800 p-4 ${backdropClass}`}
        >
          {multiSizes.map((preset) => (
            <div key={preset.id} className="flex flex-col items-center gap-2">
              {asset.category === 'bar_frame' ? (
                <div className="relative" style={{ width: preset.w, height: preset.h }}>
                  <div
                    className="absolute overflow-hidden rounded-xs bg-slate-950/85"
                    style={{
                      left: `${Math.max(5, margins.left * 42)}%`,
                      right: `${Math.max(5, margins.right * 42)}%`,
                      top: `${Math.max(16, margins.top * 75)}%`,
                      bottom: `${Math.max(16, margins.bottom * 75)}%`,
                    }}
                  >
                    <div
                      className="absolute inset-y-0 left-0 bg-gradient-to-b from-rose-400 to-rose-700"
                      style={{ width: '76%' }}
                    />
                  </div>
                  <NineSliceBox
                    imageUrl={asset.imageUrl}
                    margins={margins}
                    width={preset.w}
                    height={preset.h}
                    pixelCrisp={asset.isPixelStyle}
                    cornerScale={preset.h < 28 ? 0.28 : 0.38}
                  >
                    {preset.sample && (
                      <span className="font-mono text-[10px] font-bold text-white drop-shadow">
                        {preset.sample}
                      </span>
                    )}
                  </NineSliceBox>
                </div>
              ) : (
                <NineSliceBox
                  imageUrl={asset.imageUrl}
                  margins={margins}
                  width={preset.w}
                  height={preset.h}
                  pixelCrisp={asset.isPixelStyle}
                  cornerScale={Math.min(preset.w, preset.h) < 60 ? 0.3 : 0.42}
                >
                  {asset.category === 'slot_frame' ? (
                    <>
                      {hotbarIcons[Number(preset.sample) - 1]?.imageUrl && (
                        <img
                          src={hotbarIcons[Number(preset.sample) - 1].imageUrl}
                          alt={hotbarIcons[Number(preset.sample) - 1].name}
                          style={{
                            width: Math.round(preset.w * 0.68),
                            height: Math.round(preset.h * 0.68),
                          }}
                          className="rounded-xs object-contain"
                        />
                      )}
                      <span className="pointer-events-none absolute top-1 left-1.5 font-mono text-[9px] font-bold text-slate-200 drop-shadow">
                        {preset.sample}
                      </span>
                    </>
                  ) : (
                    <span className="px-4 py-2 text-center text-[11px] leading-snug font-semibold whitespace-pre-line text-slate-100 drop-shadow">
                      {preset.sample}
                    </span>
                  )}
                </NineSliceBox>
              )}
              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                {preset.label} · {preset.w}×{preset.h}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
