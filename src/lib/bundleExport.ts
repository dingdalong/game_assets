/**
 * Phase 6: Unified Full-Game Engine Bundle Packager (Godot 4 + Unity)
 * Collects ALL 5 workshop categories + Unified Color Grading LUT/Shader + 2D Paper-Doll Socket Rig
 * into ONE cohesive directory hierarchy for browser ZIP download OR direct local engine sync!
 */

import JSZip from 'jszip'
import { trpcClient } from '@/app/trpc'
import { uploadFile } from '@/app/uploadFile'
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
  buildGodot4Relight2DShader,
  buildUnityUrpRelight2DShader,
} from './relight2d'
import {
  buildGodot4StyleBoxTextureTres,
  buildUnityNineSliceManifest,
  getCroppedUiCanvas,
  renderButtonStateCanvas,
  resolvePixelNineSliceMargins,
} from './uiExport'
import {
  computeCanonicalBodyPx,
  resolveWorldMetrics,
  type ColorGradeConfig,
  type Direction8,
  type ModularBaseBody,
  type ModularCompositeRecord,
  type ModularEquipmentPart,
  type PaperDollRigConfig,
  type PropIconAsset,
  type SavedProjectSummary,
  type SceneProject,
  type StylePack,
  type SyncExportFilePayload,
  type SyncExportResult,
  type UiAsset,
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

/**
 * Pure Godot 4 `SpriteFrames` `.tres` generator referencing per-direction action strips
 * (e.g. `characters/<slug>/actions/walk/S_strip.png`) directly with zero lossy re-encoding.
 */
export function buildGodot4CharacterStripsTres(params: {
  strips: Array<{
    action: string
    direction: Direction8
    relPath: string
    cols: number
    rows: number
    frameCount: number
    frameWidth: number
    frameHeight: number
    fps: number
    loop?: boolean
  }>
}): string {
  const extLines: string[] = []
  const subLines: string[] = []
  const animBlocks: string[] = []
  let loadSteps = 1

  params.strips.forEach((strip, idx) => {
    const extId = `${idx + 1}_${strip.action}_${strip.direction.toLowerCase()}`
    extLines.push(`[ext_resource type="Texture2D" path="res://${strip.relPath}" id="${extId}"]`)
    loadSteps++

    const frameIds: string[] = []
    const cols = Math.max(1, strip.cols)
    const count = Math.max(1, strip.frameCount)
    for (let f = 0; f < count; f++) {
      const col = f % cols
      const row = Math.floor(f / cols)
      const subId = `Atlas_${strip.action}_${strip.direction.toLowerCase()}_${f}`
      frameIds.push(subId)
      subLines.push(
        `[sub_resource type="AtlasTexture" id="${subId}"]\natlas = ExtResource("${extId}")\nregion = Rect2(${col * strip.frameWidth}, ${row * strip.frameHeight}, ${strip.frameWidth}, ${strip.frameHeight})`
      )
      loadSteps++
    }

    const framesCode = frameIds
      .map((id) => `{\n"duration": 1.0,\n"texture": SubResource("${id}")\n}`)
      .join(', ')
    const shouldLoop = strip.loop ?? strip.action !== 'attack'
    animBlocks.push(
      `{\n"frames": [${framesCode}],\n"loop": ${shouldLoop ? 'true' : 'false'},\n"name": &"${strip.action}_${strip.direction.toLowerCase()}",\n"speed": ${strip.fps.toFixed(1)}\n}`
    )
  })

  return `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]\n\n${extLines.join('\n')}\n\n${subLines.join('\n\n')}\n\n[resource]\nanimations = [${animBlocks.join(', ')}]\n`
}

async function readImageDimensionsFromBase64Png(b64: string): Promise<{ width: number; height: number }> {
  try {
    const bin = atob(b64.slice(0, 64))
    if (bin.length >= 24 && bin.charCodeAt(1) === 80 && bin.charCodeAt(2) === 78 && bin.charCodeAt(3) === 71) {
      const w =
        ((bin.charCodeAt(16) << 24) |
          (bin.charCodeAt(17) << 16) |
          (bin.charCodeAt(18) << 8) |
          bin.charCodeAt(19)) >>>
        0
      const h =
        ((bin.charCodeAt(20) << 24) |
          (bin.charCodeAt(21) << 16) |
          (bin.charCodeAt(22) << 8) |
          bin.charCodeAt(23)) >>>
        0
      if (w > 0 && h > 0) return { width: w, height: h }
    }
  } catch {
    // fallback below
  }
  return { width: 256, height: 256 }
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
  /** Unified 3-Layer World & UI Metric Ruler for engine importers (Godot 4 / Unity / Phaser) */
  worldRuler: {
    ppu: number
    tileUnitPx: number
    defaultSpriteSize: number
    heroHeightTiles: number
    heroBodyFillRatio: number
    canonicalBodyPx: number
    sceneHeightHeroes: number
    tileSpanUnits: number
    uiReferenceResolution: { width: number; height: number }
    iconFillRatio: number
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
    modularComposites?: number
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
  const isPixel = params.stylePack?.fusion.artRoute === 'pixel'
  const wm = resolveWorldMetrics(params.stylePack, isPixel)
  const defaultSpriteSize = params.stylePack?.techSpecs.defaultSpriteSize ?? (isPixel ? 96 : 256)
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
    worldRuler: {
      ppu: wm.tileUnitPx,
      tileUnitPx: wm.tileUnitPx,
      defaultSpriteSize,
      heroHeightTiles: wm.heroHeightTiles,
      heroBodyFillRatio: wm.heroBodyFillRatio,
      canonicalBodyPx: computeCanonicalBodyPx(defaultSpriteSize, wm, 1.0),
      sceneHeightHeroes: wm.sceneHeightHeroes,
      tileSpanUnits: wm.tileSpanUnits,
      uiReferenceResolution: { width: wm.uiRefWidth, height: wm.uiRefHeight },
      iconFillRatio: wm.iconFillRatio,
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
  gameId?: string | null
  selection: FullGameBundleSelection
  stylePack?: StylePack | null
  colorGrade: ColorGradeConfig
  characters: SavedProjectSummary[]
  modularBodies: ModularBaseBody[]
  modularParts: ModularEquipmentPart[]
  modularComposites?: ModularCompositeRecord[]
  paperDollRig: PaperDollRigConfig
  scenes: SceneProject[]
  props: PropIconAsset[]
  uiAssets: UiAsset[]
  onProgress?: (label: string) => void
}): Promise<{ files: SyncExportFilePayload[]; manifest: GameBundleManifest }> {
  const { gameId = null, selection, stylePack, colorGrade } = params
  const activeGameId = gameId && gameId.trim() ? gameId.trim() : null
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

  // 2. Characters (Master + Full 8-Dir Anchors + All Action Strips + Godot 4 SpriteFrames `.tres` + Manifest)
  let exportedCharCount = 0
  if (selection.includeCharacters && params.characters.length > 0) {
    params.onProgress?.(`正在打包 ${params.characters.length} 个完整角色资产（含 8 向锚点与动作序列）…`)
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

      // Hydrate full CharacterView via tRPC so anchors & actions are never omitted from full-game bundle!
      const fullView = activeGameId
        ? await trpcClient.character.get
            .query({ gameId: activeGameId, id: ch.id, recordLastOpened: false })
            .catch(() => null)
        : null
      if (fullView) {
        const exportedAnchors: Partial<Record<Direction8, string>> = {}

        for (const [dir, anchor] of Object.entries(fullView.anchors || {}) as [
          Direction8,
          NonNullable<(typeof fullView.anchors)[Direction8]> | undefined,
        ][]) {
          const anchorUrl = anchor?.bakedUrl || anchor?.imageUrl
          if (!anchorUrl) continue
          const ab64 = await fetchImageUrlToPngBase64(anchorUrl, {
            colorGrade: bakeGrade,
          })
          if (!ab64) continue
          const outRel = `characters/${slug}/anchors/${dir}.png`
          files.push({ relativePath: outRel, encoding: 'base64', content: ab64 })
          exportedAnchors[dir] = outRel
        }

        const exportedStrips: Array<{
          action: string
          direction: Direction8
          relPath: string
          cols: number
          rows: number
          frameCount: number
          frameWidth: number
          frameHeight: number
          fps: number
        }> = []

        for (const [act, dirMap] of Object.entries(fullView.actions || {})) {
          const fps = fullView.actionFps?.[act] || 8
          for (const [dir, ref] of Object.entries(dirMap || {}) as [
            Direction8,
            NonNullable<typeof dirMap>[Direction8],
          ][]) {
            const stripUrl = ref?.bakedUrl || ref?.stripUrl
            if (!stripUrl) continue
            const sb64 = await fetchImageUrlToPngBase64(stripUrl, {
              colorGrade: bakeGrade,
            })
            if (!sb64) continue
            const outRel = `characters/${slug}/actions/${act}/${dir}_strip.png`
            files.push({ relativePath: outRel, encoding: 'base64', content: sb64 })
            const dims = await readImageDimensionsFromBase64Png(sb64)
            exportedStrips.push({
              action: act,
              direction: dir,
              relPath: outRel,
              cols: Math.max(1, ref.cols || ref.frameCount || 1),
              rows: Math.max(1, ref.rows || 1),
              frameCount: Math.max(1, ref.frameCount || 1),
              frameWidth: Math.max(1, Math.round(dims.width / Math.max(1, ref.cols || ref.frameCount || 1))),
              frameHeight: Math.max(1, Math.round(dims.height / Math.max(1, ref.rows || 1))),
              fps,
            })
          }
        }

        if (exportedStrips.length > 0 && selection.targetEngine !== 'unity_phaser') {
          files.push({
            relativePath: `characters/${slug}/${slug}_spriteframes.tres`,
            encoding: 'utf8',
            content: buildGodot4CharacterStripsTres({ strips: exportedStrips }),
          })
        }

        const charWm = resolveWorldMetrics(
          stylePack,
          fullView.processConfig.outputMode !== 'hd_smooth'
        )
        const charHeightScale = fullView.config.heightScale ?? 1.0
        const charTargetSize = fullView.processConfig.targetSize || fullView.config.spriteSize
        files.push({
          relativePath: `characters/${slug}/character_export.json`,
          encoding: 'utf8',
          content: `${JSON.stringify(
            {
              id: fullView.id,
              name: fullView.name,
              stylePackId: fullView.config.stylePackId ?? null,
              spriteSize: charTargetSize,
              scaleClass: fullView.config.scaleClass || 'standard',
              heightScale: charHeightScale,
              canonicalBodyPx: computeCanonicalBodyPx(charTargetSize, charWm, charHeightScale),
              actionCanvasScales: fullView.config.actionCanvasScales ?? {},
              masterFile: `characters/${slug}/master.png`,
              anchors: exportedAnchors,
              actions: exportedStrips,
              modularRecipe: fullView.config.modularRecipe ?? null,
              palette: fullView.bible?.colorPalette ?? [],
            },
            null,
            2
          )}\n`,
        })
      }

      exportedCharCount++
    }
  }

  // 3. Modular Base Bodies, Equipment Parts, Saved Composites Lookbook & 2D Paper-Doll Socket Rig
  let exportedBodyCount = 0
  let exportedPartCount = 0
  let exportedCompositeCount = 0
  const compositesList = params.modularComposites || []
  if (
    selection.includeModularRig &&
    (params.modularBodies.length > 0 || params.modularParts.length > 0 || compositesList.length > 0)
  ) {
    params.onProgress?.('正在打包 2D 模块化换装体模、装备散件、融合留档与骨架场景…')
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

    const lookbookMeta: Array<Record<string, unknown>> = []
    for (const comp of compositesList) {
      if (!comp.imageUrl) continue
      const slug = slugifySegment(comp.name, comp.id)
      const b64 = await fetchImageUrlToPngBase64(comp.imageUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      const rel = `modular/composites/${slug}.png`
      files.push({ relativePath: rel, encoding: 'base64', content: b64 })
      lookbookMeta.push({
        id: comp.id,
        name: comp.name,
        mode: comp.mode,
        file: rel,
        stylePackId: comp.stylePackId,
        recipe: comp.recipe,
        linkedProjectId: comp.linkedProjectId ?? null,
        audit: comp.audit ?? null,
        updatedAt: comp.updatedAt,
      })
      exportedCompositeCount++
    }
    if (lookbookMeta.length > 0) {
      files.push({
        relativePath: 'modular/composites_lookbook.json',
        encoding: 'utf8',
        content: `${JSON.stringify(lookbookMeta, null, 2)}\n`,
      })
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
  let addedRelightShaders = false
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
      if (scene.relightMaps?.normalUrl) {
        const b64 = await fetchImageUrlToPngBase64(scene.relightMaps.normalUrl)
        if (b64) {
          files.push({
            relativePath: `scenes/${slug}/relight/normals.png`,
            encoding: 'base64',
            content: b64,
          })
        }
      }
      if (scene.relightMaps?.depthMetalUrl) {
        const b64 = await fetchImageUrlToPngBase64(scene.relightMaps.depthMetalUrl)
        if (b64) {
          files.push({
            relativePath: `scenes/${slug}/relight/depth_metal.png`,
            encoding: 'base64',
            content: b64,
          })
        }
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
      if (!addedRelightShaders && (scene.relightMaps?.normalUrl || scene.relightMaps?.depthMetalUrl)) {
        addedRelightShaders = true
        if (selection.targetEngine !== 'unity_phaser') {
          files.push({
            relativePath: 'shaders/pixelforge_relight2d.gdshader',
            encoding: 'utf8',
            content: buildGodot4Relight2DShader(),
          })
        }
        if (selection.targetEngine !== 'godot4') {
          files.push({
            relativePath: 'shaders/PixelForgeRelight2D.shader',
            encoding: 'utf8',
            content: buildUnityUrpRelight2DShader(),
          })
        }
      }
      exportedSceneCount++
    }
  }

  // 5. Props & Icons (+ state variants + world prop scale manifest via immutable `/api/assets/prop/...` URLs)
  let exportedPropCount = 0
  if (selection.includeProps && params.props.length > 0) {
    params.onProgress?.(`正在打包 ${params.props.length} 个道具与图标资产…`)
    const bundleWm = resolveWorldMetrics(stylePack, stylePack?.fusion.artRoute === 'pixel')
    const stdBodyPx = computeCanonicalBodyPx(
      stylePack?.techSpecs.defaultSpriteSize ?? (stylePack?.fusion.artRoute === 'pixel' ? 96 : 256),
      bundleWm,
      1.0
    )
    const worldPropMetrics: Array<{
      id: string
      name: string
      file: string
      worldHeightRatio: number
      targetWorldHeightPx: number
    }> = []
    for (const rawProp of params.props) {
      // Hydrate latest immutable asset & variant URLs via tRPC when snapshot lacks them
      const prop =
        !rawProp.imageUrl && activeGameId
          ? ((await trpcClient.prop.get
              .query({ gameId: activeGameId, id: rawProp.id })
              .catch(() => null)) ?? rawProp)
          : rawProp
      if (!prop.imageUrl) continue
      const slug = slugifySegment(prop.name, prop.id)
      const folder = prop.category === 'world_prop' ? 'props/world' : 'props/icons'
      const b64 = await fetchImageUrlToPngBase64(prop.imageUrl, { colorGrade: bakeGrade })
      if (!b64) continue
      const relPath = `${folder}/${slug}.png`
      files.push({ relativePath: relPath, encoding: 'base64', content: b64 })
      if (prop.category === 'world_prop') {
        const ratio = prop.worldHeightRatio ?? 0.55
        worldPropMetrics.push({
          id: prop.id,
          name: prop.name,
          file: relPath,
          worldHeightRatio: ratio,
          targetWorldHeightPx: Math.round(stdBodyPx * ratio),
        })
      }
      for (const v of prop.variants || []) {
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
    if (worldPropMetrics.length > 0) {
      files.push({
        relativePath: 'props/world_props_metrics.json',
        encoding: 'utf8',
        content: `${JSON.stringify(
          {
            standardHeroBodyPx: stdBodyPx,
            tileUnitPx: bundleWm.tileUnitPx,
            props: worldPropMetrics,
          },
          null,
          2
        )}\n`,
      })
    }
  }

  // 6. UI 9-Slice Components (+ 4-state buttons + SVG + Godot StyleBoxTexture .tres + Unity Manifest via `/api/assets/ui/...`)
  let exportedUiCount = 0
  if (selection.includeUi && params.uiAssets.length > 0) {
    params.onProgress?.(`正在打包 ${params.uiAssets.length} 个九宫格 UI 组件与引擎主题…`)
    const unityEntries: Parameters<typeof buildUnityNineSliceManifest>[0] = []
    for (const rawAsset of params.uiAssets) {
      const asset =
        !rawAsset.imageUrl && activeGameId
          ? ((await trpcClient.ui.get
              .query({ gameId: activeGameId, id: rawAsset.id })
              .catch(() => null)) ?? rawAsset)
          : rawAsset
      if (!asset.imageUrl) continue
      try {
        const cropped = await getCroppedUiCanvas(asset.imageUrl, 1024, asset.isPixelStyle)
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
      modularComposites: exportedCompositeCount,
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

const SINGLE_FILE_UPLOAD_THRESHOLD_BYTES = 750_000
const BATCH_JSON_BUDGET_BYTES = 1_100_000

interface SyncExportWireFile {
  relativePath: string
  encoding: 'base64' | 'utf8'
  content?: string
  uploadId?: string
}

function base64ToBlob(b64: string, mimeType = 'application/octet-stream'): Blob {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

export function resolveBundleUploadContentType(
  relativePath: string,
  encoding: 'base64' | 'utf8'
): string {
  const lower = relativePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.json')) return 'application/json'
  if (
    lower.endsWith('.cube') ||
    lower.endsWith('.tres') ||
    lower.endsWith('.tscn') ||
    lower.endsWith('.gdshader') ||
    lower.endsWith('.shader') ||
    lower.endsWith('.css') ||
    lower.endsWith('.txt')
  ) {
    return 'text/plain;charset=utf-8'
  }
  return encoding === 'utf8' ? 'text/plain;charset=utf-8' : 'application/octet-stream'
}

/**
 * Sync an arbitrary number of bundle files to disk via `trpcClient.bundle.syncExport`
 * while staying strictly below the 2MB Express JSON body cap:
 * - Files larger than ~750KB are uploaded as raw binaries to `/api/uploads` and referenced by `uploadId`
 * - Remaining inline payloads are sent in sequential <= 1.1MB JSON batches.
 */
export async function syncBundleFilesViaTrpc(params: {
  gameId: string
  targetDir: string
  createSubfolder: boolean
  subfolderSlug?: string
  files: SyncExportFilePayload[]
  onProgress?: (label: string) => void
}): Promise<SyncExportResult> {
  const { gameId, targetDir, createSubfolder, subfolderSlug, files, onProgress } = params
  if (files.length === 0) {
    throw new Error('没有可同步导出的文件。')
  }

  const wireFiles: SyncExportWireFile[] = []
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const payloadSize = f.content.length
    if (payloadSize > SINGLE_FILE_UPLOAD_THRESHOLD_BYTES) {
      onProgress?.(`正在上传大文件 (${i + 1}/${files.length})：${f.relativePath}`)
      const mimeType = resolveBundleUploadContentType(f.relativePath, f.encoding)
      const blob =
        f.encoding === 'base64'
          ? base64ToBlob(f.content, mimeType)
          : new Blob([f.content], { type: mimeType })
      const uploaded = await uploadFile(blob, { kind: 'game', gameId }, {
        filename: f.relativePath.split('/').pop() || 'asset.bin',
        contentType: mimeType,
      })
      wireFiles.push({
        relativePath: f.relativePath,
        encoding: f.encoding,
        uploadId: uploaded.uploadId,
      })
    } else {
      wireFiles.push({
        relativePath: f.relativePath,
        encoding: f.encoding,
        content: f.content,
      })
    }
  }

  // Group into JSON batches safely below Express 2MB limit
  const batches: SyncExportWireFile[][] = []
  let currentBatch: SyncExportWireFile[] = []
  let currentBytes = 0
  for (const wf of wireFiles) {
    const estSize = (wf.content?.length ?? 0) + wf.relativePath.length + 128
    if (currentBatch.length > 0 && currentBytes + estSize > BATCH_JSON_BUDGET_BYTES) {
      batches.push(currentBatch)
      currentBatch = []
      currentBytes = 0
    }
    currentBatch.push(wf)
    currentBytes += estSize
  }
  if (currentBatch.length > 0) {
    batches.push(currentBatch)
  }

  const allWritten: SyncExportResult['writtenFiles'] = []
  let outputDir = targetDir
  let syncedAt = new Date().toISOString()
  for (let b = 0; b < batches.length; b++) {
    onProgress?.(
      batches.length > 1
        ? `正在写入本地工程目录（批次 ${b + 1}/${batches.length}）…`
        : '正在写入本地工程目录…'
    )
    const res = await trpcClient.bundle.syncExport.mutate({
      gameId,
      targetDir,
      createSubfolder,
      subfolderSlug,
      files: batches[b],
    })
    outputDir = res.outputDir
    syncedAt = res.syncedAt
    allWritten.push(...res.writtenFiles)
  }

  return {
    ok: true,
    outputDir,
    writtenFiles: allWritten,
    syncedAt,
  }
}
