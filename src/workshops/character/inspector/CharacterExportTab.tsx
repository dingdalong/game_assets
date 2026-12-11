import { useEffect, useRef, useState } from 'react'
import {
  DIRECTION_LABELS_ZH,
  DIRECTIONS_8,
  type ActionType,
  type CharacterBible,
  type Direction8,
  type SyncExportConfig,
  type SyncExportResult,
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
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'

export interface CharacterExportTabProps {
  characterName: string
  bible: CharacterBible | null
  activeAction: ActionType
  isActiveLooping: boolean
  framesByDir: Record<Direction8, PixelBuffer[]>
  palette: string[]
  frameCount: number
  frameSize: number
  fps: number
  isHdSmooth: boolean
  demoMode: boolean
  /** Lazy on-click resolver that hydrates any remaining actions ONLY when user clicks export (L-027) */
  onResolveExtraExportActions: () => Promise<ExportActionPayload[]>
  /** Single-path local disk sync backed by `character.syncExport` */
  onSyncExportToDisk: (cfg: SyncExportConfig) => Promise<SyncExportResult | null | void>
  lastSyncResult?: SyncExportResult | null
}

/**
 * Right Inspector 「导出」 tab powered by shared `ExportPanel`.
 * - L-005 & L-013: Computes 8×N preview canvas width & height from ONE unified scale factor and DPR backing.
 * - L-027: Never composes giant 67MB master sheets on mount; composes lazily ONLY on export click.
 */
export function CharacterExportTab({
  characterName,
  bible,
  activeAction,
  isActiveLooping,
  framesByDir,
  palette,
  frameCount,
  frameSize,
  fps,
  isHdSmooth,
  demoMode,
  onResolveExtraExportActions,
  onSyncExportToDisk,
  lastSyncResult = null,
}: CharacterExportTabProps) {
  const [gifDir, setGifDir] = useState<Direction8>('S')
  const sheetPreviewRef = useRef<HTMLCanvasElement>(null)

  const slug = slugifyName(characterName || 'character')
  const sheetWidth = Math.max(1, frameSize * Math.max(1, frameCount))
  const sheetHeight = Math.max(1, frameSize * DIRECTIONS_8.length)

  // L-005 & L-013: Unified aspect-preserving scale factor + HiDPI physical backing pixels
  const deviceDpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(3, window.devicePixelRatio || 1)) : 1
  const previewScale = Math.min(
    220 / sheetHeight,
    300 / sheetWidth,
    isHdSmooth ? 1 / deviceDpr : 2
  )
  const previewCssW = Math.max(1, Math.round(sheetWidth * previewScale))
  const previewCssH = Math.max(1, Math.round(sheetHeight * previewScale))

  // Render preview directly from WeakMap-cached per-frame canvases (0 full-sheet allocation!)
  useEffect(() => {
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
  }, [framesByDir, frameCount, previewCssW, previewCssH, deviceDpr, isHdSmooth])

  const composeCurrentMasterSheet = () =>
    composeSpriteSheet(DIRECTIONS_8.map((d) => framesByDir[d] || []))

  const primaryAction: ExportActionItem = {
    id: 'zip',
    label: '下载完整资源包 (.ZIP)',
    description: '含 8×N 总表、单帧、8 向 GIF、Godot .tres 与 Unity Atlas JSON',
    icon: 'zip',
    onExport: async () => {
      const extras = await onResolveExtraExportActions()
      const blob = await exportFullAssetBundleZip({
        characterName: characterName || 'character',
        bible,
        masterSheet: composeCurrentMasterSheet(),
        framesByDir,
        frameSize,
        frameCount,
        fps,
        actionType: activeAction,
        loop: isActiveLooping,
        extraActions: extras,
      })
      triggerDownloadBlob(blob, `${slug}_8dir_bundle.zip`)
    },
  }

  const actions: ExportActionItem[] = [
    {
      id: 'png',
      label: 'Sprite Sheet PNG',
      description: `${sheetWidth}×${sheetHeight}px 透明总表`,
      icon: 'png',
      onExport: async () => {
        const blob = await pixelBufferToPngBlob(composeCurrentMasterSheet())
        triggerDownloadBlob(blob, `${slug}_${activeAction}_8dir_${frameSize}px.png`)
      },
    },
    {
      id: 'godot',
      label: 'Godot 4 (.tres)',
      description: 'SpriteFrames 8 向动画资源',
      icon: 'godot',
      onExport: async () => {
        const extras = await onResolveExtraExportActions()
        const tres = buildGodot4SpriteFramesTres({
          sheetFilename: `${slug}_${activeAction}_8dir_${frameSize}px.png`,
          frameSize,
          frameCount,
          fps,
          actionType: activeAction,
          loop: isActiveLooping,
          extraActions: extras.map((a) => {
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
      },
    },
    {
      id: 'atlas',
      label: 'Unity / Phaser JSON',
      description: 'TexturePacker 帧坐标索引',
      icon: 'json',
      onExport: () => {
        const atlas = buildAtlasJson({
          characterName: characterName || 'character',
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
      },
    },
    {
      id: 'gif',
      label: `透明 GIF (${gifDir})`,
      description: `${DIRECTION_LABELS_ZH[gifDir].split(' ')[0]} · ${fps} FPS`,
      icon: 'gif',
      onExport: () => {
        const gifScale = frameSize >= 256 ? 1 : frameSize >= 128 ? 2 : 4
        const blob = encodeAnimatedGifBlob(framesByDir[gifDir] || [], fps, gifScale)
        triggerDownloadBlob(blob, `${slug}_${activeAction}_${gifDir.toLowerCase()}.gif`)
      },
    },
  ]

  const previewSlot = (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold text-white">8×{frameCount} 透明精灵总表</span>
        <span className="font-mono text-[10px] text-slate-400 tabular-nums">
          {sheetWidth}×{sheetHeight}px · {isHdSmooth ? '高清真彩' : `${palette.length} 色`}
        </span>
      </div>
      <div className="studio-scroll flex max-h-[244px] items-center justify-center overflow-auto rounded-lg border border-slate-800 pixel-checker p-2.5">
        <canvas
          ref={sheetPreviewRef}
          className={`${isHdSmooth ? '' : 'pixel-crisp '}block rounded border border-white/10`}
          style={{ width: previewCssW, height: previewCssH }}
        />
      </div>
    </div>
  )

  const extraControls = (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#0D111A] px-2.5 py-1.5 text-xs">
      <label htmlFor="export-gif-dir" className="text-[11px] text-slate-400">
        GIF 导出朝向
      </label>
      <select
        id="export-gif-dir"
        value={gifDir}
        onChange={(e) => setGifDir(e.target.value as Direction8)}
        className="rounded border border-slate-700 bg-[#111622] px-2 py-0.5 font-mono text-[11px] text-slate-200"
      >
        {DIRECTIONS_8.map((d) => (
          <option key={d} value={d}>
            {d} · {DIRECTION_LABELS_ZH[d].split(' ')[0]}
          </option>
        ))}
      </select>
    </div>
  )

  return (
    <ExportPanel
      previewSlot={previewSlot}
      primaryAction={primaryAction}
      actions={actions}
      extraControls={extraControls}
      subfolderSlug={slug}
      onSyncToDisk={onSyncExportToDisk}
      lastSyncResult={lastSyncResult}
      syncDisabled={demoMode}
      syncDisabledReason={demoMode ? '演示模式不支持直接写盘，请使用上方 ZIP 或单项下载' : undefined}
    />
  )
}
