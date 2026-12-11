import { useMemo } from 'react'
import type { SceneProject, SyncExportConfig, SyncExportResult } from '@shared/types'
import { ExportPanel, type ExportActionItem } from '@/components/ExportPanel'
import { buildGodot4SceneParallaxTscn } from '@/lib/bundleExport'
import {
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
} from '@/lib/relight2d'
import {
  buildGodot4AutoTileTres,
  buildSceneExportFiles,
  buildSceneManifestObject,
  encodeSceneLayersToPsdBlob,
  exportSceneZipBlob,
  triggerBlobDownload,
  triggerUrlDownload,
} from '../sceneHelpers'

export interface SceneExportTabProps {
  scene: SceneProject
  demoMode: boolean
  onSyncExport: (config: SyncExportConfig) => Promise<SyncExportResult | null | void>
}

export function SceneExportTab({
  scene,
  demoMode,
  onSyncExport,
}: SceneExportTabProps) {
  const hasAnyAsset = Boolean(
    scene.masterUrl ||
      scene.tileUrl ||
      scene.autoTile?.imageUrl ||
      scene.layers.length > 0 ||
      scene.props.length > 0
  )

  const slug = (scene.id || scene.name || 'scene')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'scene'

  const primaryAction = useMemo<ExportActionItem>(
    () => ({
      id: 'scene-full-zip',
      label: '下载完整场景包 (.ZIP)',
      description: '含定调图、无缝地砖、自动砖、全部透明分层、物件、Godot .tscn/.tres 与着色器',
      icon: 'zip',
      disabled: !hasAnyAsset,
      disabledReason: !hasAnyAsset ? '请先生成场景定调图或无缝地砖' : undefined,
      onExport: async () => {
        const files = await buildSceneExportFiles(scene, { targetEngine: 'all' })
        const zipBlob = await exportSceneZipBlob(files)
        triggerBlobDownload(zipBlob, `${slug}_scene_pack.zip`)
      },
    }),
    [scene, hasAnyAsset, slug]
  )

  const actions = useMemo<ExportActionItem[]>(() => {
    const items: ExportActionItem[] = []

    if (scene.layers.length > 0) {
      items.push({
        id: 'layered-psd',
        label: '分层 .PSD 工程',
        description: `Photoshop / CSP / Krita（${scene.layers.length} 层）`,
        icon: 'file',
        badge: '$0',
        onExport: async () => {
          const blob = await encodeSceneLayersToPsdBlob(scene.layers)
          triggerBlobDownload(blob, `${slug}_layers.psd`)
        },
      })

      items.push({
        id: 'godot-parallax-tscn',
        label: 'Godot 4 视差场景',
        description: 'Parallax2D + Sprite2D 节点树',
        icon: 'godot',
        badge: '.tscn',
        onExport: () => {
          const tscn = buildGodot4SceneParallaxTscn({
            sceneSlug: slug,
            sceneName: scene.name || slug,
            masterRelPath: scene.masterUrl ? 'master_scene.png' : null,
            layers: scene.layers.map((l) => ({
              id: l.id,
              labelZh: l.label,
              relPath: `layers/${l.index}_${l.id}.png`,
              parallaxFactor: l.parallaxSpeed,
              zIndex: l.index,
            })),
          })
          triggerBlobDownload(
            new Blob([tscn], { type: 'text/plain;charset=utf-8' }),
            `${slug}_parallax_stage.tscn`
          )
        },
      })
    }

    if (scene.masterUrl) {
      items.push({
        id: 'master-png',
        label: '定调原图',
        description: scene.aspectRatio,
        icon: 'png',
        badge: 'PNG',
        onExport: () => triggerUrlDownload(scene.masterUrl!, `${slug}_master.png`),
      })
    }

    if (scene.tileUrl) {
      items.push({
        id: 'tile-png',
        label: '无缝地砖',
        description: scene.tileSeamMetrics
          ? `接缝比 ${scene.tileSeamMetrics.overallScore.toFixed(2)}`
          : '1:1 四边无缝',
        icon: 'png',
        badge: 'PNG',
        onExport: () => triggerUrlDownload(scene.tileUrl!, `${slug}_ground_tile.png`),
      })
    }

    if (scene.autoTile?.imageUrl) {
      items.push({
        id: 'autotile-png',
        label: '自动砖切块图',
        description: `${scene.autoTile.cols}×${scene.autoTile.rows}`,
        icon: 'png',
        badge: 'PNG',
        onExport: () => triggerUrlDownload(scene.autoTile!.imageUrl!, `${slug}_auto_tile.png`),
      })

      items.push({
        id: 'godot-tileset-tres',
        label: 'Godot TileSet',
        description: 'TileSetAtlasSource 切片定义',
        icon: 'godot',
        badge: '.tres',
        onExport: () => {
          const tres = buildGodot4AutoTileTres({
            sceneId: scene.id || slug,
            cols: scene.autoTile!.cols,
            rows: scene.autoTile!.rows,
            mode: scene.autoTile!.mode,
          })
          triggerBlobDownload(
            new Blob([tres], { type: 'text/plain;charset=utf-8' }),
            `${slug}_tileset.tres`
          )
        },
      })
    }

    if (scene.relightMaps?.normalUrl) {
      items.push({
        id: 'relight-normal',
        label: 'PBR 法线贴图',
        description: '切线空间法线',
        icon: 'png',
        badge: 'PNG',
        onExport: () => triggerUrlDownload(scene.relightMaps!.normalUrl!, `${slug}_normals.png`),
      })
    }

    if (scene.relightMaps?.depthMetalUrl) {
      items.push({
        id: 'relight-depth-metal',
        label: '深度/金属贴图',
        description: 'R=深度 G=金属 B=肤色',
        icon: 'png',
        badge: 'PNG',
        onExport: () =>
          triggerUrlDownload(scene.relightMaps!.depthMetalUrl!, `${slug}_depth_metal.png`),
      })
    }

    items.push({
      id: 'godot-shader',
      label: 'Godot 打光着色器',
      description: 'HD-2D PBR canvas_item',
      icon: 'shader',
      badge: '.gdshader',
      onExport: () =>
        triggerBlobDownload(
          new Blob([buildGodot4Relight2DShader()], { type: 'text/plain;charset=utf-8' }),
          'pixelforge_relight2d.gdshader'
        ),
    })

    items.push({
      id: 'unity-shader',
      label: 'Unity 打光着色器',
      description: 'URP 2D Sprite HLSL',
      icon: 'shader',
      badge: '.shader',
      onExport: () =>
        triggerBlobDownload(
          new Blob([buildUnityUrpRelight2DShader()], { type: 'text/plain;charset=utf-8' }),
          'PixelForgeRelight2D.shader'
        ),
    })

    items.push({
      id: 'scene-manifest',
      label: '视差清单 JSON',
      description: '图层速度 / Z 序 / 物件索引',
      icon: 'json',
      badge: 'JSON',
      disabled: !hasAnyAsset,
      onExport: () => {
        const json = `${JSON.stringify(buildSceneManifestObject(scene), null, 2)}\n`
        triggerBlobDownload(
          new Blob([json], { type: 'application/json;charset=utf-8' }),
          `${slug}_manifest.json`
        )
      },
    })

    return items
  }, [scene, slug, hasAnyAsset])

  return (
    <ExportPanel
      primaryAction={primaryAction}
      actions={actions}
      actionsTitle="分层 / 地砖 / Godot 场景与着色器"
      onSyncToDisk={onSyncExport}
      subfolderSlug={`scene_${slug}`}
      syncDisabled={demoMode || !hasAnyAsset || !scene.id}
      syncDisabledReason={
        demoMode
          ? '演示模式不可写入本地磁盘'
          : !hasAnyAsset
            ? '请先生成场景资产后再同步'
            : undefined
      }
    />
  )
}
