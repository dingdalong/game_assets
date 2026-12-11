import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  Code2,
  Download,
  FileImage,
  Film,
  FolderSync,
  Loader2,
  Lock,
  Palette,
  SlidersHorizontal,
} from 'lucide-react'
import {
  DEFAULT_HD_STYLE_CAPABILITIES,
  DEFAULT_PIXEL_STYLE_CAPABILITIES,
  DIRECTION_LABELS_ZH,
  DIRECTIONS_8,
  OUTPUT_RENDER_LABELS_ZH,
  VERTICAL_ALIGN_LABELS_ZH,
  type ActionType,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type MotionClipMeta,
  type PixelProcessConfig,
  type SpriteSize,
  type StyleCapabilities,
  type SyncExportConfig,
  type SyncExportPreset,
  type SyncExportResult,
  type VerticalAlignMode,
} from '@shared/types'
import { composeSpriteSheet, type PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from '@/lib/pixelEngine'
import {
  buildAtlasJson,
  buildGodot4SpriteFramesTres,
  encodeAnimatedGifBlob,
  exportFullAssetBundleZip,
  pixelBufferToPngBlob,
  slugifyName,
  triggerDownloadBlob,
  type ExportActionPayload,
} from '@/lib/exporters'

type InspectorTab = 'export' | 'pixel'

interface StudioInspectorPanelProps {
  characterName: string
  bible: CharacterBible | null
  activeAction: ActionType
  activeMotionMeta: MotionClipMeta | null
  isActiveLooping: boolean
  extraExportActions: ExportActionPayload[]
  onResolveExtraExportActions?: () => Promise<ExportActionPayload[]>
  framesByDir: Record<Direction8, PixelBuffer[]>
  masterSheet: PixelBuffer
  palette: string[]
  frameCount: number
  frameSize: number
  fps: number
  processConfig: PixelProcessConfig
  onProcessConfigChange: (next: PixelProcessConfig) => void
  capabilities?: StyleCapabilities
  onOpenStyleLab?: () => void
  syncExportConfig: SyncExportConfig
  onSaveSyncExportConfig: (next: SyncExportConfig) => Promise<void>
  onSyncExportToDisk: (override?: SyncExportConfig) => Promise<SyncExportResult | null>
  lastSyncResult?: SyncExportResult | null
}

export function StudioInspectorPanel({
  characterName,
  bible,
  activeAction,
  activeMotionMeta,
  isActiveLooping,
  extraExportActions,
  onResolveExtraExportActions,
  framesByDir,
  masterSheet,
  palette,
  frameCount,
  frameSize,
  fps,
  processConfig,
  onProcessConfigChange,
  capabilities,
  onOpenStyleLab,
  syncExportConfig,
  onSaveSyncExportConfig,
  onSyncExportToDisk,
  lastSyncResult,
}: StudioInspectorPanelProps) {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('export')
  const [gifDir, setGifDir] = useState<Direction8>('S')
  const [exporting, setExporting] = useState<string | null>(null)
  const [editingSyncDir, setEditingSyncDir] = useState(false)
  const [syncDirInput, setSyncDirInput] = useState(syncExportConfig.targetDir)
  const [syncError, setSyncError] = useState<string | null>(null)
  const sheetPreviewRef = useRef<HTMLCanvasElement>(null)

  const slug = slugifyName(characterName)

  useEffect(() => {
    setSyncDirInput(syncExportConfig.targetDir)
  }, [syncExportConfig.targetDir])

  const effectiveCapabilities =
    capabilities ??
    (processConfig.outputMode === 'hd_smooth'
      ? DEFAULT_HD_STYLE_CAPABILITIES
      : DEFAULT_PIXEL_STYLE_CAPABILITIES)
  const isHdSmooth = effectiveCapabilities.outputMode === 'hd_smooth'
  const sizeOptions: SpriteSize[] = effectiveCapabilities.allowedSpriteSizes
  const sheetWidth = frameSize * frameCount
  const sheetHeight = frameSize * DIRECTIONS_8.length

  // L-005 & L-013: Always compute both width and height from one unified scale factor,
  // and never upscale HD 2D sprite sheets past 1:1 physical device pixels on Retina displays.
  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const previewScale = Math.min(
    240 / Math.max(1, sheetHeight),
    360 / Math.max(1, sheetWidth),
    isHdSmooth ? 1 / deviceDpr : 2
  )
  const previewCssW = Math.max(1, Math.round(sheetWidth * previewScale))
  const previewCssH = Math.max(1, Math.round(sheetHeight * previewScale))

  const resolveMasterSheet = (): PixelBuffer =>
    masterSheet && masterSheet.width > 0 && masterSheet.height > 0
      ? masterSheet
      : composeSpriteSheet(DIRECTIONS_8.map((d) => framesByDir[d] || []))

  // Render Master Sheet thumbnail directly from WeakMap-cached per-frame canvases at exact
  // physical thumbnail size (~480x480px) instead of allocating & uploading a 2048x2048 (16MB) sheet!
  useEffect(() => {
    if (inspectorTab !== 'export') return
    const c = sheetPreviewRef.current
    if (!c) return
    const backingW = Math.max(1, Math.round(previewCssW * deviceDpr))
    const backingH = Math.max(1, Math.round(previewCssH * deviceDpr))
    if (c.width !== backingW) c.width = backingW
    if (c.height !== backingH) c.height = backingH
    const ctx = c.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, backingW, backingH)
    ctx.imageSmoothingEnabled = isHdSmooth
    if (isHdSmooth) ctx.imageSmoothingQuality = 'medium'

    const cellW = backingW / Math.max(1, frameCount)
    const cellH = backingH / DIRECTIONS_8.length
    for (let r = 0; r < DIRECTIONS_8.length; r++) {
      const row = framesByDir[DIRECTIONS_8[r]] || []
      const dy = Math.round(r * cellH)
      const dh = Math.max(1, Math.round((r + 1) * cellH) - dy)
      for (let col = 0; col < frameCount; col++) {
        const buf = row[col]
        if (!buf || buf.width <= 0 || buf.height <= 0) continue
        const dx = Math.round(col * cellW)
        const dw = Math.max(1, Math.round((col + 1) * cellW) - dx)
        ctx.drawImage(pixelBufferToCanvas(buf), dx, dy, dw, dh)
      }
    }
  }, [framesByDir, frameCount, inspectorTab, previewCssW, previewCssH, deviceDpr, isHdSmooth])

  const handleExportPng = async () => {
    setExporting('png')
    try {
      const blob = await pixelBufferToPngBlob(resolveMasterSheet())
      triggerDownloadBlob(blob, `${slug}_${activeAction}_8dir_${frameSize}px.png`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportJson = () => {
    const atlas = buildAtlasJson({
      characterName,
      sheetFilename: `${slug}_${activeAction}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
      actionType: activeAction,
    })
    triggerDownloadBlob(
      new Blob([JSON.stringify(atlas, null, 2)], { type: 'application/json' }),
      `${slug}_${activeAction}_atlas.json`
    )
  }

  const handleExportGodot = () => {
    const tres = buildGodot4SpriteFramesTres({
      sheetFilename: `${slug}_${activeAction}_8dir_${frameSize}px.png`,
      frameSize,
      frameCount,
      fps,
      actionType: activeAction,
      loop: isActiveLooping,
      extraActions: extraExportActions.map((a) => {
        const actSize = a.frameSize ?? a.framesByDir.S?.[0]?.width ?? frameSize
        return {
          actionType: a.actionType,
          sheetFilename: `${slug}_${a.actionType}_8dir_${actSize}px.png`,
          frameSize: actSize,
          frameCount: a.frameCount,
          fps: a.fps,
          loop: a.loop,
        }
      }),
    })
    triggerDownloadBlob(
      new Blob([tres], { type: 'text/plain;charset=utf-8' }),
      `${slug}_godot4.tres`
    )
  }

  const handleExportGif = () => {
    setExporting('gif')
    try {
      const gifScale = frameSize >= 256 ? 1 : frameSize >= 128 ? 2 : 4
      const blob = encodeAnimatedGifBlob(framesByDir[gifDir] || [], fps, gifScale)
      triggerDownloadBlob(blob, `${slug}_${activeAction}_${gifDir.toLowerCase()}.gif`)
    } finally {
      setExporting(null)
    }
  }

  const handleExportZip = async () => {
    setExporting('zip')
    try {
      const resolvedExtras = onResolveExtraExportActions
        ? await onResolveExtraExportActions()
        : extraExportActions
      const blob = await exportFullAssetBundleZip({
        characterName,
        bible,
        masterSheet: resolveMasterSheet(),
        framesByDir,
        frameSize,
        frameCount,
        fps,
        actionType: activeAction,
        loop: isActiveLooping,
        extraActions: resolvedExtras,
      })
      triggerDownloadBlob(blob, `${slug}_8dir_bundle.zip`)
    } finally {
      setExporting(null)
    }
  }

  const handleSyncExport = async () => {
    setSyncError(null)
    const dir = (editingSyncDir ? syncDirInput : syncExportConfig.targetDir).trim()
    if (!dir) {
      setEditingSyncDir(true)
      setSyncDirInput(syncExportConfig.targetDir)
      return
    }
    setExporting('sync')
    try {
      const nextCfg: SyncExportConfig = { ...syncExportConfig, targetDir: dir }
      if (dir !== syncExportConfig.targetDir) {
        await onSaveSyncExportConfig(nextCfg)
      }
      setEditingSyncDir(false)
      await onSyncExportToDisk(nextCfg)
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err))
    } finally {
      setExporting(null)
    }
  }

  return (
    <aside className="xl:col-span-5" aria-label="导出与像素精修面板">
      <div className="sticky top-18 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:p-5">
        {/* Inspector Tab Bar */}
        <div
          role="tablist"
          aria-label="工作台右侧面板切换"
          className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-[#0D111A] p-1"
        >
          <button
            type="button"
            role="tab"
            id="inspector-tab-export"
            aria-selected={inspectorTab === 'export'}
            onClick={() => setInspectorTab('export')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold transition-colors duration-150 ${
              inspectorTab === 'export'
                ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出资产</span>
          </button>
          <button
            type="button"
            role="tab"
            id="inspector-tab-pixel"
            aria-selected={inspectorTab === 'pixel'}
            onClick={() => setInspectorTab('pixel')}
            className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold transition-colors duration-150 ${
              inspectorTab === 'pixel'
                ? 'bg-cyan-500/18 text-cyan-200 ring-1 ring-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>后期精修</span>
            <span className="rounded bg-emerald-500/15 px-1 py-0.5 font-mono text-[10px] leading-none text-emerald-300">
              $0
            </span>
          </button>
        </div>

        {inspectorTab === 'export' ? (
          <div
            role="tabpanel"
            aria-labelledby="inspector-tab-export"
            className="space-y-4"
          >
            {/* 1. Master Sprite Sheet Preview */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xs font-semibold text-white">
                  8×{frameCount} 透明精灵总表
                </h2>
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {sheetWidth}×{sheetHeight}px ·{' '}
                  {isHdSmooth ? '高清柔边真彩' : `${palette.length} 色`}
                </span>
              </div>

              <div className="studio-scroll flex max-h-[272px] items-center justify-center overflow-auto rounded-lg border border-slate-800 pixel-checker p-3">
                <canvas
                  ref={sheetPreviewRef}
                  className={`${isHdSmooth ? '' : 'pixel-crisp '}block rounded border border-white/10`}
                  style={{
                    width: previewCssW,
                    height: previewCssH,
                  }}
                />
              </div>
            </div>

            {/* 2. Primary ZIP Bundle Export */}
            <button
              type="button"
              disabled={Boolean(exporting)}
              onClick={() => void handleExportZip()}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-cyan-400 px-4 py-3 text-left text-slate-950 transition-colors duration-150 hover:bg-cyan-300 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3">
                {exporting === 'zip' ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Archive className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-bold">
                    {exporting === 'zip' ? '正在打包资源…' : '下载完整资源包 (.ZIP)'}
                  </div>
                  <div className="truncate text-[11px] font-medium text-slate-900/80">
                    {extraExportActions.length > 0
                      ? `合并全部 ${extraExportActions.length + 1} 套动作（PNG / GIF / Godot / Unity）`
                      : `含 8×${frameCount} 总表、单帧、8 向 GIF、Godot 与 Unity 配置`}
                  </div>
                </div>
              </div>
              <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
            </button>

            {/* 3. Local Game Engine Folder Sync (flattened section, no nested card clutter) */}
            <div className="space-y-2.5 border-t border-slate-800/80 pt-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-200">
                  <FolderSync className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  <span>同步到本机游戏工程目录</span>
                </span>
                <div
                  role="group"
                  aria-label="同步导出格式"
                  className="inline-flex items-center rounded-md border border-slate-800 bg-[#0D111A] p-0.5 text-[11px]"
                >
                  {(
                    [
                      { id: 'godot4', label: 'Godot' },
                      { id: 'unity_phaser', label: 'Unity' },
                      { id: 'all', label: '全格式' },
                    ] as { id: SyncExportPreset; label: string }[]
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={syncExportConfig.preset === p.id}
                      onClick={() =>
                        void onSaveSyncExportConfig({ ...syncExportConfig, preset: p.id })
                      }
                      className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors duration-150 ${
                        syncExportConfig.preset === p.id
                          ? 'bg-emerald-500/20 text-emerald-200'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {editingSyncDir || !syncExportConfig.targetDir ? (
                <div className="flex gap-2">
                  <input
                    type="text"
                    name="syncTargetDir"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="本机游戏工程导出目录路径"
                    value={syncDirInput}
                    onChange={(e) => setSyncDirInput(e.target.value)}
                    placeholder="/Users/用户名/my_game/assets/sprites…"
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-[#0D111A] px-2.5 py-1.5 font-mono text-[11px] text-slate-100 placeholder-slate-500 transition-colors duration-150 focus:border-emerald-400"
                  />
                  <button
                    type="button"
                    disabled={Boolean(exporting) || !syncDirInput.trim()}
                    onClick={() => void handleSyncExport()}
                    className="shrink-0 cursor-pointer rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {exporting === 'sync' ? '同步中…' : '保存并同步'}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSyncDirInput(syncExportConfig.targetDir)
                      setEditingSyncDir(true)
                    }}
                    title={`点击修改同步目录：${syncExportConfig.targetDir}${syncExportConfig.createSubfolder ? `/${slug}` : ''}`}
                    className="min-w-0 flex-1 cursor-pointer truncate rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-left font-mono text-[11px] text-slate-300 transition-colors duration-150 hover:border-slate-700 hover:text-white"
                  >
                    {syncExportConfig.targetDir}
                    {syncExportConfig.createSubfolder ? `/${slug}` : ''}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(exporting)}
                    onClick={() => void handleSyncExport()}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors duration-150 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {exporting === 'sync' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <FolderSync className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>立即同步</span>
                  </button>
                </div>
              )}

              <div aria-live="polite" className="min-h-0">
                {syncError && (
                  <p className="text-[11px] text-rose-300 [overflow-wrap:anywhere]">{syncError}</p>
                )}
                {lastSyncResult && !syncError && (
                  <p
                    className="truncate text-[11px] text-emerald-300"
                    title={`已写入 ${lastSyncResult.writtenFiles.length} 个文件至 ${lastSyncResult.outputDir}`}
                  >
                    已写入 {lastSyncResult.writtenFiles.length} 个文件至 {lastSyncResult.outputDir}
                  </p>
                )}
              </div>
            </div>

            {/* 4. Individual Format Downloads */}
            <div className="space-y-2 border-t border-slate-800/80 pt-3.5">
              <span className="text-xs font-medium text-slate-300">单项格式下载</span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={Boolean(exporting)}
                  onClick={() => void handleExportPng()}
                  className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-left text-xs text-slate-200 transition-colors duration-150 hover:border-slate-700 hover:bg-slate-900 disabled:opacity-50"
                >
                  <FileImage className="h-4 w-4 shrink-0 text-cyan-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate font-medium">Sprite Sheet PNG</div>
                    <div className="truncate text-[11px] text-slate-400">透明通道精灵总表</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleExportGodot}
                  className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-left text-xs text-slate-200 transition-colors duration-150 hover:border-slate-700 hover:bg-slate-900"
                >
                  <Code2 className="h-4 w-4 shrink-0 text-cyan-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate font-medium">Godot 4 (.tres)</div>
                    <div className="truncate text-[11px] text-slate-400">
                      {extraExportActions.length > 0
                        ? `含全部 ${extraExportActions.length + 1} 套动作`
                        : `${activeAction}_* / idle_* 动画`}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleExportJson}
                  className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 text-left text-xs text-slate-200 transition-colors duration-150 hover:border-slate-700 hover:bg-slate-900"
                >
                  <Code2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate font-medium">Unity / Phaser JSON</div>
                    <div className="truncate text-[11px] text-slate-400">TexturePacker 帧索引</div>
                  </div>
                </button>

                <div className="flex min-w-0 items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-2">
                  <Film className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                  <select
                    value={gifDir}
                    onChange={(e) => setGifDir(e.target.value as Direction8)}
                    aria-label="选择导出 GIF 的方向"
                    className="min-w-0 flex-1 bg-[#0D111A] font-mono text-xs text-slate-200"
                  >
                    {DIRECTIONS_8.map((d) => (
                      <option key={d} value={d}>
                        {d} · {DIRECTION_LABELS_ZH[d].split(' ')[0]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={Boolean(exporting)}
                    onClick={handleExportGif}
                    className="shrink-0 cursor-pointer rounded-md bg-slate-800 px-2 py-1 text-[11px] font-semibold text-amber-300 transition-colors duration-150 hover:bg-slate-700 disabled:opacity-50"
                  >
                    GIF
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          /* Tab 2: Real-Time Local Post-Processing Engine ($0, never modifies AI raw assets) */
          <div
            role="tabpanel"
            aria-labelledby="inspector-tab-pixel"
            className="space-y-4"
          >
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 text-xs">
              <div className="font-semibold text-emerald-200">
                本地后期处理（$0 · 实时重算）
              </div>
              <p className="mt-0.5 leading-relaxed text-slate-300">
                仅对已生成的 AI 原图 / 原视频做缩放、抠图、锁色与对齐，绝不会重新调用 AI 或修改原始底片，左侧预览与导出同步生效。
              </p>
            </div>

            {/* Section 0: Locked Output Pipeline Badge (Strictly controlled by Style Lab) */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3.5 text-xs">
              <div className="inline-flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
                <span className="font-semibold text-slate-100">
                  {OUTPUT_RENDER_LABELS_ZH[effectiveCapabilities.outputMode]}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                  风格包已锁定
                </span>
              </div>
              {onOpenStyleLab && (
                <button
                  type="button"
                  onClick={onOpenStyleLab}
                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-amber-300 hover:text-amber-200"
                >
                  <Palette className="h-3 w-3" aria-hidden="true" />
                  <span>调整开放能力 →</span>
                </button>
              )}
            </div>

            {/* Section 1: Chroma Key & Per-Dir Anchor Luminance Calibration (Capability-Gated) */}
            {(effectiveCapabilities.allowChromaKey ||
              effectiveCapabilities.allowAnchorLuminanceMatch) && (
              <div className="space-y-3 border-t border-slate-800/80 pt-3.5">
                {effectiveCapabilities.allowChromaKey && (
                  <>
                    <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-100">
                      <span>智能抠图去背</span>
                      <input
                        type="checkbox"
                        checked={processConfig.removeBackground}
                        onChange={(e) =>
                          onProcessConfigChange({
                            ...processConfig,
                            removeBackground: e.target.checked,
                          })
                        }
                        className="h-4 w-4 cursor-pointer accent-cyan-400"
                      />
                    </label>

                    {processConfig.removeBackground && (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs text-slate-400">背景色键</span>
                          <div className="flex flex-wrap gap-1">
                            {(
                              ['auto', '#FF00FF', '#00FF00', '#00FFFF'] as (ChromaKeyColor | 'auto')[]
                            ).map((hex) => (
                              <button
                                key={hex}
                                type="button"
                                aria-pressed={processConfig.chromaHex === hex}
                                onClick={() =>
                                  onProcessConfigChange({ ...processConfig, chromaHex: hex })
                                }
                                className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors duration-150 ${
                                  processConfig.chromaHex === hex
                                    ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {hex === 'auto' ? '自动' : hex}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <label htmlFor="pixel-chroma-tol" className="text-slate-400">
                              抠图容差
                            </label>
                            <span className="font-mono text-cyan-300 tabular-nums">
                              {processConfig.chromaTolerance}
                            </span>
                          </div>
                          <input
                            id="pixel-chroma-tol"
                            type="range"
                            min={15}
                            max={150}
                            value={processConfig.chromaTolerance}
                            aria-valuetext={`${processConfig.chromaTolerance}`}
                            onChange={(e) =>
                              onProcessConfigChange({
                                ...processConfig,
                                chromaTolerance: Number(e.target.value),
                              })
                            }
                          />
                        </div>

                        <div className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <label htmlFor="pixel-despill" className="text-slate-400">
                              边缘去溢色
                            </label>
                            <span className="font-mono text-cyan-300 tabular-nums">
                              {processConfig.despillStrength}%
                            </span>
                          </div>
                          <input
                            id="pixel-despill"
                            type="range"
                            min={0}
                            max={100}
                            value={processConfig.despillStrength}
                            aria-valuetext={`${processConfig.despillStrength}%`}
                            onChange={(e) =>
                              onProcessConfigChange({
                                ...processConfig,
                                despillStrength: Number(e.target.value),
                              })
                            }
                          />
                        </div>
                      </div>
                    )}
                  </>
                )}

                {effectiveCapabilities.allowAnchorLuminanceMatch && (
                  <div
                    className={`space-y-2 ${
                      effectiveCapabilities.allowChromaKey ? 'border-t border-slate-800/60 pt-2.5' : ''
                    }`}
                  >
                    {(() => {
                      const dirMap = processConfig.matchAnchorColorDirs || {}
                      const enabledCount = DIRECTIONS_8.filter((d) => Boolean(dirMap[d])).length
                      return (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-slate-200">
                              锚点亮度微调
                              <span className="ml-1 font-mono text-[10px] text-slate-400 tabular-nums">
                                ({enabledCount}/8 · $0)
                              </span>
                            </span>
                            <div className="flex items-center gap-1.5 text-[11px]">
                              <button
                                type="button"
                                onClick={() => {
                                  const allOn: Partial<Record<Direction8, boolean>> = {}
                                  for (const d of DIRECTIONS_8) allOn[d] = true
                                  onProcessConfigChange({
                                    ...processConfig,
                                    matchAnchorColor: false,
                                    matchAnchorColorDirs: allOn,
                                  })
                                }}
                                className="cursor-pointer rounded px-1.5 py-0.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-cyan-200"
                              >
                                全选
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onProcessConfigChange({
                                    ...processConfig,
                                    matchAnchorColor: false,
                                    matchAnchorColorDirs: {},
                                  })
                                }
                                className="cursor-pointer rounded px-1.5 py-0.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
                              >
                                清空
                              </button>
                            </div>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5">
                            {DIRECTIONS_8.map((dir) => {
                              const active = Boolean(dirMap[dir])
                              return (
                                <button
                                  key={dir}
                                  type="button"
                                  aria-pressed={active}
                                  title={`${DIRECTION_LABELS_ZH[dir]}：${active ? '已开启等比明暗校准' : '已关闭（保持原画色彩）'}`}
                                  onClick={() =>
                                    onProcessConfigChange({
                                      ...processConfig,
                                      matchAnchorColor: false,
                                      matchAnchorColorDirs: {
                                        ...dirMap,
                                        [dir]: !active,
                                      },
                                    })
                                  }
                                  className={`cursor-pointer rounded-md border py-1 font-mono text-[11px] font-medium transition-colors duration-150 ${
                                    active
                                      ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                                      : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                                  }`}
                                >
                                  {dir}
                                </button>
                              )
                            })}
                          </div>
                          <p className="text-[11px] leading-relaxed text-slate-500">
                            默认全关；按方向单独勾选。仅做等比明暗校准（锁死 RGB 比例不改色相，绝不把银甲染偏），适合个别发灰方向按需开启。
                          </p>
                        </>
                      )
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* Section 2: Logical Grid Size & Foot Alignment (Capability-Gated) */}
            <div className="space-y-3 border-t border-slate-800/80 pt-3.5">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100">
                    {isHdSmooth ? '输出高清尺寸' : '输出像素分辨率'}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {isHdSmooth ? '预乘 Alpha 平滑缩放' : '本地实时重采样'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {sizeOptions.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      aria-pressed={processConfig.targetSize === sz}
                      onClick={() =>
                        onProcessConfigChange({ ...processConfig, targetSize: sz })
                      }
                      className={`min-w-[64px] flex-1 cursor-pointer rounded-md border py-1.5 font-mono text-xs tabular-nums transition-colors duration-150 ${
                        processConfig.targetSize === sz
                          ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                          : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sz}px
                    </button>
                  ))}
                </div>
              </div>

              {!isHdSmooth && effectiveCapabilities.allowPixelSampleMethod && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400">缩放采样方式</span>
                  <div className="flex gap-1">
                    {(
                      [
                        { id: 'majority', label: '多数投票' },
                        { id: 'median', label: '中值' },
                        { id: 'center', label: '中心' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={processConfig.sampleMethod === m.id}
                        onClick={() =>
                          onProcessConfigChange({ ...processConfig, sampleMethod: m.id })
                        }
                        className={`cursor-pointer rounded-md border px-2.5 py-1 text-[11px] transition-colors duration-150 ${
                          processConfig.sampleMethod === m.id
                            ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                            : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {effectiveCapabilities.allowFeetAlign && (
                <>
                  <label className="flex cursor-pointer items-center justify-between pt-1 text-xs font-medium text-slate-200">
                    <span>统一核心身高与脚底对齐</span>
                    <input
                      type="checkbox"
                      checked={processConfig.alignFeetBaseline}
                      onChange={(e) =>
                        onProcessConfigChange({
                          ...processConfig,
                          alignFeetBaseline: e.target.checked,
                        })
                      }
                      className="h-4 w-4 cursor-pointer accent-cyan-400"
                    />
                  </label>

                  {processConfig.alignFeetBaseline && (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                          <span className="text-slate-400">垂直高度模式</span>
                          <span className="text-[11px] text-cyan-300">
                            {(processConfig.verticalAlignMode ?? 'auto') === 'auto'
                              ? activeMotionMeta?.preserveVerticalArc
                                ? '自动：保留离地高度'
                                : '自动：每帧锁脚底'
                              : VERTICAL_ALIGN_LABELS_ZH[processConfig.verticalAlignMode!]}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(['auto', 'preserve_arc', 'lock_feet'] as VerticalAlignMode[]).map(
                            (mode) => (
                              <button
                                key={mode}
                                type="button"
                                aria-pressed={(processConfig.verticalAlignMode ?? 'auto') === mode}
                                onClick={() =>
                                  onProcessConfigChange({
                                    ...processConfig,
                                    verticalAlignMode: mode,
                                  })
                                }
                                className={`cursor-pointer rounded-md border py-1 text-[11px] font-medium transition-colors duration-150 ${
                                  (processConfig.verticalAlignMode ?? 'auto') === mode
                                    ? 'border-cyan-400/70 bg-cyan-500/18 text-cyan-200'
                                    : 'border-slate-800 bg-[#0D111A] text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {VERTICAL_ALIGN_LABELS_ZH[mode]}
                              </button>
                            )
                          )}
                        </div>
                        <p className="text-[11px] leading-relaxed text-slate-500">
                          跳跃类动作可保留离地弧线；若由引擎物理控制跳跃高度，选「每帧锁脚底」。
                        </p>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <label htmlFor="pixel-foot-margin" className="text-slate-400">
                            脚底留边
                          </label>
                          <span className="font-mono text-cyan-300 tabular-nums">
                            {processConfig.footMarginPx}px
                          </span>
                        </div>
                        <input
                          id="pixel-foot-margin"
                          type="range"
                          min={0}
                          max={8}
                          value={processConfig.footMarginPx}
                          aria-valuetext={`${processConfig.footMarginPx} 像素`}
                          onChange={(e) =>
                            onProcessConfigChange({
                              ...processConfig,
                              footMarginPx: Number(e.target.value),
                            })
                          }
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Section 3: Global Palette Lock + 1px Auto Outline (Pixel mode & Capability-Gated) */}
            {isHdSmooth ? (
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/8 px-3 py-2.5 text-[11px] leading-relaxed text-emerald-200/90">
                当前风格锁定「高清柔边 2D」管线：保留完整 24-bit 真彩与连续透明通道，已隐藏像素锁色与 1px 硬描边等像素专属能力。
              </div>
            ) : (
              (effectiveCapabilities.allowGlobalPaletteLock ||
                effectiveCapabilities.allowAutoOutline) && (
                <div className="space-y-3 border-t border-slate-800/80 pt-3.5">
                  {effectiveCapabilities.allowGlobalPaletteLock && (
                    <>
                      <label className="flex cursor-pointer items-center justify-between text-xs font-semibold text-slate-100">
                        <span>全 8 方向统一锁色</span>
                        <input
                          type="checkbox"
                          checked={processConfig.lockGlobalPalette}
                          onChange={(e) =>
                            onProcessConfigChange({
                              ...processConfig,
                              lockGlobalPalette: e.target.checked,
                            })
                          }
                          className="h-4 w-4 cursor-pointer accent-cyan-400"
                        />
                      </label>

                      {processConfig.lockGlobalPalette && (
                        <div className="space-y-1">
                          <div className="flex justify-between text-xs">
                            <label htmlFor="pixel-max-colors" className="text-slate-400">
                              最大颜色数（风格上限 {effectiveCapabilities.maxPaletteColorsCap} 色）
                            </label>
                            <span className="font-mono text-cyan-300 tabular-nums">
                              {Math.min(
                                processConfig.maxColors,
                                effectiveCapabilities.maxPaletteColorsCap
                              )}{' '}
                              色
                            </span>
                          </div>
                          <input
                            id="pixel-max-colors"
                            type="range"
                            min={8}
                            max={effectiveCapabilities.maxPaletteColorsCap}
                            step={2}
                            value={Math.min(
                              processConfig.maxColors,
                              effectiveCapabilities.maxPaletteColorsCap
                            )}
                            aria-valuetext={`${Math.min(
                              processConfig.maxColors,
                              effectiveCapabilities.maxPaletteColorsCap
                            )} 色`}
                            onChange={(e) =>
                              onProcessConfigChange({
                                ...processConfig,
                                maxColors: Number(e.target.value),
                              })
                            }
                          />
                        </div>
                      )}
                    </>
                  )}

                  {effectiveCapabilities.allowAutoOutline && (
                    <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-slate-200">
                      <span>自动补齐 1px 硬轮廓描边</span>
                      <input
                        type="checkbox"
                        checked={processConfig.addOutline}
                        onChange={(e) =>
                          onProcessConfigChange({
                            ...processConfig,
                            addOutline: e.target.checked,
                          })
                        }
                        className="h-4 w-4 cursor-pointer accent-cyan-400"
                      />
                    </label>
                  )}

                  {palette.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex justify-between text-[11px] text-slate-400">
                        <span>当前生效调色板</span>
                        <span className="font-mono tabular-nums">{palette.length} 色</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {palette.slice(0, 48).map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            className="h-3.5 w-3.5 rounded-xs border border-white/15"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
