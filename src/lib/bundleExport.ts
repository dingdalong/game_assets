/**
 * Phase 6: Unified Full-Game Engine Bundle Packager (Godot 4 + Unity)
 * Collects ALL 5 workshop categories + Unified Color Grading LUT/Shader + 2D Paper-Doll Socket Rig
 * into ONE cohesive directory hierarchy for browser ZIP download OR direct local engine sync!
 */

import JSZip from 'jszip'
import {
  buildColorGradeCubeLutText,
  buildGodot4ColorGradeShader,
  buildUnityUrpGradingJson,
  applyColorGradeToRgbaBuffer,
} from './colorGrading'
import {
  buildGodot4PaperDollTscn,
  buildSpineCompatibleRigJson,
  type PaperDollExportPartRef,
} from './paperDollRig'
import {
  buildGodot4StyleBoxTextureTres,
  buildUnityNineSliceManifest,
  getCroppedUiCanvas,
  renderButtonStateCanvas,
  resolvePixelNineSliceMargins,
} from './uiExport'
import type {
  ColorGradeConfig,
  ModularBaseBody,
  ModularEquipmentPart,
  PaperDollRigConfig,
  PropIconAsset,
  SavedProjectSummary,
  SceneProject,
  StylePack,
  SyncExportFilePayload,
  UiAsset,
} from '@shared/types'

function slugifySegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

/** Pure Godot 4 Parallax2D scene `.tscn` generator referencing the exported scene layers & master. */
export function buildGodot4SceneParallaxTscn(params: {
  sceneSlug: string
  sceneName: string
  masterRelPath?: string | null
  layers: Array<{ id: string; labelZh: string; relPath: string; parallaxFactor: number; zIndex: number }>
}): string {
  const safeName = params.sceneName.replace(/[^a-zA-Z0-9_]/g, '_') || 'ParallaxStage'
  const extLines: string[] = []
  const nodeLines: string[] = [`[node name="${safeName}" type="Node2D"]`]

  if (params.layers.length > 0) {
    params.layers.forEach((layer, idx) => {
      const extId = `${idx + 1}_layer`
      extLines.push(`[ext_resource type="Texture2D" path="res://${layer.relPath}" id="${extId}"]`)
      const pNode = `ParallaxLayer_${idx}`
      nodeLines.push(
        ``,
        `[node name="${pNode}" type="Parallax2D" parent="."]`,
        `z_index = ${layer.zIndex}`,
        `scroll_scale = Vector2(${layer.parallaxFactor.toFixed(2)}, ${(layer.parallaxFactor * 0.5).toFixed(2)})`,
        ``,
        `[node name="Sprite_${idx}" type="Sprite2D" parent="${pNode}"]`,
        `texture = ExtResource("${extId}")`,
        `centered = false`
      )
    })
  } else if (params.masterRelPath) {
    extLines.push(`[ext_resource type="Texture2D" path="res://${params.masterRelPath}" id="1_master"]`)
    nodeLines.push(
      ``,
      `[node name="Backdrop" type="Sprite2D" parent="."]`,
      `texture = ExtResource("1_master")`,
      `centered = false`
    )
  }

  return `[gd_scene load_steps=${extLines.length + 1} format=3]\n\n${extLines.join('\n')}\n\n${nodeLines.join('\n')}\n`
}

export interface FullGameBundleSelection {
  includeCharacters: boolean
  includeModularRig: boolean
  includeScenes: boolean
  includeProps: boolean
  includeUi: boolean
  includeColorGrading: boolean
  bakeColorGradeIntoPngs: boolean
  targetEngine: 'godot4' | 'unity_phaser' | 'all'
}

export interface GameBundleManifest {
  generator: 'PixelForge Studio'
  bundleVersion: 1
  exportedAt: string
  targetEngine: FullGameBundleSelection['targetEngine']
  stylePack: {
    id: string | null
    name: string
    artRoute?: string
    perspective?: string
  }
  colorGrading: {
    enabled: boolean
    presetId: string
    bakedIntoPngs: boolean
    lutFile?: string
    godotShader?: string
    unityProfile?: string
  }
  counts: {
    characters: number
    modularBodies: number
    modularParts: number
    scenes: number
    props: number
    uiAssets: number
    totalFiles: number
  }
  files: string[]
}

export function buildGameBundleManifest(params: {
  selection: FullGameBundleSelection
  stylePack?: StylePack | null
  colorGrade: ColorGradeConfig
  counts: Omit<GameBundleManifest['counts'], 'totalFiles'>
  files: string[]
}): GameBundleManifest {
  const lutSlug = slugifySegment(params.stylePack?.name || 'game', 'game')
  return {
    generator: 'PixelForge Studio',
    bundleVersion: 1,
    exportedAt: new Date().toISOString(),
    targetEngine: params.selection.targetEngine,
    stylePack: {
      id: params.stylePack?.id ?? null,
      name: params.stylePack?.name ?? '全项目混合画风',
      artRoute: params.stylePack?.fusion.artRoute,
      perspective: params.stylePack?.techSpecs.perspective,
    },
    colorGrading: {
      enabled: params.colorGrade.enabled,
      presetId: params.colorGrade.presetId,
      bakedIntoPngs: params.selection.bakeColorGradeIntoPngs,
      lutFile: params.selection.includeColorGrading ? `grading/${lutSlug}_lut17.cube` : undefined,
      godotShader: params.selection.includeColorGrading ? 'grading/godot_color_grade.gdshader' : undefined,
      unityProfile: params.selection.includeColorGrading ? 'grading/unity_urp_grading.json' : undefined,
    },
    counts: {
      ...params.counts,
      totalFiles: params.files.length + 1,
    },
    files: [...params.files, 'game_bundle_manifest.json'],
  }
}

async function fetchImageUrlToPngBase64(
  url: string,
  options?: { colorGrade?: ColorGradeConfig; applySceneRecession?: boolean }
): Promise<string | null> {
  try {
    const resp = await fetch(url)
    if (!resp.ok) return null
    const blob = await resp.blob()

    // Fast path: untouched binary PNG when not baking LUT
    if (!options?.colorGrade?.enabled && !options?.applySceneRecession) {
      const buf = await blob.arrayBuffer()
      const bytes = new Uint8Array(buf)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      }
      return btoa(bin)
    }

    // Bake LUT color grade via Canvas2D pixel pass (preserving exact RGBA transparency!)
    const bmp = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const graded = applyColorGradeToRgbaBuffer(imgData.data, options.colorGrade!, {
      applySceneRecession: options.applySceneRecession,
    })
    imgData.data.set(graded)
    ctx.putImageData(imgData, 0, 0)
    const dataUrl = canvas.toDataURL('image/png')
    return dataUrl.split(',')[1] || null
  } catch {
    return null
  }
}

async function fetchTextUrl(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url)
    if (!resp.ok) return null
    return await resp.text()
  } catch {
    return null
  }
}

function canvasToPngBase64(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL('image/png').split(',')[1] || ''
}

export async function buildFullGameBundleFiles(params: {
  selection: FullGameBundleSelection
  stylePack?: StylePack | null
  colorGrade: ColorGradeConfig
  characters: SavedProjectSummary[]
  modularBodies: ModularBaseBody[]
  modularParts: ModularEquipmentPart[]
  paperDollRig: PaperDollRigConfig
  scenes: SceneProject[]
  props: PropIconAsset[]
  uiAssets: UiAsset[]
  onProgress?: (label: string) => void
}): Promise<{ files: SyncExportFilePayload[]; manifest: GameBundleManifest }> {
  const { selection, stylePack, colorGrade } = params
  const files: SyncExportFilePayload[] = []
  const bakeGrade = selection.bakeColorGradeIntoPngs && colorGrade.enabled ? colorGrade : undefined

  const packSlug = slugifySegment(stylePack?.name || 'pixelforge_game', 'pixelforge_game')

  // 1. Unified Color Grading LUT & Engine Shaders
  if (selection.includeColorGrading) {
    params.onProgress?.('正在生成统一 17³ .cube 3D LUT 与 Godot/Unity 调色配置…')
    const lutFileName = `${packSlug}_lut17.cube`
    files.push({
      relativePath: `grading/${lutFileName}`,
      encoding: 'utf8',
      content: buildColorGradeCubeLutText(colorGrade, 17, `${packSlug}_LUT`),
    })
    if (selection.targetEngine !== 'unity_phaser') {
      files.push({
        relativePath: 'grading/godot_color_grade.gdshader',
        encoding: 'utf8',
        content: buildGodot4ColorGradeShader(colorGrade),
      })
    }
    if (selection.targetEngine !== 'godot4') {
      files.push({
        relativePath: 'grading/unity_urp_grading.json',
        encoding: 'utf8',
        content: `${JSON.stringify(buildUnityUrpGradingJson(colorGrade, lutFileName), null, 2)}\n`,
      })
    }
  }

  // 2. Characters (Master + Preview)
  let exportedCharCount = 0
  if (selection.includeCharacters && params.characters.length > 0) {
    params.onProgress?.(`正在打包 ${params.characters.length} 个角色资产…`)
    for (const ch of params.characters) {
      const slug = slugifySegment(ch.name || ch.id, ch.id)
      const masterUrl = ch.masterUrl || ch.previewUrl
      if (!masterUrl) continue
      const b64 = await fetchImageUrlToPngBase64(masterUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      files.push({
        relativePath: `characters/${slug}/master.png`,
        encoding: 'base64',
        content: b64,
      })
      exportedCharCount++
    }
  }

  // 3. Modular Base Bodies, Equipment Parts & 2D Paper-Doll Socket Rig
  let exportedBodyCount = 0
  let exportedPartCount = 0
  if (selection.includeModularRig && (params.modularBodies.length > 0 || params.modularParts.length > 0)) {
    params.onProgress?.('正在打包 2D 模块化换装体模、装备散件与骨架场景…')
    const bodyPathById = new Map<string, string>()
    for (const body of params.modularBodies) {
      if (!body.imageUrl) continue
      const slug = slugifySegment(body.name, body.id)
      const b64 = await fetchImageUrlToPngBase64(body.imageUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      const rel = `modular/bodies/${slug}.png`
      files.push({ relativePath: rel, encoding: 'base64', content: b64 })
      bodyPathById.set(body.id, rel)
      exportedBodyCount++
    }

    const partPathById = new Map<string, string>()
    for (const part of params.modularParts) {
      if (!part.imageUrl) continue
      const slug = slugifySegment(part.name, part.id)
      const b64 = await fetchImageUrlToPngBase64(part.imageUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      const rel = `modular/parts/${part.slot}_${slug}.png`
      files.push({ relativePath: rel, encoding: 'base64', content: b64 })
      partPathById.set(part.id, rel)
      exportedPartCount++
    }

    const activeBodyId = params.paperDollRig.baseBodyId || params.modularBodies[0]?.id || null
    const bodyRelPath = activeBodyId ? bodyPathById.get(activeBodyId) : undefined
    if (bodyRelPath) {
      const equippedRefs: PaperDollExportPartRef[] = []
      for (const [slotId, partId] of Object.entries(params.paperDollRig.equippedPartIds)) {
        if (!partId) continue
        const part = params.modularParts.find((p) => p.id === partId)
        const rel = partPathById.get(partId)
        if (!part || !rel) continue
        const typedSlot = slotId as keyof PaperDollRigConfig['sockets']
        equippedRefs.push({
          slotId: typedSlot,
          partId: part.id,
          partName: part.name,
          textureRelPath: rel,
          transform: params.paperDollRig.sockets[typedSlot],
        })
      }

      files.push({
        relativePath: 'modular/paper_doll_spine_rig.json',
        encoding: 'utf8',
        content: `${JSON.stringify(
          buildSpineCompatibleRigJson({
            rigName: `${packSlug}_hero_rig`,
            bodyTextureRelPath: bodyRelPath,
            equippedParts: equippedRefs,
          }),
          null,
          2
        )}\n`,
      })
      if (selection.targetEngine !== 'unity_phaser') {
        files.push({
          relativePath: 'modular/paper_doll_rig.tscn',
          encoding: 'utf8',
          content: buildGodot4PaperDollTscn({
            nodeName: 'ModularHeroRig',
            bodyResPath: bodyRelPath,
            equippedParts: equippedRefs,
          }),
        })
      }
    }
  }

  // 4. Scenes (Master + Seamless Tile + Parallax Layers + Extracted Props + Godot .tscn)
  let exportedSceneCount = 0
  if (selection.includeScenes && params.scenes.length > 0) {
    params.onProgress?.(`正在打包 ${params.scenes.length} 个场景与多图层视差配置…`)
    for (const scene of params.scenes) {
      const slug = slugifySegment(scene.name, scene.id)
      let masterRel: string | null = null
      if (scene.masterUrl) {
        const b64 = await fetchImageUrlToPngBase64(scene.masterUrl, {
          colorGrade: bakeGrade,
          applySceneRecession: Boolean(bakeGrade && colorGrade.sceneRecession > 0),
        })
        if (b64) {
          masterRel = `scenes/${slug}/master.png`
          files.push({ relativePath: masterRel, encoding: 'base64', content: b64 })
        }
      }
      if (scene.tileUrl) {
        const b64 = await fetchImageUrlToPngBase64(scene.tileUrl, {
          colorGrade: bakeGrade,
          applySceneRecession: Boolean(bakeGrade && colorGrade.sceneRecession > 0),
        })
        if (b64) {
          files.push({
            relativePath: `scenes/${slug}/tile_seamless.png`,
            encoding: 'base64',
            content: b64,
          })
        }
      }
      const exportedLayers: Array<{
        id: string
        labelZh: string
        relPath: string
        parallaxFactor: number
        zIndex: number
      }> = []
      for (const layer of scene.layers) {
        if (!layer.imageUrl) continue
        const b64 = await fetchImageUrlToPngBase64(layer.imageUrl, {
          colorGrade: bakeGrade,
          applySceneRecession: Boolean(bakeGrade && colorGrade.sceneRecession > 0),
        })
        if (!b64) continue
        const rel = `scenes/${slug}/layers/${layer.index}_${slugifySegment(layer.id, 'layer')}.png`
        files.push({ relativePath: rel, encoding: 'base64', content: b64 })
        exportedLayers.push({
          id: layer.id,
          labelZh: layer.label,
          relPath: rel,
          parallaxFactor: layer.parallaxSpeed,
          zIndex: layer.index,
        })
      }
      for (const sp of scene.props) {
        if (!sp.imageUrl) continue
        const b64 = await fetchImageUrlToPngBase64(sp.imageUrl, { colorGrade: bakeGrade })
        if (!b64) continue
        files.push({
          relativePath: `scenes/${slug}/props/${slugifySegment(sp.name, sp.id)}.png`,
          encoding: 'base64',
          content: b64,
        })
      }
      if (selection.targetEngine !== 'unity_phaser' && (exportedLayers.length > 0 || masterRel)) {
        files.push({
          relativePath: `scenes/${slug}/parallax_stage.tscn`,
          encoding: 'utf8',
          content: buildGodot4SceneParallaxTscn({
            sceneSlug: slug,
            sceneName: scene.name,
            masterRelPath: masterRel,
            layers: exportedLayers,
          }),
        })
      }
      exportedSceneCount++
    }
  }

  // 5. Props & Icons (+ state variants)
  let exportedPropCount = 0
  if (selection.includeProps && params.props.length > 0) {
    params.onProgress?.(`正在打包 ${params.props.length} 个道具与图标资产…`)
    for (const prop of params.props) {
      if (!prop.imageUrl) continue
      const slug = slugifySegment(prop.name, prop.id)
      const folder = prop.category === 'world_prop' ? 'props/world' : 'props/icons'
      const b64 = await fetchImageUrlToPngBase64(prop.imageUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      files.push({ relativePath: `${folder}/${slug}.png`, encoding: 'base64', content: b64 })
      for (const v of prop.variants) {
        if (!v.imageUrl) continue
        const vb64 = await fetchImageUrlToPngBase64(v.imageUrl, { colorGrade: bakeGrade })
        if (!vb64) continue
        files.push({
          relativePath: `${folder}/${slug}_${slugifySegment(v.label, v.id)}.png`,
          encoding: 'base64',
          content: vb64,
        })
      }
      exportedPropCount++
    }
  }

  // 6. UI 9-Slice Components (+ 4-state buttons + SVG + Godot StyleBoxTexture .tres + Unity Manifest)
  let exportedUiCount = 0
  if (selection.includeUi && params.uiAssets.length > 0) {
    params.onProgress?.(`正在打包 ${params.uiAssets.length} 个九宫格 UI 组件与引擎主题…`)
    const unityEntries: Parameters<typeof buildUnityNineSliceManifest>[0] = []
    for (const asset of params.uiAssets) {
      if (!asset.imageUrl) continue
      try {
        const cropped = await getCroppedUiCanvas(asset.imageUrl)
        const slug = slugifySegment(asset.name, asset.id)
        const texRel = `ui/textures/${asset.category}_${slug}.png`
        files.push({
          relativePath: texRel,
          encoding: 'base64',
          content: canvasToPngBase64(cropped.canvas),
        })

        if (asset.category === 'button') {
          for (const st of ['hover', 'pressed', 'disabled'] as const) {
            const stCanvas = renderButtonStateCanvas(cropped.canvas, st)
            files.push({
              relativePath: `ui/textures/${asset.category}_${slug}_${st}.png`,
              encoding: 'base64',
              content: canvasToPngBase64(stCanvas),
            })
          }
        }

        let svgRel: string | undefined
        if (asset.svgUrl) {
          const svgText = await fetchTextUrl(asset.svgUrl)
          if (svgText) {
            svgRel = `ui/svg/${asset.category}_${slug}.svg`
            files.push({ relativePath: svgRel, encoding: 'utf8', content: svgText })
          }
        }

        const pixelMargins = resolvePixelNineSliceMargins(
          cropped.width,
          cropped.height,
          asset.sliceMargins
        )

        if (selection.targetEngine !== 'unity_phaser') {
          files.push({
            relativePath: `ui/godot/${asset.category}_${slug}.tres`,
            encoding: 'utf8',
            content: buildGodot4StyleBoxTextureTres({
              textureFilename: texRel,
              pixelMargins,
              contentPaddingPx: asset.category === 'panel' ? 18 : 10,
            }),
          })
        }

        unityEntries.push({
          id: asset.id,
          name: asset.name,
          category: asset.category,
          textureFile: texRel,
          svgFile: svgRel,
          width: cropped.width,
          height: cropped.height,
          pixelMargins,
        })
        exportedUiCount++
      } catch {
        // skip broken UI texture gracefully
      }
    }
    if (unityEntries.length > 0 && selection.targetEngine !== 'godot4') {
      files.push({
        relativePath: 'ui/unity_nine_slice_manifest.json',
        encoding: 'utf8',
        content: `${JSON.stringify(buildUnityNineSliceManifest(unityEntries), null, 2)}\n`,
      })
    }
  }

  const manifest = buildGameBundleManifest({
    selection,
    stylePack,
    colorGrade,
    counts: {
      characters: exportedCharCount,
      modularBodies: exportedBodyCount,
      modularParts: exportedPartCount,
      scenes: exportedSceneCount,
      props: exportedPropCount,
      uiAssets: exportedUiCount,
    },
    files: files.map((f) => f.relativePath),
  })

  files.push({
    relativePath: 'game_bundle_manifest.json',
    encoding: 'utf8',
    content: `${JSON.stringify(manifest, null, 2)}\n`,
  })

  return { files, manifest }
}

export async function exportFullGameBundleZipBlob(
  files: SyncExportFilePayload[]
): Promise<Blob> {
  const zip = new JSZip()
  for (const f of files) {
    if (f.encoding === 'base64') {
      zip.file(f.relativePath, f.content, { base64: true })
    } else {
      zip.file(f.relativePath, f.content)
    }
  }
  return zip.generateAsync({ type: 'blob' })
}
