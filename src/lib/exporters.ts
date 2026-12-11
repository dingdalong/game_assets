/**
 * Engine-ready exporters for PixelForge Studio:
 * - Lossless RGBA Master Sprite Sheet PNG (8 directions x N walk frames)
 * - TexturePacker / Unity / Phaser 3 / PixiJS JSON Atlas
 * - Godot 4 `.tres` SpriteFrames resource (walk_s..walk_se + idle_s..idle_se)
 * - Transparent Animated GIF per direction (via `gifenc`)
 * - Complete Asset Bundle ZIP (via `jszip`)
 */

import JSZip from 'jszip'
import { GIFEncoder, quantize, applyPalette } from 'gifenc'
import {
  DIRECTIONS_8,
  type ActionType,
  type CharacterBible,
  type Direction8,
  type SyncExportFilePayload,
  type SyncExportPreset,
} from '@shared/types'
import { cleanFringeBleed, composeSpriteSheet, type PixelBuffer } from '@shared/pixelCore'
import { pixelBufferToCanvas } from './pixelEngine'

export function slugifyName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || 'pixel_character'
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('PNG 编码失败'))
    }, 'image/png')
  })
}

export async function pixelBufferToPngBlob(
  buf: PixelBuffer,
  options?: { cleanFringe?: boolean }
): Promise<Blob> {
  const prepared = options?.cleanFringe ? cleanFringeBleed(buf) : buf
  return canvasToPngBlob(pixelBufferToCanvas(prepared))
}

export function triggerDownloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Build Unity / Phaser / PixiJS / TexturePacker compatible Atlas JSON */
export function buildAtlasJson(params: {
  characterName: string
  sheetFilename: string
  frameSize: number
  frameCount: number
  fps: number
  actionType?: ActionType
}): Record<string, unknown> {
  const {
    characterName,
    sheetFilename,
    frameSize,
    frameCount,
    fps,
    actionType = 'walk',
  } = params
  const frames: Record<string, unknown> = {}
  const animations: Record<string, string[]> = {}

  DIRECTIONS_8.forEach((dir, rowIdx) => {
    const dirKey = dir.toLowerCase()
    const animKeys: string[] = []
    for (let colIdx = 0; colIdx < frameCount; colIdx++) {
      const key = `${dirKey}_${actionType}_${String(colIdx).padStart(2, '0')}`
      animKeys.push(key)
      frames[key] = {
        frame: {
          x: colIdx * frameSize,
          y: rowIdx * frameSize,
          w: frameSize,
          h: frameSize,
        },
        rotated: false,
        trimmed: false,
        spriteSourceSize: { x: 0, y: 0, w: frameSize, h: frameSize },
        sourceSize: { w: frameSize, h: frameSize },
        pivot: { x: 0.5, y: 0.92 },
      }
    }
    animations[`${actionType}_${dirKey}`] = animKeys
    animations[`idle_${dirKey}`] = [animKeys[1] || animKeys[0]]
  })

  return {
    frames,
    animations,
    meta: {
      app: 'PixelForge Studio (Gemini Omni + Nano Banana 3)',
      version: '2.0',
      character: characterName,
      action: actionType,
      image: sheetFilename,
      format: 'RGBA8888',
      size: { w: frameCount * frameSize, h: DIRECTIONS_8.length * frameSize },
      scale: '1',
      fps,
      directions: [...DIRECTIONS_8],
    },
  }
}

export interface MultiActionSheetSpec {
  actionType: ActionType
  sheetFilename: string
  frameSize: number
  frameCount: number
  fps: number
  /** Whether the animation loops in Godot (defaults to true for locomotion/idle, false for oneshot) */
  loop?: boolean
}

/**
 * Build a ready-to-import Godot 4 `SpriteFrames` `.tres` file referencing one or more 8xN action sheets.
 * Drop the `.png` sheet(s) and `.tres` in the same Godot folder and attach directly to AnimatedSprite2D!
 */
export function buildGodot4SpriteFramesTres(params: {
  sheetFilename: string
  frameSize: number
  frameCount: number
  fps: number
  actionType?: ActionType
  loop?: boolean
  extraActions?: MultiActionSheetSpec[]
}): string {
  const {
    sheetFilename,
    frameSize,
    frameCount,
    fps,
    actionType = 'walk',
    loop = true,
    extraActions = [],
  } = params

  const sheets: MultiActionSheetSpec[] = [
    { actionType, sheetFilename, frameSize, frameCount, fps, loop },
    ...extraActions.filter((a) => a.actionType !== actionType),
  ]
  const hasExplicitIdle = sheets.some((s) => s.actionType === 'idle')

  const extResources: string[] = []
  const subResources: string[] = []
  const animBlocks: string[] = []
  let loadSteps = 1

  sheets.forEach((sheet, sIdx) => {
    const extId = `${sIdx + 1}_${sheet.actionType}`
    extResources.push(
      `[ext_resource type="Texture2D" path="res://${sheet.sheetFilename}" id="${extId}"]`
    )
    loadSteps++

    const atlasIds: Record<Direction8, string[]> = {} as Record<Direction8, string[]>
    DIRECTIONS_8.forEach((dir, rowIdx) => {
      atlasIds[dir] = []
      for (let colIdx = 0; colIdx < sheet.frameCount; colIdx++) {
        const id = `AtlasTexture_${sheet.actionType}_${dir.toLowerCase()}_${colIdx}`
        atlasIds[dir].push(id)
        subResources.push(
          `[sub_resource type="AtlasTexture" id="${id}"]\natlas = ExtResource("${extId}")\nregion = Rect2(${colIdx * sheet.frameSize}, ${rowIdx * sheet.frameSize}, ${sheet.frameSize}, ${sheet.frameSize})`
        )
        loadSteps++
      }
    })

    const shouldLoop = sheet.loop ?? true
    for (const dir of DIRECTIONS_8) {
      const dirKey = dir.toLowerCase()
      const animFrames = atlasIds[dir]
        .map((id) => `{\n"duration": 1.0,\n"texture": SubResource("${id}")\n}`)
        .join(', ')

      animBlocks.push(
        `{\n"frames": [${animFrames}],\n"loop": ${shouldLoop ? 'true' : 'false'},\n"name": &"${sheet.actionType}_${dirKey}",\n"speed": ${sheet.fps.toFixed(1)}\n}`
      )

      // Emit fallback single-frame idle_<dir> only when user hasn't explicitly generated an `idle` sheet
      if (sIdx === 0 && !hasExplicitIdle) {
        const idleId = atlasIds[dir][1] || atlasIds[dir][0]
        animBlocks.push(
          `{\n"frames": [{\n"duration": 1.0,\n"texture": SubResource("${idleId}")\n}],\n"loop": true,\n"name": &"idle_${dirKey}",\n"speed": 4.0\n}`
        )
      }
    }
  })

  return `[gd_resource type="SpriteFrames" load_steps=${loadSteps} format=3]

${extResources.join('\n')}

${subResources.join('\n\n')}

[resource]
animations = [${animBlocks.join(', ')}]
`
}

/**
 * Encode an array of equal-size PixelBuffers into a crisp transparent animated GIF Blob.
 */
export function encodeAnimatedGifBlob(
  frames: PixelBuffer[],
  fps: number,
  displayScale = 4
): Blob {
  if (frames.length === 0) throw new Error('没有可导出的动画帧')
  const sw = frames[0].width
  const sh = frames[0].height
  const w = sw * displayScale
  const h = sh * displayScale
  const delayMs = Math.max(20, Math.round(1000 / Math.max(1, fps)))

  const gif = GIFEncoder()

  // Build shared RGBA buffer across frames so transparency index stays stable
  for (const frame of frames) {
    const scaled = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
      const sy = Math.floor(y / displayScale)
      for (let x = 0; x < w; x++) {
        const sx = Math.floor(x / displayScale)
        const sp = (sy * sw + sx) * 4
        const dp = (y * w + x) * 4
        const a = frame.data[sp + 3]
        if (a < 128) {
          scaled[dp] = 0
          scaled[dp + 1] = 0
          scaled[dp + 2] = 0
          scaled[dp + 3] = 0
        } else {
          scaled[dp] = frame.data[sp]
          scaled[dp + 1] = frame.data[sp + 1]
          scaled[dp + 2] = frame.data[sp + 2]
          scaled[dp + 3] = 255
        }
      }
    }

    const palette = quantize(scaled, 256, { format: 'rgba4444', oneBitAlpha: true })
    const index = applyPalette(scaled, palette, 'rgba4444')
    let transparentIndex = -1
    for (let i = 0; i < palette.length; i++) {
      if (palette[i].length >= 4 && palette[i][3] === 0) {
        transparentIndex = i
        break
      }
    }

    gif.writeFrame(index, w, h, {
      palette,
      delay: delayMs,
      transparent: transparentIndex >= 0,
      transparentIndex: transparentIndex >= 0 ? transparentIndex : 0,
      dispose: 2,
    })
  }

  gif.finish()
  const bytes = gif.bytes()
  return new Blob([new Uint8Array(bytes)], { type: 'image/gif' })
}

export interface ExportActionPayload {
  actionType: ActionType
  masterSheet: PixelBuffer
  framesByDir: Record<Direction8, PixelBuffer[]>
  /** Optional per-action square cell size (supports 1.5x/2x expanded attack sheets alongside 1x walk/idle) */
  frameSize?: number
  frameCount: number
  fps: number
  loop?: boolean
}

/** Package complete game-ready bundle (supporting single or multi-action sets) into a single ZIP file */
export async function exportFullAssetBundleZip(params: {
  characterName: string
  bible: CharacterBible | null
  masterSheet: PixelBuffer
  framesByDir: Record<Direction8, PixelBuffer[]>
  frameSize: number
  frameCount: number
  fps: number
  actionType?: ActionType
  loop?: boolean
  extraActions?: ExportActionPayload[]
}): Promise<Blob> {
  const {
    characterName,
    bible,
    masterSheet,
    framesByDir,
    frameSize,
    frameCount,
    fps,
    actionType = 'walk',
    loop = true,
    extraActions = [],
  } = params
  const slug = slugifyName(characterName)

  const allActions: ExportActionPayload[] = [
    { actionType, masterSheet, framesByDir, frameSize, frameCount, fps, loop },
    ...extraActions.filter((a) => a.actionType !== actionType),
  ]
  const multiAction = allActions.length > 1

  const zip = new JSZip()

  const sheetSpecs: MultiActionSheetSpec[] = []
  for (const act of allActions) {
    const actFrameSize = act.frameSize ?? act.framesByDir.S?.[0]?.width ?? frameSize
    const sheetFilename = multiAction
      ? `${slug}_${act.actionType}_8dir_${actFrameSize}px.png`
      : `${slug}_8dir_${actFrameSize}px.png`
    sheetSpecs.push({
      actionType: act.actionType,
      sheetFilename,
      frameSize: actFrameSize,
      frameCount: act.frameCount,
      fps: act.fps,
      loop: act.loop ?? true,
    })

    // 1. Master Sprite Sheet PNG per action (composed lazily if caller passed an empty placeholder!)
    const sheetBuf =
      act.masterSheet.width > 0 && act.masterSheet.height > 0
        ? act.masterSheet
        : composeSpriteSheet(DIRECTIONS_8.map((d) => act.framesByDir[d] || []))
    zip.file(sheetFilename, await pixelBufferToPngBlob(sheetBuf))

    // 2. Atlas JSON per action (Unity / Phaser / PixiJS)
    const atlas = buildAtlasJson({
      characterName,
      sheetFilename,
      frameSize: actFrameSize,
      frameCount: act.frameCount,
      fps: act.fps,
      actionType: act.actionType,
    })
    const atlasName = multiAction ? `${slug}_${act.actionType}_atlas.json` : `${slug}_atlas.json`
    zip.file(atlasName, JSON.stringify(atlas, null, 2))
  }

  // 3. Unified Godot 4 SpriteFrames `.tres` covering all generated actions!
  const [primarySpec, ...otherSpecs] = sheetSpecs
  const tres = buildGodot4SpriteFramesTres({
    sheetFilename: primarySpec.sheetFilename,
    frameSize: primarySpec.frameSize,
    frameCount: primarySpec.frameCount,
    fps: primarySpec.fps,
    actionType: primarySpec.actionType,
    loop: primarySpec.loop,
    extraActions: otherSpecs,
  })
  zip.file(`${slug}_godot4.tres`, tres)

  // 4. Character Bible metadata
  if (bible) {
    zip.file(`${slug}_bible.json`, JSON.stringify(bible, null, 2))
  }

  // 5. Individual PNG frames + Per-direction transparent GIFs per action
  const framesFolder = zip.folder('frames')
  const gifsFolder = zip.folder('gifs')

  for (const act of allActions) {
    const actFramesFolder = multiAction ? framesFolder?.folder(act.actionType) : framesFolder
    for (const dir of DIRECTIONS_8) {
      const dirFrames = act.framesByDir[dir] || []
      const dirFolder = actFramesFolder?.folder(dir.toLowerCase())
      for (let i = 0; i < dirFrames.length; i++) {
        const pngBlob = await pixelBufferToPngBlob(dirFrames[i])
        dirFolder?.file(
          `${slug}_${act.actionType}_${dir.toLowerCase()}_${String(i + 1).padStart(2, '0')}.png`,
          pngBlob
        )
      }
      if (dirFrames.length > 0) {
        const gifScale = frameSize >= 256 ? 1 : frameSize >= 128 ? 2 : 4
        const gifBlob = encodeAnimatedGifBlob(dirFrames, act.fps, gifScale)
        gifsFolder?.file(`${slug}_${act.actionType}_${dir.toLowerCase()}.gif`, gifBlob)
      }
    }
  }

  return zip.generateAsync({ type: 'blob' })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/**
 * Build the flat list of lossless PNG / Godot .tres / Unity Atlas JSON / optional frames & GIF files
 * ready for one-click direct disk sync into a local game engine project directory.
 */
export async function buildSyncExportFiles(params: {
  characterName: string
  bible: CharacterBible | null
  masterSheet: PixelBuffer
  framesByDir: Record<Direction8, PixelBuffer[]>
  frameSize: number
  frameCount: number
  fps: number
  actionType?: ActionType
  loop?: boolean
  extraActions?: ExportActionPayload[]
  preset: SyncExportPreset
}): Promise<{ slug: string; files: SyncExportFilePayload[] }> {
  const {
    characterName,
    bible,
    masterSheet,
    framesByDir,
    frameSize,
    frameCount,
    fps,
    actionType = 'walk',
    loop = true,
    extraActions = [],
    preset,
  } = params

  const slug = slugifyName(characterName)
  const allActions: ExportActionPayload[] = [
    { actionType, masterSheet, framesByDir, frameSize, frameCount, fps, loop },
    ...extraActions.filter((a) => a.actionType !== actionType),
  ]
  const files: SyncExportFilePayload[] = []
  const sheetSpecs: MultiActionSheetSpec[] = []

  for (const act of allActions) {
    const actFrameSize = act.frameSize ?? act.framesByDir.S?.[0]?.width ?? frameSize
    const sheetFilename = `${slug}_${act.actionType}_8dir_${actFrameSize}px.png`
    sheetSpecs.push({
      actionType: act.actionType,
      sheetFilename,
      frameSize: actFrameSize,
      frameCount: act.frameCount,
      fps: act.fps,
      loop: act.loop ?? true,
    })

    const sheetBuf =
      act.masterSheet.width > 0 && act.masterSheet.height > 0
        ? act.masterSheet
        : composeSpriteSheet(DIRECTIONS_8.map((d) => act.framesByDir[d] || []))
    const pngBlob = await pixelBufferToPngBlob(sheetBuf)
    files.push({
      relativePath: sheetFilename,
      encoding: 'base64',
      content: await blobToBase64(pngBlob),
    })

    if (preset === 'unity_phaser' || preset === 'all') {
      const atlas = buildAtlasJson({
        characterName,
        sheetFilename,
        frameSize: actFrameSize,
        frameCount: act.frameCount,
        fps: act.fps,
        actionType: act.actionType,
      })
      files.push({
        relativePath: `${slug}_${act.actionType}_atlas.json`,
        encoding: 'utf8',
        content: `${JSON.stringify(atlas, null, 2)}\n`,
      })
    }
  }

  if (preset === 'godot4' || preset === 'all') {
    const [primarySpec, ...otherSpecs] = sheetSpecs
    const tres = buildGodot4SpriteFramesTres({
      sheetFilename: primarySpec.sheetFilename,
      frameSize: primarySpec.frameSize,
      frameCount: primarySpec.frameCount,
      fps: primarySpec.fps,
      actionType: primarySpec.actionType,
      loop: primarySpec.loop,
      extraActions: otherSpecs,
    })
    files.push({
      relativePath: `${slug}_godot4.tres`,
      encoding: 'utf8',
      content: tres,
    })
  }

  if (bible) {
    files.push({
      relativePath: `${slug}_bible.json`,
      encoding: 'utf8',
      content: `${JSON.stringify(bible, null, 2)}\n`,
    })
  }

  if (preset === 'all') {
    for (const act of allActions) {
      for (const dir of DIRECTIONS_8) {
        const dirFrames = act.framesByDir[dir] || []
        for (let i = 0; i < dirFrames.length; i++) {
          const frameBlob = await pixelBufferToPngBlob(dirFrames[i])
          files.push({
            relativePath: `frames/${act.actionType}/${dir.toLowerCase()}/${slug}_${act.actionType}_${dir.toLowerCase()}_${String(i + 1).padStart(2, '0')}.png`,
            encoding: 'base64',
            content: await blobToBase64(frameBlob),
          })
        }
        if (dirFrames.length > 0) {
          const gifScale = frameSize >= 256 ? 1 : frameSize >= 128 ? 2 : 4
          const gifBlob = encodeAnimatedGifBlob(dirFrames, act.fps, gifScale)
          files.push({
            relativePath: `gifs/${slug}_${act.actionType}_${dir.toLowerCase()}.gif`,
            encoding: 'base64',
            content: await blobToBase64(gifBlob),
          })
        }
      }
    }
  }

  return { slug, files }
}
