/**
 * Generates real AI-created 8-direction pixel character demo suites using PixelForge's
 * live Google Gemini pipeline (gemini-4-hydrogen + gemini-nano-banana-3) and saves
 * the assets under `public/demo/<suiteId>/`.
 *
 * Usage:
 *   npx tsx scripts/generateDemoSuites.ts --suite hd-valkyrie --step all
 *   npx tsx scripts/generateDemoSuites.ts --suite retro-knight --step all
 */

import fs from 'node:fs'
import path from 'node:path'
import '../server/config.js'
import { getModelSettings } from '../server/config.js'
import { buildCharacterBible, syncBibleFromBackImage } from '../server/services/characterDirector.js'
import {
  generateActionStrip,
  generateMasterConcept,
  generateSingleDirectionAnchor,
  planAnchorWaves,
} from '../server/services/spriteGenerator.js'
import { parseDataUrl, runGeminiBatch, testGeminiConnection } from '../server/services/geminiClient.js'
import type {
  CharacterBible,
  CharacterConfig,
  ChromaKeyColor,
  Direction8,
  ModelSettings,
  PixelTier,
} from '../shared/types.js'

interface SuiteSpec {
  id: string
  tier: PixelTier
  title: string
  badge: string
  recommendedMaxColors: number
  config: CharacterConfig
  preferredChroma?: ChromaKeyColor
}

const SUITES: Record<string, SuiteSpec> = {
  'hd-valkyrie': {
    id: 'hd-valkyrie',
    tier: 'hd',
    title: '圣焰女武神',
    badge: 'HD-2D · 96px · 8帧 · Omni视频',
    recommendedMaxColors: 48,
    config: {
      prompt:
        'HD-2D 高精像素风女武神圣骑士，银白色雕纹轻甲带鎏金肩甲与高光反光，多层绯红飘逸战披，飘动金色高马尾长发，手持发光蓝晶圣枪，Octopath Traveler / Sea of Stars 级 96x96 细腻像素艺术',
      style: 'hd_2d',
      perspective: 'topdown_34',
      spriteSize: 96,
      directionMode: 'mirror_5',
      walkFrameCount: 8,
      walkEngine: 'video_omni',
    },
  },
  'retro-knight': {
    id: 'retro-knight',
    tier: 'retro',
    title: '苍穹游侠骑士',
    badge: '复古 · 32px · 4帧',
    recommendedMaxColors: 16,
    config: {
      prompt:
        '经典 16-bit SNES RPG 复古像素风年轻游侠骑士，2.5头身 Q 版比例，银蓝轻甲、绯红短披风、金色刺猬短发、棕色皮靴、腰挂短剑，简洁鲜明 32x32 经典怀旧像素画风',
      style: 'snes_16bit',
      perspective: 'rpg_classic',
      spriteSize: 32,
      directionMode: 'mirror_5',
      walkFrameCount: 4,
    },
  },
}

interface DemoManifest {
  id: string
  tier: PixelTier
  title: string
  badge: string
  recommendedMaxColors: number
  generatedAt: string
  models: ModelSettings
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  masterInteractionId: string
  files: {
    master: string
    turnaround: string
    anchors: Partial<Record<Direction8, string>>
    walkStrips: Partial<
      Record<Direction8, { file: string; cols: number; rows: number; frameCount: number }>
    >
  }
  totalEstimatedCostUsd: number
}

function saveDataUrlPng(dataUrl: string, outPath: string): void {
  const { data } = parseDataUrl(dataUrl)
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'))
}

function readPngAsDataUrl(filePath: string): string {
  const b64 = fs.readFileSync(filePath).toString('base64')
  return `data:image/png;base64,${b64}`
}

function parseArgs(): { suite: string; step: string; dirs?: Direction8[]; dir?: Direction8 } {
  const args = process.argv.slice(2)
  let suite = 'hd-valkyrie'
  let step = 'all'
  let dirs: Direction8[] | undefined
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--suite' && args[i + 1]) suite = args[++i]
    if (args[i] === '--step' && args[i + 1]) step = args[++i]
    if (args[i] === '--dir' && args[i + 1]) {
      dirs = args[++i]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as Direction8[]
    }
  }
  return { suite, step, dirs, dir: dirs?.[0] }
}

async function main() {
  const { suite: suiteKey, step, dirs: onlyDirs, dir: onlyDir } = parseArgs()

  if (step === 'test') {
    const settings = getModelSettings()
    const res = await testGeminiConnection(process.env.GEMINI_API_KEY || '', settings.textModel)
    console.log('Connection test OK:', res)
    return
  }

  const spec = SUITES[suiteKey]
  if (!spec) {
    throw new Error(`Unknown suite: ${suiteKey}. Available: ${Object.keys(SUITES).join(', ')}`)
  }

  const outDir = path.join(process.cwd(), 'public', 'demo', spec.id)
  fs.mkdirSync(outDir, { recursive: true })
  const manifestPath = path.join(outDir, 'manifest.json')

  const settings: ModelSettings = {
    ...getModelSettings(),
    imageModel: 'gemini-nano-banana-3',
    textModel: 'gemini-4-hydrogen',
    imageSize: '1K',
  }

  let manifest: DemoManifest | null = null
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as DemoManifest
  }

  let totalCost = manifest?.totalEstimatedCostUsd || 0

  // --- STEP 1: Character Bible + South Master ---
  if (step === 'master' || step === 'all' || !manifest) {
    console.log(`[${spec.id}] Step 1: Building Character Bible via ${settings.textModel}...`)
    const bible = await buildCharacterBible(spec.config, settings)
    console.log(`[${spec.id}] Bible ready: "${bible.name}", chroma=${bible.recommendedChromaHex}, palette=${bible.colorPalette.length} colors`)

    console.log(`[${spec.id}] Step 1B: Generating South Master via ${settings.imageModel} (${settings.imageSize})...`)
    const master = await generateMasterConcept(spec.config, bible, settings)
    saveDataUrlPng(master.imageDataUrl, path.join(outDir, 'master.png'))
    saveDataUrlPng(master.imageDataUrl, path.join(outDir, 'anchor_S.png'))
    totalCost += master.estimatedCostUsd

    manifest = {
      id: spec.id,
      tier: spec.tier,
      title: spec.title,
      badge: spec.badge,
      recommendedMaxColors: spec.recommendedMaxColors,
      generatedAt: new Date().toISOString(),
      models: settings,
      config: spec.config,
      bible: master.bible,
      chromaHex: master.chromaHex,
      masterInteractionId: master.interactionId,
      files: {
        master: 'master.png',
        turnaround: 'turnaround.png',
        anchors: { S: 'anchor_S.png' },
        walkStrips: {},
      },
      totalEstimatedCostUsd: Number(totalCost.toFixed(4)),
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')
    console.log(`[${spec.id}] Saved master.png ($${master.estimatedCostUsd.toFixed(4)})`)
  }

  // --- STEP 2: Multi-direction Anchors (Wave 1: N -> Wave 2: rest) ---
  if (step === 'anchors' || step === 'turnaround' || step === 'all') {
    if (!manifest) throw new Error('Manifest missing; run master first.')
    const masterDataUrl = readPngAsDataUrl(path.join(outDir, manifest.files.master))
    const plan = planAnchorWaves({ directionMode: manifest.config.directionMode })
    let workingBible = manifest.bible
    let backAnchorUrl: string | null = null

    console.log(
      `[${spec.id}] Step 2: Generating anchors via ${settings.imageModel} (wave1=${plan.wave1.join(',') || '-'}, wave2=${plan.wave2.join(',')})...`
    )
    for (const dir of plan.wave1) {
      const res = await generateSingleDirectionAnchor({
        masterDataUrl,
        direction: dir,
        config: manifest.config,
        bible: workingBible,
        chromaHex: manifest.chromaHex,
        settings,
      })
      const fname = `anchor_${dir}.png`
      saveDataUrlPng(res.imageDataUrl, path.join(outDir, fname))
      manifest.files.anchors[dir] = fname
      totalCost += res.estimatedCostUsd
      if (dir === 'N') {
        backAnchorUrl = res.imageDataUrl
        try {
          workingBible = await syncBibleFromBackImage(workingBible, res.imageDataUrl, settings)
        } catch {
          // non-fatal
        }
      }
    }

    const wave2 = await runGeminiBatch(plan.wave2, (dir) =>
      generateSingleDirectionAnchor({
        masterDataUrl,
        backAnchorDataUrl: backAnchorUrl,
        direction: dir,
        config: manifest!.config,
        bible: workingBible,
        chromaHex: manifest!.chromaHex,
        settings,
      })
    )
    for (const ok of wave2.succeeded) {
      const fname = `anchor_${ok.item}.png`
      saveDataUrlPng(ok.value.imageDataUrl, path.join(outDir, fname))
      manifest.files.anchors[ok.item] = fname
      totalCost += ok.value.estimatedCostUsd
    }

    manifest.bible = workingBible
    manifest.totalEstimatedCostUsd = Number(totalCost.toFixed(4))
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
    console.log(`[${spec.id}] Saved anchors (${plan.allowedDirections.join(', ')})`)
  }

  // --- STEP 2B: Regenerate Single Direction Anchor (1:1) ---
  if (step === 'anchor') {
    if (!manifest || !onlyDir) throw new Error('Pass --dir <Direction8> with --step anchor')
    const masterDataUrl = readPngAsDataUrl(path.join(outDir, manifest.files.master))
    console.log(`[${spec.id}] Step 2B: Regenerating single anchor ${onlyDir} (1:1)...`)
    const res = await generateSingleDirectionAnchor({
      masterDataUrl,
      direction: onlyDir,
      config: manifest.config,
      bible: manifest.bible,
      chromaHex: manifest.chromaHex,
      settings,
    })
    const fname = `anchor_${onlyDir}.png`
    saveDataUrlPng(res.imageDataUrl, path.join(outDir, fname))
    manifest.files.anchors[onlyDir] = fname
    totalCost += res.estimatedCostUsd
    manifest.totalEstimatedCostUsd = Number(totalCost.toFixed(4))
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')
    console.log(`[${spec.id}] Saved clean ${fname} ($${res.estimatedCostUsd.toFixed(4)})`)
  }

  // --- STEP 3: Per-direction Walk Strips ---
  if (step === 'walks' || step === 'all') {
    if (!manifest) throw new Error('Manifest missing; run master & turnaround first.')
    // Build target config with updated frame-count from spec; only commit to manifest once generation succeeds
    const walkConfig: CharacterConfig = {
      ...manifest.config,
      walkFrameCount: spec.config.walkFrameCount,
      walkEngine: spec.config.walkEngine,
    }
    const masterDataUrl = readPngAsDataUrl(path.join(outDir, manifest.files.master))
    const canonicalDirs: Direction8[] =
      onlyDirs && onlyDirs.length > 0 ? onlyDirs : ['S', 'SE', 'E', 'NE', 'N']

    const anchors: Partial<Record<Direction8, string>> = {}
    for (const d of canonicalDirs) {
      const f = manifest.files.anchors[d]
      anchors[d] = f && fs.existsSync(path.join(outDir, f))
        ? readPngAsDataUrl(path.join(outDir, f))
        : masterDataUrl
    }

    let savedCount = 0
    if (onlyDirs && onlyDirs.length === 1) {
      const singleDir = onlyDirs[0]
      console.log(`[${spec.id}] Step 3: Regenerating single action strip ${singleDir}...`)
      const res = await generateActionStrip({
        masterDataUrl,
        anchorDataUrl: anchors[singleDir] || masterDataUrl,
        referenceAnchors: anchors,
        direction: singleDir,
        actionType: 'walk',
        config: walkConfig,
        bible: manifest.bible,
        chromaHex: manifest.chromaHex,
        settings,
      })
      const fname = `walk_${singleDir}.png`
      saveDataUrlPng(res.stripDataUrl, path.join(outDir, fname))
      manifest.files.walkStrips[singleDir] = {
        file: fname,
        cols: res.cols,
        rows: res.rows,
        frameCount: res.frameCount,
      }
      totalCost += res.estimatedCostUsd
      savedCount = 1
    } else {
      console.log(
        `[${spec.id}] Step 3: Generating ${canonicalDirs.length} canonical action strips (${walkConfig.walkFrameCount} frames each) in parallel...`
      )
      const batch = await runGeminiBatch(canonicalDirs, (dir) =>
        generateActionStrip({
          masterDataUrl,
          anchorDataUrl: anchors[dir] || masterDataUrl,
          referenceAnchors: anchors,
          direction: dir,
          actionType: 'walk',
          config: walkConfig,
          bible: manifest!.bible,
          chromaHex: manifest!.chromaHex,
          settings,
        })
      )

      for (const ok of batch.succeeded) {
        const item = ok.value
        const fname = `walk_${item.direction}.png`
        saveDataUrlPng(item.stripDataUrl, path.join(outDir, fname))
        manifest.files.walkStrips[item.direction] = {
          file: fname,
          cols: item.cols,
          rows: item.rows,
          frameCount: item.frameCount,
        }
        totalCost += item.estimatedCostUsd
        savedCount += 1
        console.log(`[${spec.id}]   ✓ Saved ${fname} (${item.cols}x${item.rows})`)
      }
      if (batch.failed.length > 0) {
        console.error(`[${spec.id}]   ✗ Some action strips failed:`, batch.failed)
      }
    }

    if (savedCount === 0) {
      throw new Error(`[${spec.id}] Walk strip generation failed for all requested directions; manifest left untouched.`)
    }

    manifest.config.walkFrameCount = spec.config.walkFrameCount
    manifest.config.walkEngine = spec.config.walkEngine
    manifest.badge = spec.badge
    manifest.recommendedMaxColors = spec.recommendedMaxColors
    manifest.totalEstimatedCostUsd = Number(totalCost.toFixed(4))
    manifest.generatedAt = new Date().toISOString()
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
    console.log(`[${spec.id}] Complete! Total estimated cost: $${manifest.totalEstimatedCostUsd.toFixed(4)}`)
  }
}

main().catch((err) => {
  console.error('Generation failed:', err)
  process.exit(1)
})
