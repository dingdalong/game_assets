import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegStatic from 'ffmpeg-static'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyStyleTagOverrides,
  computeStyleTagOverrides,
  DEFAULT_STYLE_TECH_SPECS,
  type StylePack,
  type StyleTag,
} from '../../../shared/types.js'
import { createStylePackStore } from '../../storage/stylePackStore.js'
import {
  buildStyleGrammarPromptBlock,
  selectStyleTagsForCategory,
} from '../promptBlocks.js'
import {
  mergeExcludedContentTags,
  mergeExtractedTagsPreservingLocked,
} from '../styleDirector.js'
import {
  cosineSimilarity,
  cosineToScore100,
  createCsdSimilarityService,
  CSD_INPUT_SIZE,
  float16BitsToFloat32,
  float32ToFloat16Bits,
  getCsdModelStatus,
  preprocessRgbaForCsd,
  scoreImageAgainstReferences,
} from '../styleSimilarity.js'
import { compactReferencePngBase64 } from '../templateRenderer.js'

const execFileAsync = promisify(execFile)
const tmpDirs: string[] = []

function makeTmpDir(prefix = 'pixelforge-style-v2-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function makeSolidPng(
  width: number,
  height: number,
  rgba: [number, number, number, number]
): Buffer {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0]
    png.data[i + 1] = rgba[1]
    png.data[i + 2] = rgba[2]
    png.data[i + 3] = rgba[3]
  }
  return PNG.sync.write(png)
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Style Lab v2 tag prompt compilation, overrides, and incremental merge', () => {
  const baseTags: StyleTag[] = [
    {
      id: 't_med',
      dimension: 'medium',
      label: 'HD-2D 高精像素',
      promptEn: '32-bit HD-2D RPG pixel art',
      strength: 'dominant',
      locked: true,
      source: 'preset',
    },
    {
      id: 't_portrait_only',
      dimension: 'texture',
      label: '精细手绘发丝',
      promptEn: 'delicate painterly anime hair strands for high-res portraits',
      strength: 'notable',
      locked: false,
      source: 'user',
      categories: ['portrait'],
    },
    {
      id: 't_avoid',
      dimension: 'avoid',
      label: '不要 3D 塑料感',
      promptEn: 'no 3D glossy plastic shading',
      strength: 'dominant',
      locked: false,
      source: 'preset',
    },
  ]

  it('compiles dual-route pixel + hd_illustration portraits without pixel-grid lock while locking pixel sprites', () => {
    const dualPack: Pick<StylePack, 'techSpecs' | 'tags' | 'excludedContentTags'> = {
      techSpecs: {
        ...DEFAULT_STYLE_TECH_SPECS,
        artRoute: 'pixel',
        portraitRoute: 'hd_illustration',
        sourceRenderMode: 'native_pixel',
        defaultSpriteSize: 96,
        tileUnitPx: 32,
      },
      tags: baseTags,
      excludedContentTags: ['银色双马尾', '绯红围巾'],
    }

    // Category filtering excludes portrait-only tag from scene, includes it for portrait
    const sceneSel = selectStyleTagsForCategory(baseTags, 'scene')
    expect([...sceneSel.globalTags, ...sceneSel.categoryTags].map((t) => t.id)).not.toContain(
      't_portrait_only'
    )
    const portraitSel = selectStyleTagsForCategory(baseTags, 'portrait')
    expect(portraitSel.categoryTags.map((t) => t.id)).toContain('t_portrait_only')

    // In-game character enforces pixel grid lock and excludes portrait-only tag
    const charPrompt = buildStyleGrammarPromptBlock(dualPack, 'character')
    expect(charPrompt).toContain('Pixel Fidelity Lock')
    expect(charPrompt).toContain('no 3D glossy plastic shading')
    expect(charPrompt).toContain('ANTI-COPY CONTENT FIREWALL')
    expect(charPrompt).toContain('银色双马尾, 绯红围巾')
    expect(charPrompt).not.toContain('delicate painterly anime hair strands')

    // Portrait disables pixel-grid lock under dual-route hd_illustration and includes portrait-only tag
    const portraitPrompt = buildStyleGrammarPromptBlock(dualPack, 'portrait')
    expect(portraitPrompt).toContain('delicate painterly anime hair strands')
    expect(portraitPrompt).toContain('High-Res Portrait Dual-Route Lock')
    expect(portraitPrompt).not.toContain('Pixel Fidelity Lock')
  })

  it('round-trips StyleTagOverrides (added / updated / removedIds) cleanly', () => {
    const modified: StyleTag[] = [
      { ...baseTags[0], strength: 'notable' },
      {
        id: 't_new_mood',
        dimension: 'mood',
        label: '暗黑地牢',
        promptEn: 'brooding dark dungeon atmosphere',
        strength: 'dominant',
        locked: false,
        source: 'user',
      },
    ]

    const diff = computeStyleTagOverrides(baseTags, modified)
    expect(diff?.removedIds).toEqual(['t_portrait_only', 't_avoid'])
    expect(diff?.updated).toEqual({ t_med: { strength: 'notable' } })
    expect(diff?.added?.map((t) => t.id)).toEqual(['t_new_mood'])

    const reconstructed = applyStyleTagOverrides(baseTags, diff)
    expect(reconstructed).toEqual(modified)
  })

  it('mergeExtractedTagsPreservingLocked preserves locked tags verbatim during incremental extract', () => {
    const existing: StyleTag[] = [
      {
        id: 'lock_med',
        dimension: 'medium',
        label: '赛璐璐手绘',
        promptEn: 'crisp hand-drawn cel-shaded anime art',
        strength: 'dominant',
        locked: true,
        source: 'user',
      },
      {
        id: 'unlock_color',
        dimension: 'color',
        label: '高饱和鲜艳',
        promptEn: 'vibrant saturated palette',
        strength: 'notable',
        locked: false,
        source: 'extracted',
      },
    ]

    const incoming: StyleTag[] = [
      {
        id: 'ai_med_dup',
        dimension: 'medium',
        label: '赛璐璐手绘',
        promptEn: 'AI tried to overwrite this',
        strength: 'subtle',
        locked: false,
        source: 'extracted',
      },
      {
        id: 'ai_scene_color',
        dimension: 'color',
        label: '青灰低饱和场景色',
        promptEn: 'muted blue-grey receding environment colors',
        strength: 'notable',
        locked: false,
        source: 'extracted',
        categories: ['scene'],
      },
    ]

    const merged = mergeExtractedTagsPreservingLocked(existing, incoming, true)
    const keptLocked = merged.find((t) => t.id === 'lock_med')
    expect(keptLocked).toEqual(existing[0])
    expect(merged.some((t) => t.id === 'ai_med_dup')).toBe(false)
    expect(merged.some((t) => t.label === '青灰低饱和场景色')).toBe(true)
  })

  it('incremental merge updates unlocked tags by ID, honors removedTagIds, and never drops locked tags', () => {
    const existing: StyleTag[] = [
      {
        id: 'lock_med',
        dimension: 'medium',
        label: '厚涂手绘',
        promptEn: 'painterly hand-painted illustration',
        strength: 'dominant',
        locked: true,
        source: 'user',
      },
      {
        id: 'unlock_thick_line',
        dimension: 'linework',
        label: '粗深色外描边',
        promptEn: 'thick dark ink outlines',
        strength: 'dominant',
        locked: false,
        source: 'extracted',
      },
      {
        id: 'unlock_prop',
        dimension: 'proportion',
        label: '4头身比例',
        promptEn: '4-head-tall proportions',
        strength: 'notable',
        locked: false,
        source: 'extracted',
      },
    ]

    const incoming: StyleTag[] = [
      {
        id: 'tag_line_lineless',
        dimension: 'linework',
        label: '无描边纯色块',
        promptEn: 'lineless flat color shapes',
        strength: 'dominant',
        locked: false,
        source: 'extracted',
      },
      {
        id: 'unlock_prop',
        dimension: 'proportion',
        label: '5头身修长比例',
        promptEn: '5-head-tall sleek proportions',
        strength: 'dominant',
        locked: false,
        source: 'extracted',
      },
    ]

    const merged = mergeExtractedTagsPreservingLocked(existing, incoming, true, [
      'unlock_thick_line',
      'lock_med', // attempting to delete a locked tag must be ignored
    ])

    expect(merged.find((t) => t.id === 'lock_med')?.label).toBe('厚涂手绘')
    expect(merged.some((t) => t.id === 'unlock_thick_line')).toBe(false)
    expect(merged.some((t) => t.label === '无描边纯色块')).toBe(true)
    const propTags = merged.filter((t) => t.dimension === 'proportion')
    expect(propTags).toHaveLength(1)
    expect(propTags[0].label).toBe('5头身修长比例')
  })

  it('mergeExcludedContentTags prioritizes new terms over old ones and drops removed synonyms', () => {
    const existing = [
      '品红纯色背景',
      '洋红色纯色背景',
      ...Array.from({ length: 22 }, (_, i) => `旧主体词_${i + 1}`),
    ]
    const incoming = ['银色双马尾', '机械义臂', '翡翠披风', '冰晶法杖']
    const merged = mergeExcludedContentTags(existing, incoming, {
      preserveExisting: true,
      removedTerms: ['洋红色纯色背景'],
      maxItems: 24,
    })

    expect(merged).toHaveLength(24)
    expect(merged.slice(0, 4)).toEqual(incoming)
    expect(merged).not.toContain('洋红色纯色背景')
    expect(merged).toContain('品红纯色背景')
  })
})

describe('Non-PNG reference compaction & category-specific downstream anchor routing', () => {
  it('compacts oversized PNG and JPEG reference images to <= maxSide', async () => {
    const tmp = makeTmpDir()
    const largePng = makeSolidPng(900, 600, [40, 120, 200, 255])
    const compactedPng = await compactReferencePngBase64(
      largePng.toString('base64'),
      'image/png',
      512,
      { preferWebp: false }
    )
    const parsedPng = PNG.sync.read(Buffer.from(compactedPng.data, 'base64'))
    expect(Math.max(parsedPng.width, parsedPng.height)).toBeLessThanOrEqual(512)

    if (ffmpegStatic) {
      const pngPath = path.join(tmp, 'src.png')
      const jpgPath = path.join(tmp, 'src.jpg')
      fs.writeFileSync(pngPath, largePng)
      await execFileAsync(ffmpegStatic, ['-y', '-i', pngPath, '-q:v', '4', jpgPath], {
        timeout: 15_000,
      })
      const jpgBuf = fs.readFileSync(jpgPath)
      const compactedJpg = await compactReferencePngBase64(
        jpgBuf.toString('base64'),
        'image/jpeg',
        384,
        { preferWebp: false }
      )
      expect(compactedJpg.mime_type).toBe('image/png')
      const parsedFromJpg = PNG.sync.read(Buffer.from(compactedJpg.data, 'base64'))
      expect(Math.max(parsedFromJpg.width, parsedFromJpg.height)).toBeLessThanOrEqual(384)
    }
  })

  it('resolves category-specific downstream anchors (icon_item / prop_item / ui_frame) with neutral_char fallback & active-version switching', () => {
    const tmp = makeTmpDir()
    const styleStore = createStylePackStore(path.join(tmp, 'styles'), { seedStarters: false })
    const pack = styleStore.createStylePack({ name: '锚点路由测试风格' })

    const neutralPng = makeSolidPng(8, 8, [255, 0, 0, 255])
    const propPngV1 = makeSolidPng(8, 8, [0, 255, 0, 255])
    const propPngV2 = makeSolidPng(8, 8, [0, 180, 90, 255])
    const iconPng = makeSolidPng(8, 8, [0, 0, 255, 255])
    const uiPng = makeSolidPng(8, 8, [255, 255, 0, 255])

    styleStore.saveBenchmarkVersion(pack.id, {
      slot: 'neutral_char',
      pngBuffer: neutralPng,
      labelZh: '中立小人',
      prompt: 'neutral',
    })

    const pickAnchor = (slot: 'ui_frame' | 'prop_item' | 'icon_item') =>
      styleStore.readStyleAnchorDataUrl(pack.id, slot) ??
      styleStore.readStyleAnchorDataUrl(pack.id, 'neutral_char')

    // Without ui_frame yet, falls back cleanly to neutral_char
    expect(pickAnchor('ui_frame')).toBe(`data:image/png;base64,${neutralPng.toString('base64')}`)

    // Save category-specific anchors -> each downstream workshop gets its exact slot!
    const propV1 = styleStore.saveBenchmarkVersion(pack.id, {
      slot: 'prop_item',
      pngBuffer: propPngV1,
      labelZh: '场景道具 v1',
      prompt: 'prop v1',
    })
    const propV2 = styleStore.saveBenchmarkVersion(pack.id, {
      slot: 'prop_item',
      pngBuffer: propPngV2,
      labelZh: '场景道具 v2',
      prompt: 'prop v2',
    })
    styleStore.saveBenchmarkVersion(pack.id, {
      slot: 'icon_item',
      pngBuffer: iconPng,
      labelZh: '图标',
      prompt: 'icon',
    })
    styleStore.saveBenchmarkVersion(pack.id, {
      slot: 'ui_frame',
      pngBuffer: uiPng,
      labelZh: 'UI 边框',
      prompt: 'ui',
    })

    // Latest active version (v2) is immediately returned as downstream anchor (Option A)
    expect(pickAnchor('prop_item')).toBe(`data:image/png;base64,${propPngV2.toString('base64')}`)
    expect(pickAnchor('icon_item')).toBe(`data:image/png;base64,${iconPng.toString('base64')}`)
    expect(pickAnchor('ui_frame')).toBe(`data:image/png;base64,${uiPng.toString('base64')}`)

    // Switching active version back to v1 immediately switches the downstream anchor!
    expect(propV2.version.id).not.toBe(propV1.version.id)
    styleStore.activateVersion(pack.id, propV1.version.id)
    expect(pickAnchor('prop_item')).toBe(`data:image/png;base64,${propPngV1.toString('base64')}`)
  })
})

describe('CSD styleSimilarity preprocessing, float16 conversion, and status/error handling', () => {
  it('encodes & decodes IEEE-754 float16 accurately and clamps cosine similarity to 0..100', () => {
    for (const v of [0, 1, -1, 0.5, -1.7922626, 2.145897]) {
      const roundTrip = float16BitsToFloat32(float32ToFloat16Bits(v))
      expect(Math.abs(roundTrip - v)).toBeLessThan(0.01)
    }
    expect(cosineSimilarity([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 5)
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 5)
    expect(cosineToScore100(1)).toBe(100)
    expect(cosineToScore100(0.846)).toBe(85)
    expect(cosineToScore100(-0.3)).toBe(0)
  })

  it('composites alpha onto neutral gray 128 and pads non-square aspect ratios without cropping', () => {
    // 20x10 wide red rectangle -> should sit centered vertically inside 224x224 with gray top/bottom bars
    const w = 20
    const h = 10
    const rgba = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = 255
      rgba[i * 4 + 1] = 0
      rgba[i * 4 + 2] = 0
      rgba[i * 4 + 3] = 255
    }

    const chw = preprocessRgbaForCsd(rgba, w, h, { isPixel: true })
    expect(chw.length).toBe(3 * CSD_INPUT_SIZE * CSD_INPUT_SIZE)

    const plane = CSD_INPUT_SIZE * CSD_INPUT_SIZE
    // Top row (y=0, x=112) must be neutral gray padding (128/255 normalized by CLIP mean/std)
    const expectedGrayR = (128 / 255 - 0.48145466) / 0.26862954
    const expectedRedR = (1.0 - 0.48145466) / 0.26862954
    expect(chw[0 * CSD_INPUT_SIZE + 112]).toBeCloseTo(expectedGrayR, 3)
    // Center pixel (y=112, x=112) must be pure red content (NOT cropped)
    expect(chw[112 * CSD_INPUT_SIZE + 112]).toBeCloseTo(expectedRedR, 3)
    // Green channel at center is 0 normalized
    const expectedRedG = (0.0 - 0.4578275) / 0.26130258
    expect(chw[plane + 112 * CSD_INPUT_SIZE + 112]).toBeCloseTo(expectedRedG, 3)

    // Transparent image composites cleanly onto neutral gray 128
    const transparentRgba = new Uint8Array(4 * 4 * 4) // all zeros
    const tChw = preprocessRgbaForCsd(transparentRgba, 4, 4, { isPixel: false })
    expect(tChw[0]).toBeCloseTo(expectedGrayR, 3)
  })

  it('distinguishes disabled, no_category_refs, and explicit failure when enabled & broken', async () => {
    const sampleBuf = makeSolidPng(16, 16, [120, 80, 200, 255])

    // 1. Disabled -> returns disabled without calling embedder
    const disabledRes = await scoreImageAgainstReferences({
      candidateBuffer: sampleBuf,
      referenceBuffers: [{ buffer: sampleBuf, hintExt: '.png' }],
      enabled: false,
    })
    expect(disabledRes.status).toBe('disabled')
    expect(disabledRes.score).toBeNull()

    // 2. Enabled with no same-category refs -> returns no_category_refs
    const noRefRes = await scoreImageAgainstReferences({
      candidateBuffer: sampleBuf,
      referenceBuffers: [],
      enabled: true,
    })
    expect(noRefRes.status).toBe('no_category_refs')
    expect(noRefRes.score).toBeNull()

    // 3. Enabled when embedder throws -> returns explicit failed status with error message (never silent!)
    const failedRes = await scoreImageAgainstReferences({
      candidateBuffer: sampleBuf,
      referenceBuffers: [{ buffer: sampleBuf, hintExt: '.png' }],
      enabled: true,
      computeEmbedding: async () => {
        throw new Error('CSD model file missing at .cache/models/csd_clip_model.onnx')
      },
    })
    expect(failedRes.status).toBe('failed')
    expect(failedRes.score).toBeNull()
    expect(failedRes.error).toContain('csd_clip_model.onnx')

    // 4. Isolated non-existent model path via factory injection reports state 'not_downloaded'
    const tmp = makeTmpDir()
    const isolated = createCsdSimilarityService({
      modelPath: path.join(tmp, 'missing.onnx'),
      embeddingCachePath: path.join(tmp, 'cache.json'),
    })
    expect(isolated.getModelStatus().state).toBe('not_downloaded')
    await isolated.dispose()
  })

  it('aborts stalled CSD model downloads cleanly after streamIdleTimeoutMs and marks state failed', async () => {
    const tmp = makeTmpDir()
    const modelPath = path.join(tmp, 'stalled.onnx')
    let abortedByTimeout = false

    const stalledFetch: typeof fetch = async (_input, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]))
          init?.signal?.addEventListener('abort', () => {
            abortedByTimeout = true
            try {
              controller.error(new Error('stream aborted'))
            } catch {
              // Ignore already closed stream
            }
          })
        },
      })
      return new Response(body, {
        status: 200,
        headers: { 'content-length': '1024' },
      })
    }

    const svc = createCsdSimilarityService({
      modelPath,
      embeddingCachePath: path.join(tmp, 'cache.json'),
      modelUrl: 'https://example.test/csd.onnx',
      minValidModelBytes: 10,
      streamIdleTimeoutMs: 120,
      fetchImpl: stalledFetch,
    })

    await expect(svc.ensureModelDownloaded()).rejects.toThrow(/超时/)
    expect(abortedByTimeout).toBe(true)
    expect(svc.getModelStatus().state).toBe('failed')
    expect(fs.existsSync(modelPath)).toBe(false)
    expect(fs.readdirSync(tmp).filter((f) => f.endsWith('.part'))).toHaveLength(0)
    await svc.dispose()
  })

  it('computes real ONNX CSD similarity when local model is present (cos(A,A) = 100)', async () => {
    const status = getCsdModelStatus()
    if (status.state !== 'ready') return

    const tmp = makeTmpDir()
    const isolated = createCsdSimilarityService({
      modelPath: status.modelPath,
      embeddingCachePath: path.join(tmp, 'csd-embeddings-test.json'),
    })

    const imgA = makeSolidPng(64, 64, [45, 130, 190, 255])
    const res = await isolated.scoreImageAgainstReferences({
      candidateBuffer: imgA,
      referenceBuffers: [{ buffer: imgA, hintExt: '.png' }],
      isPixel: false,
      enabled: true,
    })
    expect(res.status).toBe('scored')
    expect(res.score).toBe(100)
    expect(res.refCount).toBe(1)
    await isolated.dispose()
  }, 30_000)
})
