import { useMemo } from 'react'
import { Archive, Layers, Loader2, Ruler } from 'lucide-react'
import {
  computeCanonicalBodyPx,
  resolveWorldMetrics,
  type ColorGradeConfig,
  type StylePack,
  type SyncExportConfig,
  type SyncExportResult,
} from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import type { FullGameBundleSelection } from '@/lib/bundleExport'
import {
  buildColorGradeCubeLutText,
  buildGodot4ColorGradeShader,
  buildUnityUrpGradingJson,
} from '@/lib/colorGrading'

export interface BundleExportCounts {
  characters: number
  modularBodies: number
  modularParts: number
  modularComposites: number
  scenes: number
  activeSceneName: string | null
  activeSceneLayerCount: number
  props: number
  uiAssets: number
}

export interface ExportStepProps {
  activeStylePack: StylePack | null
  effectiveColorGrade: ColorGradeConfig
  selection: FullGameBundleSelection
  onSelectionChange: (next: FullGameBundleSelection) => void
  counts: BundleExportCounts
  exportProgress: string
  exportBusy: boolean
  demoMode: boolean
  onDownloadZip: () => Promise<void>
  onSyncToDisk: (config: SyncExportConfig) => Promise<SyncExportResult | null | void>
  subfolderSlug: string
}

function downloadTextFile(text: string, filename: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Step ③: Unified Full-Game Engine Bundle Packager & Single-Path Local Sync (`ExportPanel`).
 * Uses `@container` responsive grid so 1440×900 3-column (~648px center column) has 0px squeeze.
 */
export function ExportStep({
  activeStylePack,
  effectiveColorGrade,
  selection,
  onSelectionChange,
  counts,
  exportProgress,
  exportBusy,
  demoMode,
  onDownloadZip,
  onSyncToDisk,
  subfolderSlug,
}: ExportStepProps) {
  const isPixel = activeStylePack?.fusion.artRoute === 'pixel'
  const wm = useMemo(
    () => resolveWorldMetrics(activeStylePack, isPixel),
    [activeStylePack, isPixel]
  )
  const sprSz = activeStylePack?.techSpecs.defaultSpriteSize ?? (isPixel ? 96 : 256)
  const bodyPx = computeCanonicalBodyPx(sprSz, wm, 1.0)

  const totalAssetsSelected =
    (selection.includeCharacters ? counts.characters : 0) +
    (selection.includeModularRig
      ? counts.modularBodies + counts.modularParts + counts.modularComposites
      : 0) +
    (selection.includeScenes ? counts.scenes : 0) +
    (selection.includeProps ? counts.props : 0) +
    (selection.includeUi ? counts.uiAssets : 0)

  const hasAnySelection = totalAssetsSelected > 0 || selection.includeColorGrading

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'bundle-full-zip',
      label: '一键打包下载全品类工程 ZIP',
      description: '含 5 大工坊产物 + worldRuler + LUT/着色器 + Godot/Unity/Spine 清单',
      icon: 'zip',
      disabled: exportBusy || !hasAnySelection,
      disabledReason: !hasAnySelection ? '请至少勾选一个包含资产的模块' : undefined,
      onExport: onDownloadZip,
    }),
    [exportBusy, hasAnySelection, onDownloadZip]
  )

  const standaloneActions = useMemo<ExportActionItem[]>(
    () => [
      {
        id: 'bundle-lut-cube',
        label: '17³ 3D LUT',
        description: '通用引擎调色查找表',
        icon: 'shader',
        badge: '.cube',
        onExport: () =>
          downloadTextFile(
            buildColorGradeCubeLutText(
              effectiveColorGrade,
              17,
              activeStylePack?.name || 'PixelForge_LUT'
            ),
            `${subfolderSlug}_lut17.cube`
          ),
      },
      {
        id: 'bundle-godot-shader',
        label: 'Godot 4 调色着色器',
        description: 'CanvasItem 全屏后期',
        icon: 'godot',
        badge: '.gdshader',
        onExport: () =>
          downloadTextFile(
            buildGodot4ColorGradeShader(effectiveColorGrade),
            'godot_color_grade.gdshader'
          ),
      },
      {
        id: 'bundle-unity-urp',
        label: 'Unity URP 调色配置',
        description: 'Color Adjustments + Split Toning',
        icon: 'json',
        badge: '.json',
        onExport: () =>
          downloadTextFile(
            `${JSON.stringify(
              buildUnityUrpGradingJson(effectiveColorGrade, `${subfolderSlug}_lut17.cube`),
              null,
              2
            )}\n`,
            'unity_urp_grading.json',
            'application/json'
          ),
      },
    ],
    [effectiveColorGrade, activeStylePack?.name, subfolderSlug]
  )

  const treePreview = useMemo(() => {
    const rootName = (activeStylePack?.name || 'game_bundle').replace(/\s+/g, '_')
    return [
      `${rootName}/`,
      `├── game_bundle_manifest.json`,
      selection.includeColorGrading
        ? `├── grading/\n│   ├── *_lut17.cube\n│   ├── godot_color_grade.gdshader\n│   └── unity_urp_grading.json`
        : null,
      selection.includeCharacters
        ? `├── characters/ (${counts.characters})\n│   └── <hero>/\n│       ├── master.png & anchors/*.png\n│       ├── actions/<act>/*_strip.png\n│       ├── <hero>_spriteframes.tres\n│       └── character_export.json`
        : null,
      selection.includeModularRig
        ? `├── modular/\n│   ├── bodies/ (${counts.modularBodies})\n│   ├── parts/ (${counts.modularParts})\n│   ├── composites/ (${counts.modularComposites}) + lookbook.json\n│   ├── paper_doll_rig.tscn\n│   └── paper_doll_spine_rig.json`
        : null,
      selection.includeScenes
        ? `├── scenes/ (${counts.scenes})\n│   └── <scene>/\n│       ├── master.png & tile_seamless.png\n│       ├── layers/ (${counts.activeSceneLayerCount})\n│       └── parallax_stage.tscn`
        : null,
      selection.includeProps
        ? `├── props/ (${counts.props})\n│   ├── world/\n│   └── icons/`
        : null,
      selection.includeUi
        ? `└── ui/ (${counts.uiAssets})\n    ├── textures/ (+ 按钮 4 态)\n    ├── svg/ (可编辑矢量)\n    ├── godot/*.tres (StyleBoxTexture)\n    └── unity_nine_slice_manifest.json`
        : null,
    ]
      .filter(Boolean)
      .join('\n')
  }, [activeStylePack?.name, selection, counts])

  return (
    <div className="@container min-w-0 p-4">
      <div className="grid grid-cols-1 gap-4 @[860px]:grid-cols-12">
        {/* Left: Engine Target + Module Selection + WorldRuler */}
        <section className="@container min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-7">
          <div>
            <h1 className="flex items-center gap-2 text-sm font-bold text-white">
              <Archive className="size-4 shrink-0 text-teal-300" aria-hidden="true" />
              <span>全品类商业游戏资产整包交付</span>
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              一次性按标准引擎目录结构整合 5 大工坊产物、统一世界标尺 worldRuler、Godot 4 `.tscn/.tres/.gdshader`、Unity URP 调色配置、Spine 换装骨架与 `17³ .cube` 3D LUT。
            </p>
          </div>

          {/* WorldRuler Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-950/15 px-3 py-2 text-[11px]">
            <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold text-amber-200">
              <Ruler className="size-3.5 text-amber-300" aria-hidden="true" />
              <span>写入整包 worldRuler</span>
            </span>
            <span className="font-mono text-[10px] text-slate-300 tabular-nums">
              PPU={wm.tileUnitPx}px/格 · 1.0H={bodyPx}px/{sprSz}px · 场景={wm.sceneHeightHeroes}H · UI=
              {wm.uiRefWidth}×{wm.uiRefHeight}
            </span>
          </div>

          {/* Target Engine Preset */}
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-300">目标引擎预设</div>
            <div className="grid grid-cols-1 gap-2 @[440px]:grid-cols-3">
              {(
                [
                  { id: 'all', label: 'Godot 4 + Unity 全兼容' },
                  { id: 'godot4', label: 'Godot 4 专精包' },
                  { id: 'unity_phaser', label: 'Unity / Phaser 专精包' },
                ] as const
              ).map((eng) => (
                <button
                  key={eng.id}
                  type="button"
                  aria-pressed={selection.targetEngine === eng.id}
                  onClick={() => onSelectionChange({ ...selection, targetEngine: eng.id })}
                  className={`cursor-pointer rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                    selection.targetEngine === eng.id
                      ? 'border-teal-400 bg-teal-500/18 text-teal-100'
                      : 'border-slate-800 bg-[#0D111A] text-slate-300 hover:border-slate-700'
                  }`}
                >
                  {eng.label}
                </button>
              ))}
            </div>
          </div>

          {/* Module Checkboxes */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-300">整包包含的资产模块</div>
            {(
              [
                {
                  key: 'includeCharacters',
                  title: `完整角色全套资产（${counts.characters} 个角色 · 含 8 向与全动作序列）`,
                  sub: 'characters/<角色>/master.png + anchors/*.png + actions/*/*_strip.png + *_spriteframes.tres',
                },
                {
                  key: 'includeModularRig',
                  title: `2D 模块化换装素体、散件、融合留档与挂点骨架（${counts.modularBodies} 体模 · ${counts.modularParts} 装备 · ${counts.modularComposites} 融合）`,
                  sub: 'modular/bodies/ + parts/ + composites/ + paper_doll_rig.tscn + paper_doll_spine_rig.json',
                },
                {
                  key: 'includeScenes',
                  title: `关卡场景、无缝地砖、拆分层与视差场景（${counts.scenes} 个场景${counts.activeSceneName ? ` · 当前 ${counts.activeSceneName}` : ''}）`,
                  sub: 'scenes/<场景>/master.png + tile_seamless.png + layers/ + parallax_stage.tscn',
                },
                {
                  key: 'includeProps',
                  title: `道具、技能图标与交互状态变体（${counts.props} 件）`,
                  sub: 'props/world/ + props/icons/',
                },
                {
                  key: 'includeUi',
                  title: `UI 九宫格组件、按钮四态、分层 SVG 与引擎主题（${counts.uiAssets} 件）`,
                  sub: 'ui/textures/ + ui/svg/ + ui/godot/*.tres + ui/unity_nine_slice_manifest.json',
                },
                {
                  key: 'includeColorGrading',
                  title: '统一调色 17³ .cube 3D LUT + Godot .gdshader + Unity URP JSON',
                  sub: 'grading/*.cube + godot_color_grade.gdshader + unity_urp_grading.json',
                },
              ] as const
            ).map((row) => (
              <label
                key={row.key}
                className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-[#0D111A] px-3 py-2 transition-colors hover:border-slate-700"
              >
                <input
                  type="checkbox"
                  checked={selection[row.key]}
                  onChange={(e) =>
                    onSelectionChange({ ...selection, [row.key]: e.target.checked })
                  }
                  className="mt-0.5 size-4 shrink-0 accent-teal-400"
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100">{row.title}</div>
                  <div className="mt-0.5 break-all font-mono text-[10px] text-slate-400">
                    {row.sub}
                  </div>
                </div>
              </label>
            ))}
          </div>

          {/* Optional Bake Color Grade into PNGs */}
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/8 px-3 py-2.5">
            <input
              type="checkbox"
              checked={selection.bakeColorGradeIntoPngs}
              disabled={!effectiveColorGrade.enabled}
              onChange={(e) =>
                onSelectionChange({ ...selection, bakeColorGradeIntoPngs: e.target.checked })
              }
              className="mt-0.5 size-4 shrink-0 accent-amber-400"
            />
            <div className="min-w-0 text-xs">
              <div className="font-semibold text-amber-100">
                将当前 LUT 调色直接烘焙进导出的 PNG 贴图（可选）
              </div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-slate-300">
                默认推荐关闭（保持原始无损贴图 + 在引擎挂 `grading/` 着色器实时调色）；若目标轻引擎不支持后期 Shader，可勾选烘焙所见即所得贴图。
              </p>
            </div>
          </label>
        </section>

        {/* Right: Unified ExportPanel (ZIP + Single-Path syncExport) + Directory Tree Preview */}
        <section className="min-w-0 space-y-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 @[860px]:col-span-5">
          <h2 className="text-sm font-bold text-white">整包打包与本地工程同步（本地 $0）</h2>

          {exportProgress && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-200"
            >
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              <span className="min-w-0 break-words">{exportProgress}</span>
            </div>
          )}

          <ExportPanel
            primaryAction={primaryAction}
            actions={standaloneActions}
            actionsTitle="单项导出调色与着色器"
            hideSyncPresetSelector
            onSyncToDisk={onSyncToDisk}
            subfolderSlug={subfolderSlug}
            syncDisabled={demoMode || exportBusy || !hasAnySelection}
            syncDisabledReason={
              demoMode
                ? '演示模式不可写入本地磁盘'
                : !hasAnySelection
                  ? '请至少勾选一个包含资产的模块'
                  : undefined
            }
          />

          <div className="space-y-1.5 border-t border-slate-800/80 pt-3">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <Layers className="size-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
              <span>标准游戏工程交付目录结构</span>
            </h3>
            <p className="text-[11px] text-slate-400">
              解包或直同步到 Godot `res://` / Unity `Assets/` 后零路径改动即可引用。
            </p>
            <pre className="studio-scroll max-h-64 overflow-auto rounded-lg border border-slate-800 bg-[#080B12] p-3 font-mono text-[10px] leading-relaxed text-teal-200/95">
              {treePreview}
            </pre>
          </div>
        </section>
      </div>
    </div>
  )
}
