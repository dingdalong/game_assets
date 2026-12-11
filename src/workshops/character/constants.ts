import {
  clampProcessConfigToCapabilities,
  normalizeStyleCapabilities,
  stylePackToLegacyCharacterStyle,
  type CharacterBible,
  type CharacterConfig,
  type PixelProcessConfig,
  type StylePack,
} from '@shared/types'
import { DEMO_PRESETS } from '@/lib/demoSprites'

export const DEFAULT_CHARACTER_CONFIG: CharacterConfig = {
  prompt: '',
  style: 'hd_2d',
  perspective: 'topdown_34',
  spriteSize: 96,
  directionMode: 'mirror_5',
  walkFrameCount: 8,
  walkEngine: 'video_omni',
  videoResolution: '720p',
  sourceRenderMode: 'native_pixel',
  useMultiViewVideoRef: true,
  useMotionTemplate: true,
  motionRenderStyle: 'openpose',
  referenceImageDataUrl: null,
  scaleClass: 'standard',
  heightScale: 1.0,
}

export const DEFAULT_CHARACTER_PROCESS_CONFIG: PixelProcessConfig = {
  outputMode: 'pixel',
  removeBackground: true,
  chromaHex: 'auto',
  chromaTolerance: 72,
  despillStrength: 65,
  matchAnchorColor: false,
  matchAnchorColorDirs: {},
  quantizeToGrid: true,
  targetSize: 96,
  sampleMethod: 'majority',
  lockGlobalPalette: true,
  maxColors: 48,
  alignFeetBaseline: true,
  verticalAlignMode: 'auto',
  footMarginPx: 2,
  addOutline: false,
  outlineColor: '#1A1528',
}

export function createEmptyBible(name = ''): CharacterBible {
  return {
    name,
    englishPrompt: '',
    silhouetteSummary: '',
    colorPalette: [],
    outfitDetails: '',
    accessoriesAndWeapons: '',
    proportionsNote: '',
    isAsymmetrical: false,
    recommendedChromaHex: '#00FF00',
    negativeConstraints: 'floor shadow, blurry anti-aliasing, gradient bg, text labels',
  }
}

export function buildCharacterDefaultsForStylePack(pack: StylePack | null): {
  config: CharacterConfig
  processConfig: PixelProcessConfig
} {
  if (!pack) {
    return {
      config: { ...DEFAULT_CHARACTER_CONFIG },
      processConfig: { ...DEFAULT_CHARACTER_PROCESS_CONFIG },
    }
  }
  const caps = normalizeStyleCapabilities(
    pack.fusion.artRoute,
    pack.capabilities,
    pack.techSpecs.defaultSpriteSize
  )
  const isPixel = pack.fusion.artRoute === 'pixel'
  const targetSize = pack.techSpecs.defaultSpriteSize
  const baseProcess: PixelProcessConfig = {
    ...DEFAULT_CHARACTER_PROCESS_CONFIG,
    outputMode: isPixel ? 'pixel' : 'hd_smooth',
    quantizeToGrid: isPixel,
    lockGlobalPalette: isPixel,
    targetSize,
    footMarginPx: isPixel ? 2 : targetSize >= 256 ? 4 : 2,
    maxColors: isPixel ? Math.min(48, caps.maxPaletteColorsCap) : caps.maxPaletteColorsCap,
    addOutline: false,
  }
  return {
    config: {
      ...DEFAULT_CHARACTER_CONFIG,
      style: stylePackToLegacyCharacterStyle(pack),
      perspective: pack.techSpecs.perspective,
      spriteSize: targetSize,
      sourceRenderMode: pack.techSpecs.sourceRenderMode,
      stylePackId: pack.id,
      walkFrameCount: 8,
      walkEngine: 'video_omni',
    },
    processConfig: clampProcessConfigToCapabilities(baseProcess, caps, targetSize),
  }
}

export function buildDemoProcessConfig(presetId: string): PixelProcessConfig {
  const preset = DEMO_PRESETS.find((p) => p.id === presetId) ?? DEMO_PRESETS[0]
  return {
    ...DEFAULT_CHARACTER_PROCESS_CONFIG,
    outputMode: 'pixel',
    chromaHex: 'auto',
    targetSize: preset.recommendedSize,
    maxColors: preset.recommendedMaxColors,
    footMarginPx: 2,
    quantizeToGrid: true,
    lockGlobalPalette: true,
  }
}

export type PlaytestArenaTheme = 'meadow' | 'dungeon' | 'checker' | 'darkgrid'

const arenaTileUrlCache = new Map<PlaytestArenaTheme, string>()

/**
 * Generates a lightweight 128x128 seamless tile PNG Data URL for `PlayableCharacterCanvas`
 * so the ⑤ Playtest step reuses the unified renderer without maintaining a duplicate rAF loop.
 */
export function getArenaThemeTileUrl(theme: PlaytestArenaTheme): string {
  const cached = arenaTileUrlCache.get(theme)
  if (cached) return cached
  if (typeof document === 'undefined') return ''

  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  if (theme === 'meadow') {
    ctx.fillStyle = '#2d4c2b'
    ctx.fillRect(0, 0, size, size)
    const tile = 32
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        ctx.fillStyle = ((x / tile + y / tile) & 1) === 0 ? '#345832' : '#2e4f2c'
        ctx.fillRect(x, y, tile, tile)
        if ((x * 7 + y * 13) % 5 === 0) {
          ctx.fillStyle = '#477640'
          ctx.fillRect(x + 8, y + 10, 4, 4)
          ctx.fillRect(x + 12, y + 14, 4, 4)
        }
        if ((x * 11 + y * 3) % 17 === 0) {
          ctx.fillStyle = '#e8c468'
          ctx.fillRect(x + 20, y + 18, 4, 4)
        }
      }
    }
  } else if (theme === 'dungeon') {
    ctx.fillStyle = '#1b1d29'
    ctx.fillRect(0, 0, size, size)
    const tile = 32
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        ctx.fillStyle = ((x / tile + y / tile) & 1) === 0 ? '#232736' : '#1f2331'
        ctx.fillRect(x + 1, y + 1, tile - 2, tile - 2)
      }
    }
  } else if (theme === 'checker') {
    const tile = 16
    for (let y = 0; y < size; y += tile) {
      for (let x = 0; x < size; x += tile) {
        ctx.fillStyle = ((x / tile + y / tile) & 1) === 0 ? '#1e2432' : '#151a24'
        ctx.fillRect(x, y, tile, tile)
      }
    }
  } else {
    ctx.fillStyle = '#0b0f17'
    ctx.fillRect(0, 0, size, size)
    ctx.strokeStyle = 'rgba(34,211,238,0.14)'
    ctx.lineWidth = 1
    for (let i = 0; i <= size; i += 32) {
      ctx.beginPath()
      ctx.moveTo(i + 0.5, 0)
      ctx.lineTo(i + 0.5, size)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, i + 0.5)
      ctx.lineTo(size, i + 0.5)
      ctx.stroke()
    }
  }

  const url = canvas.toDataURL('image/png')
  arenaTileUrlCache.set(theme, url)
  return url
}
