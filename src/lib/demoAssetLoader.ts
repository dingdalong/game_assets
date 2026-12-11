/**
 * Loads pre-generated real Gemini Nano Banana 2.1 showcase suites from `/demo/<suiteId>/`
 * into live PixelBuffers so users can immediately inspect, tweak pixel-engine sliders,
 * walk in the 8-direction WASD sandbox, and export Godot/Unity/ZIP bundles.
 */

import {
  DIRECTIONS_8,
  type CharacterBible,
  type CharacterConfig,
  type ChromaKeyColor,
  type Direction8,
  type PixelTier,
} from '@shared/types'
import { sliceGridBuffer, type PixelBuffer } from '@shared/pixelCore'
import { dataUrlToPixelBuffer } from './pixelEngine'

export interface RealDemoManifest {
  id: string
  tier: PixelTier
  title: string
  badge: string
  recommendedMaxColors: number
  generatedAt: string
  config: CharacterConfig
  bible: CharacterBible
  chromaHex: ChromaKeyColor
  masterInteractionId?: string
  files: {
    master: string
    turnaround?: string
    anchors: Partial<Record<Direction8, string>>
    walkStrips: Partial<
      Record<Direction8, { file: string; cols: number; rows: number; frameCount: number }>
    >
  }
  totalEstimatedCostUsd?: number
}

export interface LoadedDemoSuite {
  manifest: RealDemoManifest
  rawMasterBuf: PixelBuffer
  rawMasterDataUrl: string
  rawTurnaroundSheetUrl: string | null
  rawAnchors: Partial<Record<Direction8, PixelBuffer>>
  rawAnchorsDataUrl: Partial<Record<Direction8, string>>
  rawWalkFrames: Partial<Record<Direction8, PixelBuffer[]>>
}

const suiteCache = new Map<string, LoadedDemoSuite>()

export const REAL_AI_DEMO_IDS = new Set<string>(['hd-valkyrie', 'retro-knight'])

async function fetchImageAsDataUrl(url: string): Promise<string> {
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`加载演示资产失败: ${url} (${resp.status})`)
  const blob = await resp.blob()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(`解码图像失败: ${url}`))
    reader.readAsDataURL(blob)
  })
}

export async function loadRealAiDemoSuite(suiteId: string): Promise<LoadedDemoSuite | null> {
  if (!REAL_AI_DEMO_IDS.has(suiteId)) return null
  const cached = suiteCache.get(suiteId)
  if (cached) return cached

  const base = `/demo/${suiteId}`
  const manifestResp = await fetch(`${base}/manifest.json`)
  if (!manifestResp.ok) return null
  const manifest = (await manifestResp.json()) as RealDemoManifest

  // Fetch master & turnaround sheet in parallel
  const [rawMasterDataUrl, rawTurnaroundSheetUrl] = await Promise.all([
    fetchImageAsDataUrl(`${base}/${manifest.files.master}`),
    manifest.files.turnaround
      ? fetchImageAsDataUrl(`${base}/${manifest.files.turnaround}`).catch(() => null)
      : Promise.resolve(null),
  ])

  const rawMasterBuf = await dataUrlToPixelBuffer(rawMasterDataUrl)

  // Fetch anchors
  const rawAnchors: Partial<Record<Direction8, PixelBuffer>> = {}
  const rawAnchorsDataUrl: Partial<Record<Direction8, string>> = {}
  await Promise.all(
    DIRECTIONS_8.map(async (dir) => {
      const fname = manifest.files.anchors[dir]
      if (!fname) return
      const url = await fetchImageAsDataUrl(`${base}/${fname}`)
      rawAnchorsDataUrl[dir] = url
      rawAnchors[dir] = await dataUrlToPixelBuffer(url)
    })
  )

  // Fetch & slice walk strips
  const rawWalkFrames: Partial<Record<Direction8, PixelBuffer[]>> = {}
  await Promise.all(
    DIRECTIONS_8.map(async (dir) => {
      const entry = manifest.files.walkStrips[dir]
      if (!entry) return
      const stripUrl = await fetchImageAsDataUrl(`${base}/${entry.file}`)
      const stripBuf = await dataUrlToPixelBuffer(stripUrl)
      rawWalkFrames[dir] = sliceGridBuffer(stripBuf, entry.cols, entry.rows).slice(
        0,
        entry.frameCount
      )
    })
  )

  const loaded: LoadedDemoSuite = {
    manifest,
    rawMasterBuf,
    rawMasterDataUrl,
    rawTurnaroundSheetUrl,
    rawAnchors,
    rawAnchorsDataUrl,
    rawWalkFrames,
  }
  suiteCache.set(suiteId, loaded)
  return loaded
}
