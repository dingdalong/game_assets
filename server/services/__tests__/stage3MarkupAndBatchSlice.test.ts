import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import { decodePngBuffer, sliceAlphaConnectedComponentsPng } from '../sceneLayerMetrics.js'

function drawBox(
  png: PNG,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgba: [number, number, number, number]
) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const o = (y * png.width + x) * 4
      png.data[o] = rgba[0]
      png.data[o + 1] = rgba[1]
      png.data[o + 2] = rgba[2]
      png.data[o + 3] = rgba[3]
    }
  }
}

describe('Stage 3: Connected-Component Alpha Sheet Slicer', () => {
  it('slices uneven 2x2 transparent prop sheet in reading order and merges detached sparks into nearest host', () => {
    const png = new PNG({ width: 200, height: 200 })
    png.data.fill(0)

    // Top-left prop (Red) + detached 3x3 floating spark 4px away
    drawBox(png, 12, 14, 34, 34, [240, 40, 40, 255])
    drawBox(png, 50, 18, 4, 4, [255, 220, 40, 255])

    // Top-right prop (Green, unevenly offset!)
    drawBox(png, 118, 22, 42, 32, [40, 220, 60, 255])

    // Bottom-left prop (Blue)
    drawBox(png, 20, 122, 36, 40, [40, 100, 240, 255])

    // Bottom-right prop (Purple)
    drawBox(png, 128, 130, 38, 36, [180, 60, 220, 255])

    const buf = PNG.sync.write(png)
    const sliced = sliceAlphaConnectedComponentsPng(buf, {
      readingOrder: 'grid',
      squareOutput: true,
      paddingRatio: 0.1,
    })

    // Spark should merge into top-left Red prop -> strictly 4 props total!
    expect(sliced.length).toBe(4)

    // Verify reading order: Red -> Green -> Blue -> Purple
    const dominantRgb = sliced.map((c) => {
      const p = decodePngBuffer(c.pngBuffer)
      let r = 0
      let g = 0
      let b = 0
      let n = 0
      for (let i = 0; i < p.data.length; i += 4) {
        if (p.data[i + 3] > 200) {
          r += p.data[i]
          g += p.data[i + 1]
          b += p.data[i + 2]
          n++
        }
      }
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
    })

    expect(dominantRgb[0][0]).toBeGreaterThan(200) // Red (top-left)
    expect(dominantRgb[1][1]).toBeGreaterThan(200) // Green (top-right)
    expect(dominantRgb[2][2]).toBeGreaterThan(200) // Blue (bottom-left)
    expect(dominantRgb[3][0]).toBeGreaterThan(150) // Purple (bottom-right)
    expect(dominantRgb[3][2]).toBeGreaterThan(180)

    // Verify first prop bbox absorbed the floating spark at x=50..53
    expect(sliced[0].bbox.x).toBe(12)
    expect(sliced[0].bbox.x + sliced[0].bbox.width).toBe(54)

    // Every sliced output should be square with transparent corners
    for (const c of sliced) {
      const p = decodePngBuffer(c.pngBuffer)
      expect(p.width).toBe(p.height)
      expect(p.data[3]).toBe(0)
    }
  })

  it('respects horizontal reading order and expectedCount clamping on uneven sprite strips', () => {
    const png = new PNG({ width: 320, height: 80 })
    png.data.fill(0)

    // 4 unevenly spaced characters + a slightly separate floating shield beside frame 2
    drawBox(png, 10, 18, 36, 48, [200, 50, 50, 255])
    drawBox(png, 86, 16, 34, 50, [50, 200, 50, 255])
    drawBox(png, 128, 28, 16, 20, [220, 200, 60, 255]) // detached shield next to frame 2
    drawBox(png, 185, 20, 38, 46, [50, 80, 220, 255])
    drawBox(png, 258, 17, 36, 49, [200, 80, 200, 255])

    const sliced = sliceAlphaConnectedComponentsPng(PNG.sync.write(png), {
      expectedCount: 4,
      readingOrder: 'horizontal',
      squareOutput: true,
    })

    expect(sliced.length).toBe(4)
    // Strictly increasing left-to-right X positions
    for (let i = 1; i < sliced.length; i++) {
      expect(sliced[i].bbox.x).toBeGreaterThan(sliced[i - 1].bbox.x)
    }
    // Frame 2 absorbed its detached shield
    expect(sliced[1].bbox.x + sliced[1].bbox.width).toBe(144)
  })
})
