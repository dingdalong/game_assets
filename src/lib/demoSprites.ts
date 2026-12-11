/**
 * Two-Tier Procedural 8-Direction Pixel Art Showcase Generator for Demo Mode:
 *
 *   Tier A — Classic Retro Pixel Art (32x32, 4-frame walk, tight 12-16 color palette)
 *     1. 苍穹游侠骑士 (Azure Knight · Retro 32px)
 *     2. 星辉秘术师   (Arcane Mage · Retro 32px)
 *
 *   Tier B — High-Definition HD-2D Pixel Art (native 96x96 canvas, 6-frame smooth gait,
 *            multi-tone specular shading, selective colored outlines, articulated limbs,
 *            flowing animated hair/cloak & ornate glowing weapons)
 *     3. 圣焰女武神   (Solar Valkyrie · HD-2D 96px)
 *     4. 夜城赛博浪人 (Neo Cyber Ronin · HD 96px)
 */

import {
  DIRECTIONS_8,
  type CharacterBible,
  type ChromaKeyColor,
  type Direction8,
  type PixelArtStyle,
  type PixelTier,
  type SpriteSize,
  type WalkFrameCount,
} from '@shared/types'
import { createPixelBuffer, hexToRgb, type PixelBuffer } from '@shared/pixelCore'

export interface DemoPreset {
  id: string
  tier: PixelTier
  title: string
  badge: string
  /** True when backed by real pre-generated Gemini Nano Banana 2.1 showcase PNGs under public/demo/ */
  hasRealAiAssets?: boolean
  recommendedSize: SpriteSize
  recommendedFrames: WalkFrameCount
  recommendedMaxColors: number
  prompt: string
  style: PixelArtStyle
  bible: CharacterBible
  colors: {
    outline: string
    skin: string
    skinShade: string
    skinDeep: string
    skinHi: string
    hair: string
    hairShade: string
    hairHi: string
    armor: string
    armorShade: string
    armorDeep: string
    armorHi: string
    armorSpec: string
    cape: string
    capeShade: string
    capeHi: string
    boots: string
    bootsHi: string
    accent: string
    accentHi: string
    weapon: string
    weaponGlow: string
    eye: string
  }
  archetype: 'retro_knight' | 'retro_mage' | 'hd_valkyrie' | 'hd_ronin'
}

export const DEMO_PRESETS: DemoPreset[] = [
  // ======================== TIER B: HD-2D 96x96 ========================
  {
    id: 'hd-valkyrie',
    tier: 'hd',
    title: '圣焰女武神',
    badge: 'HD-2D · 96px · 8帧 · Omni视频',
    hasRealAiAssets: true,
    recommendedSize: 96,
    recommendedFrames: 8,
    recommendedMaxColors: 48,
    prompt:
      'HD-2D 高精像素风女武神圣骑士，银白色雕纹轻甲带鎏金肩甲与高光反光，多层绯红飘逸战披，飘动金色高马尾长发，手持发光金晶圣枪，96x96 细腻光影与流畅 8 帧步态',
    style: 'hd_2d',
    archetype: 'hd_valkyrie',
    bible: {
      name: '圣焰女武神',
      englishPrompt:
        'High-definition 96x96 HD-2D pixel art valkyrie paladin wearing gleaming silver-white sculpted breastplate with ornate gold trim pauldrons, layered flowing crimson battle mantle, long golden ponytail hair with specular highlights, dark armored greaves, holding a glowing golden-crystal halberd spear',
      silhouetteSummary:
        'Heroic 4-head HD-2D silhouette with winged gold hair circlet, layered crimson cape, sculpted pauldrons, and radiant crystal lance',
      colorPalette: [
        '#1A1528',
        '#FFF2E2',
        '#F2C6A0',
        '#C98E6B',
        '#FEF3C7',
        '#F59E0B',
        '#B45309',
        '#F8FAFC',
        '#CBD5E1',
        '#64748B',
        '#334155',
        '#EF4444',
        '#B91C1C',
        '#7F1D1D',
        '#38BDF8',
        '#E0F2FE',
      ],
      outfitDetails:
        'Sculpted silver-white chestplate with metallic specular band and gold trim; twin layered shoulder pauldrons; flowing split crimson cape draped across the back with gold clasp (clearly visible from N/NE/NW); white pleated waist tasset with gold hem; articulated slate-steel greaves and cuffed boots.',
      accessoriesAndWeapons:
        'Golden winged hair circlet; ornate silver-and-gold lance with glowing cyan-gold crystal blade held along right side',
      proportionsNote:
        'Detailed 3.8-head HD-2D heroic pixel art proportions optimized for 96x96 crisp pixels with multi-tone shading and selective colored outlines',
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: 'floor shadow, blurry anti-aliasing, gradient bg, text labels',
    },
    colors: {
      outline: '#1A1528',
      skin: '#F9D6B8',
      skinShade: '#DFA884',
      skinDeep: '#B3795A',
      skinHi: '#FFF0E0',
      hair: '#F59E0B',
      hairShade: '#B45309',
      hairHi: '#FEF08A',
      armor: '#CBD5E1',
      armorShade: '#64748B',
      armorDeep: '#334155',
      armorHi: '#F1F5F9',
      armorSpec: '#FFFFFF',
      cape: '#DC2626',
      capeShade: '#991B1B',
      capeHi: '#F87171',
      boots: '#3B2820',
      bootsHi: '#7C5340',
      accent: '#F59E0B',
      accentHi: '#FEF3C7',
      weapon: '#38BDF8',
      weaponGlow: '#E0F2FE',
      eye: '#0284C7',
    },
  },
  {
    id: 'hd-cyber-ronin',
    tier: 'hd',
    title: '夜城赛博浪人',
    badge: 'HD 霓虹 · 96px · 6帧',
    recommendedSize: 96,
    recommendedFrames: 6,
    recommendedMaxColors: 48,
    prompt:
      'HD 高精赛博朋克像素风浪人剑客，深曜石立领机能长风衣带青/洋红双色荧光电路线条，反光战术护目镜，银白层次碎发，金属义肢护臂，背负等离子武士刀，96x96 现代独立大作像素精度',
    style: 'cyberpunk_neon',
    archetype: 'hd_ronin',
    bible: {
      name: '夜城赛博浪人',
      englishPrompt:
        'High-definition 96x96 cyberpunk pixel art street ronin wearing sculpted charcoal-black high-collar techwear coat with glowing cyan circuit seams and crimson collar lining, reflective cyan tactical visor, layered silver-white spiky hair, chrome cybernetic right arm, plasma katana strapped diagonally across back',
      silhouetteSummary:
        'Sleek 4-head cyberpunk trenchcoat silhouette with glowing cyan visor, asymmetric scarf/collar, chrome prosthetic arm, and diagonal back katana',
      colorPalette: [
        '#090D16',
        '#F8FAFC',
        '#CBD5E1',
        '#94A3B8',
        '#475569',
        '#1E293B',
        '#0F172A',
        '#06B6D4',
        '#67E8F9',
        '#F43F5E',
        '#9F1239',
        '#F5D0B0',
        '#C79370',
      ],
      outfitDetails:
        'Layered matte-black high-collar techwear coat with glowing cyan trim seams, dark tactical belt with holster pouches, crimson inner collar lining, metallic chrome right forearm; diagonal black-and-cyan plasma katana sheath visible on back in N/NE/NW views.',
      accessoriesAndWeapons:
        'Glowing cyan tactical visor + diagonal plasma katana with luminous edge strapped on back',
      proportionsNote:
        'Sleek 4-head modern indie HD pixel art proportions for 96x96 canvas with sharp specular highlights',
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: 'floor shadow, outer bloom fog, gradient bg, text labels',
    },
    colors: {
      outline: '#090D16',
      skin: '#F5D0B0',
      skinShade: '#D19F7C',
      skinDeep: '#A67253',
      skinHi: '#FFE8D4',
      hair: '#CBD5E1',
      hairShade: '#64748B',
      hairHi: '#FFFFFF',
      armor: '#334155',
      armorShade: '#1E293B',
      armorDeep: '#0F172A',
      armorHi: '#64748B',
      armorSpec: '#94A3B8',
      cape: '#1E293B',
      capeShade: '#0F172A',
      capeHi: '#F43F5E',
      boots: '#111827',
      bootsHi: '#374151',
      accent: '#06B6D4',
      accentHi: '#A5F3FC',
      weapon: '#22D3EE',
      weaponGlow: '#ECFEFF',
      eye: '#22D3EE',
    },
  },

  // ======================== TIER A: RETRO 32x32 ========================
  {
    id: 'retro-knight',
    tier: 'retro',
    title: '苍穹游侠骑士',
    badge: '复古 16-bit · 48px · 4帧 · AI实测',
    hasRealAiAssets: true,
    recommendedSize: 48,
    recommendedFrames: 4,
    recommendedMaxColors: 24,
    prompt:
      '身穿银蓝轻甲、披着绯红短披风的复古像素风年轻游侠骑士，金色短发，腰挂长剑，经典 16-bit SNES 32x32 RPG 风格',
    style: 'snes_16bit',
    archetype: 'retro_knight',
    bible: {
      name: '苍穹游侠骑士',
      englishPrompt:
        'Classic 32x32 16-bit SNES RPG pixel art young ranger knight wearing silver-blue tunic armor, short crimson traveler cloak, golden spiky hair, brown leather boots, belt with steel sword',
      silhouetteSummary: 'Compact 2.5-head chibi JRPG knight with golden spiky hair and red short cloak',
      colorPalette: [
        '#14182E',
        '#F6D2B0',
        '#F5C443',
        '#3B82F6',
        '#1D4ED8',
        '#93C5FD',
        '#DC2626',
        '#991B1B',
        '#6B3E26',
        '#E2E8F0',
      ],
      outfitDetails:
        'Silver-blue chestplate over dark tunic; crimson half-cloak visible across the back in North/NE/NW views; golden hair with small crest; dark leather belt and brown cuffed boots.',
      accessoriesAndWeapons: 'Steel short sword worn along right hip with golden crossguard',
      proportionsNote: 'Classic 2.5-head compact retro JRPG proportion for 32x32 tile readability',
      isAsymmetrical: false,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: 'floor shadow, gradient bg, anti-aliasing, text labels',
    },
    colors: {
      outline: '#14182E',
      skin: '#F6D2B0',
      skinShade: '#D9A17A',
      skinDeep: '#A67252',
      skinHi: '#FFE9D2',
      hair: '#EAB308',
      hairShade: '#B45309',
      hairHi: '#FEF08A',
      armor: '#3B82F6',
      armorShade: '#1E40AF',
      armorDeep: '#1E3A8A',
      armorHi: '#93C5FD',
      armorSpec: '#EFF6FF',
      cape: '#DC2626',
      capeShade: '#991B1B',
      capeHi: '#F87171',
      boots: '#6B3E26',
      bootsHi: '#9A6344',
      accent: '#FACC15',
      accentHi: '#FEF9C3',
      weapon: '#CBD5E1',
      weaponGlow: '#FFFFFF',
      eye: '#0F172A',
    },
  },
  {
    id: 'retro-mage',
    tier: 'retro',
    title: '星辉秘术师',
    badge: '复古 · 32px · 4帧',
    recommendedSize: 32,
    recommendedFrames: 4,
    recommendedMaxColors: 16,
    prompt:
      '戴着深紫宽檐尖顶法师帽的复古像素风星辉魔法师，琥珀金饰法袍，手持发光水晶法杖，32x32 经典 JRPG 像素风',
    style: 'gba_modern',
    archetype: 'retro_mage',
    bible: {
      name: '星辉秘术师',
      englishPrompt:
        'Classic 32x32 GBA pixel art arcane mage wearing tall pointed indigo wizard hat with gold band, layered violet robes with amber trim, glowing cyan crystal staff, silver hair',
      silhouetteSummary: 'Iconic wide-brim pointed wizard hat + violet mage robe + star crystal staff',
      colorPalette: [
        '#130F26',
        '#4C1D95',
        '#7C3AED',
        '#A78BFA',
        '#F59E0B',
        '#FDE68A',
        '#38BDF8',
        '#F7D7BE',
      ],
      outfitDetails:
        'Wide-brim pointed violet hat with golden ribbon; flowing layered indigo robes; silver hair peeking from back under hat.',
      accessoriesAndWeapons: 'Wooden arcane staff topped with bright cyan star crystal',
      proportionsNote: 'Compact iconic retro JRPG mage silhouette readable at 32x32 pixels',
      isAsymmetrical: true,
      recommendedChromaHex: '#00FF00',
      negativeConstraints: 'floor shadow, floating particles far from body, gradient bg',
    },
    colors: {
      outline: '#130F26',
      skin: '#F7D7BE',
      skinShade: '#D4A588',
      skinDeep: '#A6785E',
      skinHi: '#FFF0E4',
      hair: '#CBD5E1',
      hairShade: '#94A3B8',
      hairHi: '#F8FAFC',
      armor: '#6D28D9',
      armorShade: '#4C1D95',
      armorDeep: '#2E1065',
      armorHi: '#A78BFA',
      armorSpec: '#EDE9FE',
      cape: '#5B21B6',
      capeShade: '#3B0764',
      capeHi: '#8B5CF6',
      boots: '#3F2718',
      bootsHi: '#6E4730',
      accent: '#F59E0B',
      accentHi: '#FDE68A',
      weapon: '#38BDF8',
      weaponGlow: '#E0F2FE',
      eye: '#FDE047',
    },
  },
]

// ============================================================================
// Pixel drawing primitives
// ============================================================================

function plot(buf: PixelBuffer, x: number, y: number, hex: string): void {
  const ix = Math.round(x)
  const iy = Math.round(y)
  if (ix < 0 || iy < 0 || ix >= buf.width || iy >= buf.height) return
  const { r, g, b } = hexToRgb(hex)
  const p = (iy * buf.width + ix) * 4
  buf.data[p] = r
  buf.data[p + 1] = g
  buf.data[p + 2] = b
  buf.data[p + 3] = 255
}

function rect(buf: PixelBuffer, x: number, y: number, w: number, h: number, hex: string): void {
  const x0 = Math.round(x)
  const y0 = Math.round(y)
  for (let dy = 0; dy < Math.round(h); dy++) {
    for (let dx = 0; dx < Math.round(w); dx++) {
      plot(buf, x0 + dx, y0 + dy, hex)
    }
  }
}

function fillEllipse(
  buf: PixelBuffer,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  hex: string
): void {
  const minX = Math.floor(cx - rx)
  const maxX = Math.ceil(cx + rx)
  const minY = Math.floor(cy - ry)
  const maxY = Math.ceil(cy + ry)
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const nx = (x - cx) / Math.max(0.5, rx)
      const ny = (y - cy) / Math.max(0.5, ry)
      if (nx * nx + ny * ny <= 1.0) {
        plot(buf, x, y, hex)
      }
    }
  }
}

/** Draw a sculpted capsule segment with directional highlight/shadow shading */
function drawShadedCapsule(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
  baseHex: string,
  shadeHex: string,
  hiHex?: string
): void {
  const steps = Math.max(Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5), 1)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const cx = x0 + (x1 - x0) * t
    const cy = y0 + (y1 - y0) * t
    fillEllipse(buf, cx, cy, radius, radius, shadeHex)
    fillEllipse(buf, cx - 0.6, cy - 0.6, Math.max(1, radius - 1.1), Math.max(1, radius - 1.1), baseHex)
    if (hiHex && radius >= 2.5) {
      plot(buf, cx - radius * 0.4, cy - radius * 0.3, hiHex)
    }
  }
}

/** Apply selective colored dark pixel outline (HD-2D sel-out) onto a sprite buffer */
function applySelectiveOutline(
  src: PixelBuffer,
  fallbackOutlineHex: string,
  bgHex?: ChromaKeyColor,
  useHueShiftedSelOut = true
): PixelBuffer {
  const w = src.width
  const h = src.height
  const out = createPixelBuffer(w, h)
  if (bgHex) rect(out, 0, 0, w, h, bgHex)
  const bgRgb = bgHex ? hexToRgb(bgHex) : null
  const fallback = hexToRgb(fallbackOutlineHex)

  const isBg = (x: number, y: number): boolean => {
    const p = (y * w + x) * 4
    if (src.data[p + 3] < 128) return true
    if (bgRgb && src.data[p] === bgRgb.r && src.data[p + 1] === bgRgb.g && src.data[p + 2] === bgRgb.b) {
      return true
    }
    return false
  }

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      if (!isBg(x, y)) {
        out.data[p] = src.data[p]
        out.data[p + 1] = src.data[p + 1]
        out.data[p + 2] = src.data[p + 2]
        out.data[p + 3] = 255
        continue
      }

      // Check 4-connected neighbors
      const nCoords: [number, number][] = []
      if (x > 0 && !isBg(x - 1, y)) nCoords.push([x - 1, y])
      if (x < w - 1 && !isBg(x + 1, y)) nCoords.push([x + 1, y])
      if (y > 0 && !isBg(x, y - 1)) nCoords.push([x, y - 1])
      if (y < h - 1 && !isBg(x, y + 1)) nCoords.push([x, y + 1])

      if (nCoords.length > 0) {
        if (useHueShiftedSelOut) {
          let sr = 0
          let sg = 0
          let sb = 0
          for (const [nx, ny] of nCoords) {
            const np = (ny * w + nx) * 4
            sr += src.data[np]
            sg += src.data[np + 1]
            sb += src.data[np + 2]
          }
          const cnt = nCoords.length
          // Deep cool-tinted selective outline (classic HD-2D look)
          out.data[p] = Math.round((sr / cnt) * 0.24 + fallback.r * 0.32)
          out.data[p + 1] = Math.round((sg / cnt) * 0.21 + fallback.g * 0.32)
          out.data[p + 2] = Math.round((sb / cnt) * 0.30 + fallback.b * 0.42)
          out.data[p + 3] = 255
        } else {
          out.data[p] = fallback.r
          out.data[p + 1] = fallback.g
          out.data[p + 2] = fallback.b
          out.data[p + 3] = 255
        }
      }
    }
  }
  return out
}

// ============================================================================
// TIER B RENDERER: Native 96x96 HD-2D Pixel Art Character
// ============================================================================

function drawHdSprite96(
  preset: DemoPreset,
  dir: Direction8,
  frameIdx: number,
  totalFrames: number,
  bgHex?: ChromaKeyColor
): PixelBuffer {
  const S = 96
  const buf = createPixelBuffer(S, S)
  if (bgHex) rect(buf, 0, 0, S, S, bgHex)
  const c = preset.colors

  // Smooth sinusoidal 6-frame / 4-frame gait cycle
  const phaseRad = (frameIdx / Math.max(1, totalFrames)) * Math.PI * 2
  const stride = Math.sin(phaseRad) // -1 .. +1
  const strideCos = Math.cos(phaseRad)
  const bob = Math.round(-Math.abs(Math.cos(phaseRad)) * 2.4) // Smooth vertical bounce

  const facingBack = dir === 'N' || dir === 'NE' || dir === 'NW'
  const facingSide = dir === 'E' || dir === 'W'
  const facingDiag = dir === 'SE' || dir === 'SW' || dir === 'NE' || dir === 'NW'
  const flipX = dir === 'W' || dir === 'SW' || dir === 'NW' ? -1 : 1

  const cx = 48
  const X = (lx: number) => (flipX === 1 ? cx + lx : cx - 1 - lx)
  const Y = (ly: number) => ly + bob
  const px = (lx: number, ly: number, hex: string) => plot(buf, X(lx), Y(ly), hex)
  const pr = (lx: number, ly: number, w: number, h: number, hex: string) => {
    for (let dy = 0; dy < Math.round(h); dy++) {
      for (let dx = 0; dx < Math.round(w); dx++) {
        px(lx + dx, ly + dy, hex)
      }
    }
  }
  const pe = (lx: number, ly: number, rx: number, ry: number, hex: string) => {
    fillEllipse(buf, X(lx), Y(ly), rx, ry, hex)
  }

  const isValkyrie = preset.archetype === 'hd_valkyrie'

  // --- 1. Flowing Cloak / Coat Back Layer (behind body when facing front/side) ---
  if (!facingBack) {
    const sway = Math.round(stride * 3.5)
    const cloakTopY = 39
    const cloakBotY = 74
    for (let y = cloakTopY; y <= cloakBotY; y++) {
      const t = (y - cloakTopY) / (cloakBotY - cloakTopY)
      const halfW = facingSide ? Math.round(5 + t * 9) : Math.round(11 + t * 8)
      const offsetX = facingSide ? -6 - Math.round(t * 7) + Math.round(sway * t) : Math.round(sway * t * 0.7)
      for (let dx = -halfW; dx <= halfW; dx++) {
        const fold = Math.sin((dx + sway * 0.6) * 0.45)
        const shade =
          t > 0.88 && isValkyrie
            ? c.accent
            : fold < -0.35
              ? c.capeShade
              : fold > 0.45 && t < 0.7
                ? c.capeHi
                : c.cape
        px(offsetX + dx, y, shade)
      }
    }
  }

  // --- 2. Back-mounted Katana (Cyber Ronin when facing front/side) ---
  if (!isValkyrie && !facingBack) {
    for (let i = 0; i < 18; i++) {
      const kx = facingSide ? -9 - i * 0.35 : 8 + i * 0.45
      const ky = 36 - i * 0.9
      px(kx, ky, c.armorDeep)
      px(kx + 1, ky, i % 3 === 0 ? c.accent : c.armorHi)
    }
  }

  // --- 3. Articulated Legs, Knee Guards & Cuffed Boots ---
  const hipY = 60
  const floorY = 89 - bob // Keep planted foot anchored on exact floor baseline!
  const drawLeg = (isLeft: boolean) => {
    const s = isLeft ? stride : -stride
    const lift = Math.max(0, isLeft ? -strideCos : strideCos) * 4.5
    const hipX = facingSide ? 0 : isLeft ? -5.5 : 5.5
    const strideX = facingSide ? s * 10.5 : facingDiag ? s * 5.5 : 0
    const strideY = facingSide ? 0 : facingDiag ? s * 2.5 : s * 3.8

    const footX = hipX + strideX
    const footY = Math.min(89 - bob, floorY - lift + strideY)
    const kneeX = (hipX + footX) / 2 + (facingSide ? 2.5 : 0)
    const kneeY = (hipY + footY) / 2 - lift * 0.35

    // Upper thigh
    drawShadedCapsule(buf, X(hipX), Y(hipY), X(kneeX), Y(kneeY), 3.6, c.armorDeep, c.outline, c.armorShade)
    // Lower greave
    drawShadedCapsule(buf, X(kneeX), Y(kneeY), X(footX), Y(footY - 4), 3.2, c.armorShade, c.armorDeep, c.armorHi)
    // Knee armor cap
    pe(kneeX, kneeY, 3.2, 2.5, c.armor)
    px(kneeX - 1, kneeY - 1, c.armorSpec)
    if (isValkyrie) px(kneeX, kneeY + 1, c.accent)

    // Boot + cuff + toe specular
    const bootW = facingSide ? 8 : 6
    const bootOff = facingSide ? -2 : -3
    pr(footX + bootOff, footY - 5, bootW, 5, c.boots)
    pr(footX + bootOff + 1, footY - 5, bootW - 2, 2, c.bootsHi)
    // Gold/cyan boot buckle
    pr(footX + bootOff + 1, footY - 3, 2, 1, c.accent)
    // Sole
    pr(footX + bootOff, footY, bootW, 2, c.outline)
  }

  // Paint far leg first, near leg second for depth ordering
  if (stride > 0) {
    drawLeg(false)
    drawLeg(true)
  } else {
    drawLeg(true)
    drawLeg(false)
  }

  // --- 4. Far Arm (behind torso in side view) ---
  const drawArm = (isLeft: boolean) => {
    const s = isLeft ? -stride : stride // Arms swing opposite to legs
    const shX = facingSide ? (isLeft ? -2 : 2) : isLeft ? -11 : 11
    const shY = 41
    const swingX = facingSide ? s * 9.5 : facingDiag ? s * 4.5 : 0
    const swingY = facingSide ? Math.abs(s) * -2 : s * 3.5

    const elbowX = shX + swingX * 0.45 + (facingSide ? 0 : isLeft ? -1.5 : 1.5)
    const elbowY = shY + 9 + swingY * 0.4
    const handX = shX + swingX + (facingSide ? 1 : isLeft ? -1 : 1)
    const handY = shY + 18 + swingY

    const isCyberRightArm = !isValkyrie && !isLeft
    const armBase = isCyberRightArm ? '#94A3B8' : c.armor
    const armShade = isCyberRightArm ? '#475569' : c.armorShade
    const armHi = isCyberRightArm ? '#E2E8F0' : c.armorHi

    drawShadedCapsule(buf, X(shX), Y(shY), X(elbowX), Y(elbowY), 3.1, armBase, armShade, armHi)
    drawShadedCapsule(buf, X(elbowX), Y(elbowY), X(handX), Y(handY), 2.8, armBase, armShade, c.armorSpec)
    if (isCyberRightArm) {
      px(elbowX, elbowY, c.accent)
      px(handX, handY - 3, c.accentHi)
    }
    // Gauntlet / gloved hand
    pe(handX, handY, 2.8, 2.8, isValkyrie ? c.armorHi : c.boots)
    px(handX, handY - 1, isValkyrie ? c.accent : c.accentHi)

    // Valkyrie Spear / Halberd held in right hand
    if (isValkyrie && !isLeft) {
      const tilt = facingSide ? 0.25 : 0.08
      for (let i = -24; i <= 26; i++) {
        const sx = handX + 3 + i * tilt
        const sy = handY + i * 0.92
        px(sx, sy, c.bootsHi)
        px(sx + 1, sy, c.boots)
      }
      // Ornate crystal spearhead at top
      const tipX = handX + 3 - 24 * tilt
      const tipY = handY - 23
      pe(tipX, tipY + 4, 3.2, 2.2, c.accent)
      pe(tipX, tipY + 3, 2, 1.2, c.accentHi)
      for (let j = 0; j < 11; j++) {
        const bw = Math.max(1, Math.round((1 - j / 11) * 3.5))
        pr(tipX - Math.floor(bw / 2), tipY - j, bw, 1, j < 4 ? c.weapon : c.weaponGlow)
      }
      px(tipX, tipY - 5, '#FFFFFF')
    }
  }

  if (facingSide) {
    drawArm(true)
  }

  // --- 5. Sculpted Armored Torso, Breastplate, Waist Belt & Tasset Skirt ---
  const torsoHalfW = facingSide ? 7 : facingDiag ? 9 : 11
  for (let y = 37; y <= 61; y++) {
    const t = (y - 37) / 24
    // Taper at waist (t ~ 0.65), flare slightly at hips/tasset
    const waistCurve = 1 - Math.sin(t * Math.PI) * 0.2 + (t > 0.7 ? (t - 0.7) * 0.55 : 0)
    const hw = Math.max(4, Math.round(torsoHalfW * waistCurve))
    for (let dx = -hw; dx <= hw; dx++) {
      const nx = dx / Math.max(1, hw)
      let col = c.armor
      if (nx > 0.45) col = c.armorDeep
      else if (nx > 0.15) col = c.armorShade
      else if (nx < -0.25 && t < 0.55) col = c.armorHi
      if (t < 0.35 && nx > -0.45 && nx < -0.1) col = c.armorSpec
      // Cyber neon vertical chest seams
      if (!isValkyrie && Math.abs(Math.abs(dx) - Math.max(2, Math.floor(hw * 0.55))) <= 0.5) {
        col = t < 0.6 ? c.accent : c.accentHi
      }
      px(dx, y, col)
    }
  }

  // Chest crest / Scarf / High Collar
  if (isValkyrie) {
    // Gold filigree V-trim on breastplate
    for (let i = -5; i <= 5; i++) {
      px(i, 42 + Math.abs(i) * 0.6, c.accent)
      if (Math.abs(i) <= 2) px(i, 43 + Math.abs(i) * 0.6, c.accentHi)
    }
    // Red neck scarf clasp
    pr(-4, 37, 8, 3, c.cape)
    pr(-2, 37, 4, 2, c.accent)
    // Pleated white & gold armored skirt tasset
    for (let y = 58; y <= 67; y++) {
      const hw = facingSide ? 7 : 10 + Math.floor((y - 58) * 0.35)
      for (let dx = -hw; dx <= hw; dx++) {
        const pleat = Math.abs(dx) % 4 === 0
        const col = y >= 65 ? c.accent : pleat ? c.armorShade : c.armorHi
        px(dx, y, col)
      }
    }
  } else {
    // Cyber Ronin high-tech collar with crimson inner glow + long coat hem
    pr(-torsoHalfW, 35, torsoHalfW * 2, 5, c.armorDeep)
    pr(-torsoHalfW + 2, 36, torsoHalfW * 2 - 4, 3, c.capeHi)
    pr(-torsoHalfW + 1, 35, torsoHalfW * 2 - 2, 1, c.accent)
    // Flared trenchcoat lower tails
    for (let y = 59; y <= 72; y++) {
      const t = (y - 59) / 13
      const hw = Math.round((facingSide ? 8 : 11) + t * 3)
      for (let dx = -hw; dx <= hw; dx++) {
        if (!facingSide && Math.abs(dx) <= 1 && y > 64) continue // Front coat split
        const isEdge = Math.abs(dx) >= hw - 1 || y === 72
        px(dx, y, isEdge ? c.accent : dx > 2 ? c.armorDeep : c.armorShade)
      }
    }
  }

  // Waist belt + ornate buckle
  pr(-torsoHalfW, 55, torsoHalfW * 2, 4, c.boots)
  pr(-torsoHalfW, 55, torsoHalfW * 2, 1, c.bootsHi)
  pr(-3, 55, 6, 4, c.accent)
  pr(-1, 56, 2, 2, c.accentHi)

  // Sculpted Shoulder Pauldrons
  const drawPauldron = (sx: number) => {
    pe(sx, 40, 5.5, 4.5, c.armorShade)
    pe(sx - 1, 39, 4.4, 3.3, c.armorHi)
    pe(sx - 1.5, 38, 2.2, 1.5, c.armorSpec)
    for (let dx = -4; dx <= 4; dx++) px(sx + dx, 43, c.accent)
  }
  if (!facingSide) {
    drawPauldron(-11)
    drawPauldron(11)
  } else {
    drawPauldron(1)
  }

  // Front/Near Arms
  if (facingSide) {
    drawArm(false)
  } else {
    drawArm(true)
    drawArm(false)
  }

  // --- 6. Back Cloak / Katana Overlay when facing North / NE / NW ---
  if (facingBack) {
    const sway = Math.round(stride * 4)
    if (isValkyrie) {
      for (let y = 39; y <= 76; y++) {
        const t = (y - 39) / 37
        const hw = Math.round((facingDiag ? 10 : 12) + t * 7)
        const off = Math.round(sway * t)
        for (let dx = -hw; dx <= hw; dx++) {
          const wave = Math.sin((dx + sway * 0.8) * 0.4)
          const col =
            y >= 73
              ? c.accent
              : y <= 42 && Math.abs(dx) < 6
                ? c.accentHi
                : wave < -0.3
                  ? c.capeShade
                  : wave > 0.45 && t < 0.75
                    ? c.capeHi
                    : c.cape
          px(off + dx, y, col)
        }
      }
    } else {
      // Cyber Ronin back emblem + diagonal plasma katana across back!
      for (let y = 41; y <= 71; y++) {
        const hw = facingDiag ? 9 : 11
        for (let dx = -hw; dx <= hw; dx++) {
          const isNeon = Math.abs(dx) === hw - 1 || (y === 48 && Math.abs(dx) <= 4)
          px(dx, y, isNeon ? c.accent : dx > 3 ? c.armorDeep : c.armorShade)
        }
      }
      // Diagonal glowing katana sheath across back
      for (let i = -14; i <= 16; i++) {
        const kx = i * 0.9
        const ky = 50 + i * 0.95
        pr(kx - 1, ky - 1, 3, 3, c.outline)
        px(kx, ky, i < -6 ? c.accentHi : c.armorHi)
        px(kx + 1, ky, c.accent)
      }
    }
  }

  // --- 7. Sculpted HD-2D Head, Face, Eyes & Flowing Hair ---
  const headCx = facingSide ? 1 : 0
  const headCy = 24
  const headRx = facingSide ? 10 : 11.5
  const headRy = 11.5

  // Neck
  pr(headCx - 3, 33, 6, 5, c.skinShade)
  pr(headCx - 2, 34, 4, 3, c.skin)

  // Head base ellipse + jawline shading
  pe(headCx, headCy, headRx, headRy, c.skinShade)
  pe(headCx - 1, headCy - 1, headRx - 1.5, headRy - 1.5, c.skin)
  pe(headCx - 2.5, headCy - 2.5, headRx * 0.45, headRy * 0.4, c.skinHi)
  // Subtle chin taper
  pe(headCx, headCy + 9, headRx * 0.55, 3, c.skin)

  if (!facingBack) {
    const faceShift = facingSide ? 4 : facingDiag ? 2.5 : 0
    // Profile nose pixel
    if (facingSide) {
      pr(headCx + headRx - 1, headCy + 2, 2, 2, c.skin)
      px(headCx + headRx, headCy + 4, c.skinShade)
    }

    if (!isValkyrie) {
      // Cyber Ronin Sleek Glowing Tactical Visor
      const vLeft = facingSide ? headCx + 1 : headCx - 8 + faceShift
      const vW = facingSide ? 10 : 15
      pr(vLeft - 1, headCy - 1, vW + 2, 6, c.outline)
      pr(vLeft, headCy, vW, 4, c.accent)
      pr(vLeft + 1, headCy, Math.max(3, vW - 4), 2, c.accentHi)
      px(vLeft + 2, headCy + 1, '#FFFFFF')
    } else {
      // Expressive HD-2D Eyes (iris + lash + specular glint + blush)
      const drawEye = (ex: number) => {
        pr(ex, headCy - 1, 3, 1, c.outline) // Upper lash
        pr(ex, headCy, 3, 4, '#FFFFFF')
        pr(ex + (facingSide ? 1 : 0), headCy, 2, 3, c.eye)
        px(ex + (facingSide ? 1 : 0), headCy + 2, c.weaponGlow)
        px(ex, headCy, '#FFFFFF') // Specular glint
        px(ex, headCy - 3, c.hairShade) // Eyebrow
        px(ex + 1, headCy - 3, c.hairShade)
      }
      if (facingSide) {
        drawEye(headCx + 4)
        px(headCx + 3, headCy + 5, '#F4A59A')
      } else {
        drawEye(headCx - 6 + faceShift)
        drawEye(headCx + 3 + faceShift)
        px(headCx - 6 + faceShift, headCy + 5, '#F4A59A')
        px(headCx + 5 + faceShift, headCy + 5, '#F4A59A')
        // Subtle mouth
        pr(headCx - 1 + faceShift, headCy + 7, 2, 1, c.skinDeep)
      }
    }
  }

  // --- 8. Multi-Layer Hair, Specular Band & Flowing Animated Ponytail ---
  const hairSway = Math.round(stride * 3)
  if (facingBack) {
    // Full lush back hair dome + specular halo + dynamic flowing ponytail
    pe(headCx, headCy - 1, headRx + 1.5, headRy + 1.5, c.hairShade)
    pe(headCx, headCy - 2, headRx + 0.5, headRy, c.hair)
    // Specular hair crown highlight arc
    for (let dx = -7; dx <= 7; dx++) {
      const hy = headCy - 7 + Math.round((dx * dx) / 28)
      pr(headCx + dx, hy, 1, 2, c.hairHi)
    }
    if (isValkyrie) {
      // Flowing golden high ponytail swaying smoothly during walk!
      for (let i = 0; i < 24; i++) {
        const t = i / 24
        const tailX = headCx + Math.round(Math.sin(t * 2.2) * 2.5 + hairSway * t)
        const tailY = 23 + i
        const tw = Math.max(2, Math.round(5.5 * (1 - t * 0.65)))
        pr(tailX - Math.floor(tw / 2), tailY, tw, 2, i % 5 === 0 ? c.hairHi : t > 0.65 ? c.hairShade : c.hair)
      }
      // Gold ponytail clasp
      pr(headCx - 3, 21, 6, 3, c.accent)
      pr(headCx - 1, 21, 2, 2, c.accentHi)
    } else {
      // Cyber Ronin sharp layered back undercut spikes
      for (let i = -8; i <= 8; i += 3) {
        pr(headCx + i, headCy + 7, 2, 4 + (Math.abs(i) % 3), c.hairShade)
        px(headCx + i, headCy + 6, c.hairHi)
      }
    }
  } else {
    // Crown & bangs
    pe(headCx, headCy - 7, headRx + 1.2, 6.8, c.hair)
    pe(headCx - 1, headCy - 9, headRx * 0.75, 4, c.hairHi)
    // Layered front bangs
    for (let bx = -9; bx <= 9; bx += 3) {
      const len = 4 + ((Math.abs(bx) * 3) % 4)
      pr(headCx + bx, headCy - 6, 2, len, bx < 0 ? c.hairHi : c.hair)
      px(headCx + bx, headCy - 6 + len, c.hairShade)
    }
    // Side locks framing face
    pr(headCx - headRx - 1, headCy - 4, 3, 14, c.hair)
    pr(headCx - headRx, headCy - 3, 1, 9, c.hairHi)
    if (!facingSide) {
      pr(headCx + headRx - 2, headCy - 4, 3, 14, c.hairShade)
    } else if (isValkyrie) {
      // Flowing ponytail trailing behind head in E/W side profile!
      for (let i = 0; i < 20; i++) {
        const t = i / 20
        const tx = headCx - 10 - i * 0.55 + Math.round(hairSway * t * 0.5)
        const ty = 19 + i * 0.95
        const tw = Math.max(2, Math.round(4.8 * (1 - t * 0.55)))
        pe(tx, ty, tw, 2.2, t < 0.35 ? c.hairHi : t > 0.7 ? c.hairShade : c.hair)
      }
      pe(headCx - 9, 19, 2.5, 2.5, c.accent)
    }
  }

  // Valkyrie Winged Gold Head Circlet
  if (isValkyrie) {
    pr(headCx - 8, headCy - 8, 16, 2, c.accent)
    pr(headCx - 3, headCy - 9, 6, 2, c.accentHi)
    // Twin winged side crests
    pr(headCx - headRx - 2, headCy - 12, 4, 5, c.armorHi)
    px(headCx - headRx - 3, headCy - 13, c.armorSpec)
    if (!facingSide) {
      pr(headCx + headRx - 2, headCy - 12, 4, 5, c.armorHi)
      px(headCx + headRx + 2, headCy - 13, c.armorSpec)
    }
  }

  return applySelectiveOutline(buf, c.outline, bgHex, true)
}

// ============================================================================
// TIER A RENDERER: Classic Compact 32x32 Retro Pixel Art Character
// ============================================================================

function drawRetroSprite32(
  preset: DemoPreset,
  dir: Direction8,
  frameIdx: number,
  totalFrames: number,
  bgHex?: ChromaKeyColor
): PixelBuffer {
  const buf = createPixelBuffer(32, 32)
  if (bgHex) rect(buf, 0, 0, 32, 32, bgHex)
  const c = preset.colors

  const phases4 = [-1, 0, 1, 0]
  const phases6 = [-1, -0.5, 0, 1, 0.5, 0]
  const stride = totalFrames === 6 ? phases6[frameIdx % 6] : phases4[frameIdx % 4]
  const bob = stride === 0 ? -1 : 0

  const facingBack = dir === 'N' || dir === 'NE' || dir === 'NW'
  const facingSide = dir === 'E' || dir === 'W'
  const facingDiag = dir === 'SE' || dir === 'SW' || dir === 'NE' || dir === 'NW'
  const flipX = dir === 'W' || dir === 'SW' || dir === 'NW' ? -1 : 1

  const px = (localX: number, y: number, hex: string) => {
    const worldX = flipX === 1 ? 16 + localX : 15 - localX
    plot(buf, worldX, y + bob, hex)
  }
  const pr = (localX: number, y: number, w: number, h: number, hex: string) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        px(localX + dx, y + dy, hex)
      }
    }
  }

  if (!facingBack) {
    const capeSway = Math.round(stride * 1)
    if (facingSide) {
      pr(-6, 15, 4, 9, c.capeShade)
      pr(-7 + capeSway, 17, 3, 7, c.cape)
    } else {
      pr(-6, 15, 12, 8, c.capeShade)
      pr(-5 + capeSway, 16, 10, 7, c.cape)
    }
  }

  const lLegX = facingSide ? Math.round(stride * 3) - 1 : -3
  const rLegX = facingSide ? Math.round(-stride * 3) - 1 : 1
  const lLegY = facingSide ? 23 : 23 + (stride < 0 ? 1 : stride > 0 ? -1 : 0)
  const rLegY = facingSide ? 23 : 23 + (stride > 0 ? 1 : stride < 0 ? -1 : 0)

  pr(lLegX, lLegY, 2, 4, c.armorShade)
  pr(lLegX, lLegY + 3, 3 - (facingSide ? 0 : 1), 2, c.boots)
  pr(rLegX, rLegY, 2, 4, c.armorShade)
  pr(rLegX, rLegY + 3, 3 - (facingSide ? 0 : 1), 2, c.boots)

  const torsoW = facingSide ? 6 : facingDiag ? 8 : 9
  const torsoLeft = -Math.floor(torsoW / 2)
  pr(torsoLeft, 15, torsoW, 8, c.armorShade)
  pr(torsoLeft + 1, 15, torsoW - 2, 7, c.armor)
  pr(torsoLeft + 1, 16, Math.max(2, torsoW - 4), 2, c.armorHi)
  pr(torsoLeft, 21, torsoW, 2, c.boots)
  pr(-1, 21, 2, 2, c.accent)

  const armSwing = Math.round(-stride * 2)
  if (facingSide) {
    pr(armSwing - 1, 16, 3, 5, c.armor)
    pr(armSwing, 20, 2, 2, c.skin)
  } else {
    pr(torsoLeft - 2, 16 + Math.max(-1, Math.min(1, armSwing)), 2, 5, c.armorShade)
    pr(torsoLeft - 2, 20 + Math.max(-1, Math.min(1, armSwing)), 2, 2, c.skin)
    pr(torsoLeft + torsoW, 16 - Math.max(-1, Math.min(1, armSwing)), 2, 5, c.armor)
    pr(torsoLeft + torsoW, 20 - Math.max(-1, Math.min(1, armSwing)), 2, 2, c.skin)
  }

  if (facingBack) {
    const capeW = facingDiag ? 8 : 10
    const capeSway = Math.round(stride * 1)
    pr(-Math.floor(capeW / 2), 15, capeW, 9, c.cape)
    pr(-Math.floor(capeW / 2) + 1 + capeSway, 17, capeW - 2, 7, c.capeShade)
    pr(-Math.floor(capeW / 2) + 2, 15, capeW - 4, 2, c.accent)
  }

  if (preset.archetype === 'retro_mage') {
    const staffX = facingSide ? 3 + Math.round(-stride) : torsoLeft + torsoW + 1
    pr(staffX, 11, 1, 14, c.boots)
    pr(staffX - 1, 9, 3, 3, c.weapon)
    px(staffX, 10, '#FFFFFF')
  } else {
    const swX = facingSide ? -3 : torsoLeft + torsoW
    pr(swX, 19, 2, 5, c.weapon)
    pr(swX - 1, 19, 3, 1, c.accent)
  }

  const headW = facingSide ? 8 : 10
  const headLeft = -Math.floor(headW / 2)
  pr(headLeft, 6, headW, 9, c.skinShade)
  pr(headLeft + 1, 6, headW - 2, 8, c.skin)

  if (facingBack) {
    pr(headLeft, 5, headW, 10, c.hair)
    pr(headLeft + 1, 6, headW - 2, 3, c.hairHi)
  } else {
    pr(headLeft, 5, headW, 4, c.hair)
    pr(headLeft + 1, 5, headW - 2, 2, c.hairHi)
    pr(headLeft, 8, 2, 4, c.hair)
    if (!facingSide) pr(headLeft + headW - 2, 8, 2, 4, c.hair)

    const eyeShift = facingSide ? 2 : facingDiag ? 1 : 0
    if (facingSide) {
      pr(1, 10, 2, 2, c.eye)
      px(2, 10, '#FFFFFF')
    } else {
      pr(-3 + eyeShift, 10, 2, 2, c.eye)
      pr(1 + eyeShift, 10, 2, 2, c.eye)
      px(-3 + eyeShift, 10, '#FFFFFF')
      px(1 + eyeShift, 10, '#FFFFFF')
    }
  }

  if (preset.archetype === 'retro_mage') {
    pr(-7, 6, 14, 2, c.armorShade)
    pr(-5, 4, 10, 2, c.armor)
    pr(-3, 2, 6, 2, c.armor)
    pr(-1, 1, 3, 2, c.armorHi)
    pr(-4, 5, 8, 1, c.accent)
  } else {
    pr(-2, 3, 4, 2, c.cape)
    px(0, 2, c.accent)
  }

  return applySelectiveOutline(buf, c.outline, bgHex, false)
}

function upscaleNearest(src: PixelBuffer, targetSize: number): PixelBuffer {
  if (src.width === targetSize && src.height === targetSize) return src
  const out = createPixelBuffer(targetSize, targetSize)
  for (let y = 0; y < targetSize; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / targetSize))
    for (let x = 0; x < targetSize; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / targetSize))
      const sp = (sy * src.width + sx) * 4
      const dp = (y * targetSize + x) * 4
      out.data[dp] = src.data[sp]
      out.data[dp + 1] = src.data[sp + 1]
      out.data[dp + 2] = src.data[sp + 2]
      out.data[dp + 3] = src.data[sp + 3]
    }
  }
  return out
}

export function generateDemoPack(
  presetId: string,
  frameCount: WalkFrameCount,
  spriteSize: SpriteSize
): {
  preset: DemoPreset
  rawMaster: PixelBuffer
  rawAnchors: Record<Direction8, PixelBuffer>
  rawWalkFrames: Record<Direction8, PixelBuffer[]>
} {
  const preset = DEMO_PRESETS.find((p) => p.id === presetId) || DEMO_PRESETS[0]
  const bg = preset.bible.recommendedChromaHex
  const isHd = preset.tier === 'hd'

  // Render native 96x96 for HD presets (upscaled 2x to 192px raw), or 32x32 for Retro presets (128px raw)
  const rawSize = isHd ? Math.max(192, spriteSize * 2) : Math.max(128, spriteSize * 4)
  const drawFrame = (dir: Direction8, idx: number) =>
    isHd
      ? drawHdSprite96(preset, dir, idx, frameCount, bg)
      : drawRetroSprite32(preset, dir, idx, frameCount, bg)

  const idleIdx = frameCount >= 6 ? 2 : 1
  const rawMaster = upscaleNearest(drawFrame('S', idleIdx), rawSize)
  const rawAnchors = {} as Record<Direction8, PixelBuffer>
  const rawWalkFrames = {} as Record<Direction8, PixelBuffer[]>

  for (const dir of DIRECTIONS_8) {
    rawAnchors[dir] = upscaleNearest(drawFrame(dir, idleIdx), rawSize)
    rawWalkFrames[dir] = Array.from({ length: frameCount }, (_, idx) =>
      upscaleNearest(drawFrame(dir, idx), rawSize)
    )
  }

  return { preset, rawMaster, rawAnchors, rawWalkFrames }
}
