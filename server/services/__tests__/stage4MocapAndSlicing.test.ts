import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { resolveJointAnatomicalColor } from '../../../shared/mannequinMesh.js'
import { UI_CATEGORY_META } from '../../../shared/types.js'
import { getMotionEntry } from '../motionLibrary.js'
import { renderMocapStripGuidePng } from '../mannequinRasterizer.js'
import { createPixelBuffer, sliceFramesByConnectedComponents } from '../../../src/lib/pixelCore.js'

describe('Stage 4: 4-Color 3D Mocap Strip, Connected-Component Slicing & 4:1 Bar Framing', () => {
  it('resolveJointAnatomicalColor maps 4 limbs distinctly while leaving torso/head neutral', () => {
    expect(resolveJointAnatomicalColor('DEF-thigh.L')).toEqual([34, 197, 94]) // green
    expect(resolveJointAnatomicalColor('DEF-shin.R')).toEqual([168, 85, 247]) // purple
    expect(resolveJointAnatomicalColor('DEF-forearm.L')).toEqual([59, 130, 246]) // blue
    expect(resolveJointAnatomicalColor('DEF-hand.R')).toEqual([239, 68, 68]) // red
    expect(resolveJointAnatomicalColor('DEF-spine.002')).toBeNull()
    expect(resolveJointAnatomicalColor('DEF-head')).toBeNull()
  })

  it('renderMocapStripGuidePng renders a 6-frame 4-color 3D strip from the real CC0 walk clip', () => {
    const entry = getMotionEntry('walk')
    expect(entry).not.toBeNull()

    const buf = renderMocapStripGuidePng({
      clip: entry!.clip,
      direction: 'E',
      perspective: 'topdown_34',
      frameCount: 6,
      cellSize: 160,
      loopMode: 'loop',
    })
    expect(buf).not.toBeNull()

    const png = PNG.sync.read(buf!)
    expect(png.width).toBe(160 * 6)
    expect(png.height).toBe(160)

    // Verify all 4 distinct limb hue clusters (green, purple, blue, red) appear in the rendered strip
    let greenPx = 0
    let purplePx = 0
    let bluePx = 0
    let redPx = 0
    for (let i = 0; i < png.data.length; i += 4) {
      const r = png.data[i]
      const g = png.data[i + 1]
      const b = png.data[i + 2]
      if (g > r + 40 && g > b + 20) greenPx++
      else if (r > g + 25 && b > g + 40) purplePx++
      else if (b > r + 45 && b > g + 15) bluePx++
      else if (r > g + 45 && r > b + 45) redPx++
    }
    expect(greenPx).toBeGreaterThan(200)
    expect(purplePx).toBeGreaterThan(200)
    expect(bluePx).toBeGreaterThan(100)
    expect(redPx).toBeGreaterThan(100)
  })

  it('sliceFramesByConnectedComponents cuts unevenly spaced transparent strips into uniform ordered frames', () => {
    const buf = createPixelBuffer(360, 64)
    const paintRect = (x0: number, y0: number, w: number, h: number, rgb: [number, number, number]) => {
      for (let y = y0; y < y0 + h; y++) {
        for (let x = x0; x < x0 + w; x++) {
          const o = (y * buf.width + x) * 4
          buf.data[o] = rgb[0]
          buf.data[o + 1] = rgb[1]
          buf.data[o + 2] = rgb[2]
          buf.data[o + 3] = 255
        }
      }
    }

    // 6 unevenly spaced frames + a detached spark beside frame 3
    const xs = [8, 62, 128, 198, 250, 312]
    xs.forEach((x, idx) => {
      paintRect(x, 12, 26, 40, [40 + idx * 35, 100, 220 - idx * 30])
    })
    paintRect(158, 18, 4, 4, [255, 255, 100]) // detached spark near frame 3 (x=128..154)

    const frames = sliceFramesByConnectedComponents(buf, 6, {
      readingOrder: 'horizontal',
      uniformCell: true,
    })

    expect(frames.length).toBe(6)
    // All cells share identical uniform square dimensions
    for (const f of frames) {
      expect(f.width).toBe(frames[0].width)
      expect(f.height).toBe(frames[0].height)
    }
    // Verify monotonic R channel ordering proves strict left-to-right frame order!
    const meanR = frames.map((f) => {
      let sum = 0
      let n = 0
      for (let i = 0; i < f.data.length; i += 4) {
        if (f.data[i + 3] > 200) {
          sum += f.data[i]
          n++
        }
      }
      return sum / Math.max(1, n)
    })
    for (let i = 1; i < meanR.length; i++) {
      expect(meanR[i]).toBeGreaterThan(meanR[i - 1])
    }
  })

  it('UI bar_frame uses native 4:1 wide aspect ratio instead of 16:9', () => {
    expect(UI_CATEGORY_META.bar_frame.aspectRatio).toBe('4:1')
  })
})
