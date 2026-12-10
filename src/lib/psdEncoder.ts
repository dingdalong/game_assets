/**
 * Step 5: Zero-Dependency Pure-TypeScript Layered Adobe Photoshop `.psd` Encoder (v1 `8BPS`)
 *
 * Ported cleanly from `live2d-forge/packages/codec/src/psd.pion`:
 * - Spec-compliant Photoshop v1 (`8BPS`) 8-bit 4-channel RGBA binary file
 * - Tight per-layer alpha bounding boxes (`top, left, bottom, right`)
 * - PackBits RLE (`compression = 1`) for every channel (`-1` Alpha, `0` R, `1` G, `2` B)
 * - Full UTF-16BE `8BIMluni` Unicode layer names (Chinese layer names display intact in
 *   Photoshop, Clip Studio Paint, Krita, Photopea, and Procreate!)
 * - Optional folder groups (`8BIMlsct` kind=1 open / kind=3 divider)
 * - Full merged PackBits RGBA composite image data so Finder / QuickLook / engines preview instantly.
 */

export interface PsdLayerInput {
  name: string
  /** 0 = pixel layer (default), 1 = folder open (top), 3 = folder divider (bottom) */
  kind?: 0 | 1 | 3
  visible?: boolean
  /** 0..255 (default 255) */
  opacity?: number
  clipping?: boolean
  /** Full canvas-sized RGBA Uint8Array / Uint8ClampedArray (`width * height * 4`) */
  rgba?: Uint8Array | Uint8ClampedArray | null
}

class BinaryWriter {
  private chunks: Uint8Array[] = []
  private totalLen = 0

  get length(): number {
    return this.totalLen
  }

  writeBytes(bytes: Uint8Array): void {
    if (bytes.length === 0) return
    this.chunks.push(bytes)
    this.totalLen += bytes.length
  }

  writeU8(v: number): void {
    this.writeBytes(new Uint8Array([v & 0xff]))
  }

  writeU16BE(v: number): void {
    this.writeBytes(new Uint8Array([(v >>> 8) & 0xff, v & 0xff]))
  }

  writeU32BE(v: number): void {
    this.writeBytes(
      new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff])
    )
  }

  writeAscii(str: string): void {
    const out = new Uint8Array(str.length)
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0x7f
    }
    this.writeBytes(out)
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.totalLen)
    let off = 0
    for (const c of this.chunks) {
      out.set(c, off)
      off += c.length
    }
    return out
  }
}

function asciiFallbackName(name: string): string {
  let out = ''
  for (let i = 0; i < name.length && out.length < 31; i++) {
    const code = name.charCodeAt(i)
    out += code >= 32 && code <= 126 ? name[i] : '_'
  }
  return out || 'Layer'
}

/** Encode one scanline with Adobe PackBits RLE (matching Photoshop PSD compression=1). */
export function encodePackBitsRow(src: Uint8Array, offset: number, width: number): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < width) {
    const v = src[offset + i]
    let run = 1
    while (i + run < width && run < 128 && src[offset + i + run] === v) {
      run++
    }
    if (run >= 3) {
      out.push((257 - run) & 0xff, v)
      i += run
    } else {
      const litStart = i
      let litLen = 0
      while (i < width && litLen < 128) {
        if (
          i + 2 < width &&
          src[offset + i] === src[offset + i + 1] &&
          src[offset + i] === src[offset + i + 2]
        ) {
          break
        }
        i++
        litLen++
      }
      out.push((litLen - 1) & 0xff)
      for (let k = 0; k < litLen; k++) {
        out.push(src[offset + litStart + k])
      }
    }
  }
  return new Uint8Array(out)
}

function encodeChannelPlaneRle(plane: Uint8Array, width: number, height: number): Uint8Array {
  const w = new BinaryWriter()
  w.writeU16BE(1) // compression = 1 (PackBits RLE)
  if (width <= 0 || height <= 0) {
    return w.toUint8Array()
  }
  const rows: Uint8Array[] = []
  for (let y = 0; y < height; y++) {
    const encoded = encodePackBitsRow(plane, y * width, width)
    rows.push(encoded)
    w.writeU16BE(encoded.length)
  }
  for (const row of rows) {
    w.writeBytes(row)
  }
  return w.toUint8Array()
}

function computeAlphaBBox(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): { x0: number; y0: number; x1: number; y1: number } | null {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    const rowOff = y * width
    for (let x = 0; x < width; x++) {
      if (rgba[(rowOff + x) * 4 + 3] > 0) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < minX || maxY < minY) return null
  return { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 }
}

function alphaOverRoi(
  dst: Uint8Array,
  src: Uint8Array | Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  opacity: number
): void {
  const opScale = Math.max(0, Math.min(255, opacity)) / 255
  if (opScale <= 0) return
  for (let y = y0; y < y1; y++) {
    const rowOff = y * width
    for (let x = x0; x < x1; x++) {
      const o = (rowOff + x) * 4
      const sa = (src[o + 3] / 255) * opScale
      if (sa <= 0) continue
      const da = dst[o + 3] / 255
      const outA = sa + da * (1 - sa)
      if (outA <= 0) continue
      const invOut = 1 / outA
      dst[o] = Math.min(255, Math.round((src[o] * sa + dst[o] * da * (1 - sa)) * invOut))
      dst[o + 1] = Math.min(255, Math.round((src[o + 1] * sa + dst[o + 1] * da * (1 - sa)) * invOut))
      dst[o + 2] = Math.min(255, Math.round((src[o + 2] * sa + dst[o + 2] * da * (1 - sa)) * invOut))
      dst[o + 3] = Math.min(255, Math.round(outA * 255))
    }
  }
}

/**
 * Encode an ordered bottom-to-top list of RGBA layers into a valid Photoshop `.psd` binary (`Uint8Array`).
 * Note: Photoshop stores layers bottom-to-top (index 0 = bottom background layer, last = top foreground layer).
 */
export function encodeLayeredPsd(
  width: number,
  height: number,
  layers: readonly PsdLayerInput[]
): Uint8Array {
  if (width <= 0 || height <= 0 || width > 30000 || height > 30000) {
    throw new Error(`Invalid PSD dimensions: ${width}x${height}`)
  }

  const nLayers = layers.length
  const merged = new Uint8Array(width * height * 4)
  const emptyBlob = encodeChannelPlaneRle(new Uint8Array(0), 0, 0)

  interface EncodedLayer {
    item: PsdLayerInput
    top: number
    left: number
    bottom: number
    right: number
    blobs: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] // A, R, G, B
  }

  const encodedLayers: EncodedLayer[] = []

  for (let i = 0; i < nLayers; i++) {
    const it = layers[i]
    const kind = it.kind ?? 0
    const visible = it.visible ?? true
    const opacity = Math.max(0, Math.min(255, Math.round(it.opacity ?? 255)))

    if (kind === 0 && it.rgba && it.rgba.length >= width * height * 4) {
      const box = computeAlphaBBox(it.rgba, width, height)
      if (box) {
        if (visible) {
          alphaOverRoi(merged, it.rgba, width, box.x0, box.y0, box.x1, box.y1, opacity)
        }
        const lw = box.x1 - box.x0
        const lh = box.y1 - box.y0
        const npix = lw * lh
        const pA = new Uint8Array(npix)
        const pR = new Uint8Array(npix)
        const pG = new Uint8Array(npix)
        const pB = new Uint8Array(npix)
        let di = 0
        for (let y = box.y0; y < box.y1; y++) {
          const rowOff = y * width
          for (let x = box.x0; x < box.x1; x++) {
            const o = (rowOff + x) * 4
            pR[di] = it.rgba[o]
            pG[di] = it.rgba[o + 1]
            pB[di] = it.rgba[o + 2]
            pA[di] = it.rgba[o + 3]
            di++
          }
        }
        encodedLayers.push({
          item: it,
          top: box.y0,
          left: box.x0,
          bottom: box.y1,
          right: box.x1,
          blobs: [
            encodeChannelPlaneRle(pA, lw, lh),
            encodeChannelPlaneRle(pR, lw, lh),
            encodeChannelPlaneRle(pG, lw, lh),
            encodeChannelPlaneRle(pB, lw, lh),
          ],
        })
        continue
      }
    }

    encodedLayers.push({
      item: it,
      top: 0,
      left: 0,
      bottom: 0,
      right: 0,
      blobs: [emptyBlob, emptyBlob, emptyBlob, emptyBlob],
    })
  }

  // Build Layer Info block
  const layerInfo = new BinaryWriter()
  layerInfo.writeU16BE(nLayers)
  const channelDataBlobs: Uint8Array[] = []

  const channelIds = [0xffff, 0, 1, 2] // -1 (Alpha), 0 (R), 1 (G), 2 (B)
  for (const el of encodedLayers) {
    const it = el.item
    const kind = it.kind ?? 0
    const visible = it.visible ?? true
    const opacity = Math.max(0, Math.min(255, Math.round(it.opacity ?? 255)))
    layerInfo.writeU32BE(el.top)
    layerInfo.writeU32BE(el.left)
    layerInfo.writeU32BE(el.bottom)
    layerInfo.writeU32BE(el.right)
    layerInfo.writeU16BE(4) // 4 channels: A, R, G, B
    for (let ci = 0; ci < 4; ci++) {
      layerInfo.writeU16BE(channelIds[ci])
      layerInfo.writeU32BE(el.blobs[ci].length)
      channelDataBlobs.push(el.blobs[ci])
    }
    layerInfo.writeAscii('8BIMnorm')
    layerInfo.writeU8(opacity)
    layerInfo.writeU8(it.clipping ? 1 : 0)
    layerInfo.writeU8(visible ? 0 : 2)
    layerInfo.writeU8(0) // filler

    // Extra Data Field: mask (0) + blending ranges (0) + Pascal name + Unicode `luni` + optional `lsct`
    const extra = new BinaryWriter()
    extra.writeU32BE(0) // layer mask data length
    extra.writeU32BE(0) // blending ranges length

    const pname = asciiFallbackName(it.name)
    extra.writeU8(pname.length)
    extra.writeAscii(pname)
    const pad = (4 - ((pname.length + 1) & 3)) & 3
    for (let p = 0; p < pad; p++) extra.writeU8(0)

    // Unicode Layer Name (`8BIMluni`, UTF-16BE code units)
    const u16Len = it.name.length
    const luniDataLen = 4 + u16Len * 2
    extra.writeAscii('8BIMluni')
    extra.writeU32BE(luniDataLen)
    extra.writeU32BE(u16Len)
    for (let k = 0; k < u16Len; k++) {
      extra.writeU16BE(it.name.charCodeAt(k))
    }
    if ((luniDataLen & 1) === 1) extra.writeU8(0)

    if (kind === 1 || kind === 3) {
      extra.writeAscii('8BIMlsct')
      extra.writeU32BE(12)
      extra.writeU32BE(kind)
      extra.writeAscii('8BIMpass')
    }

    const extraBytes = extra.toUint8Array()
    layerInfo.writeU32BE(extraBytes.length)
    layerInfo.writeBytes(extraBytes)
  }

  for (const blob of channelDataBlobs) {
    layerInfo.writeBytes(blob)
  }
  if ((layerInfo.length & 1) === 1) {
    layerInfo.writeU8(0)
  }
  const layerInfoBytes = layerInfo.toUint8Array()

  // Merged Composite Image Data (PackBits RLE, planar order: R, G, B, A)
  const npixFull = width * height
  const mergedRowLens = new BinaryWriter()
  const mergedBodies = new BinaryWriter()
  for (let ch = 0; ch < 4; ch++) {
    const plane = new Uint8Array(npixFull)
    for (let p = 0; p < npixFull; p++) {
      plane[p] = merged[p * 4 + ch]
    }
    for (let y = 0; y < height; y++) {
      const row = encodePackBitsRow(plane, y * width, width)
      mergedRowLens.writeU16BE(row.length)
      mergedBodies.writeBytes(row)
    }
  }

  // Assemble final `.psd` binary
  const out = new BinaryWriter()
  // 1. File Header (26 bytes)
  out.writeAscii('8BPS')
  out.writeU16BE(1) // Version 1 (PSD)
  out.writeU32BE(0) // Reserved 6 bytes
  out.writeU16BE(0)
  out.writeU16BE(4) // Channels: RGBA
  out.writeU32BE(height)
  out.writeU32BE(width)
  out.writeU16BE(8) // Depth: 8 bits/channel
  out.writeU16BE(3) // Color Mode: RGB
  // 2. Color Mode Data (empty)
  out.writeU32BE(0)
  // 3. Image Resources (empty)
  out.writeU32BE(0)
  // 4. Layer and Mask Information Section
  const layerMaskLen = 4 + layerInfoBytes.length + 4
  out.writeU32BE(layerMaskLen)
  out.writeU32BE(layerInfoBytes.length)
  out.writeBytes(layerInfoBytes)
  out.writeU32BE(0) // Global layer mask info length = 0
  // 5. Image Data Section (Merged Composite, PackBits RLE)
  out.writeU16BE(1) // compression = 1 (PackBits)
  out.writeBytes(mergedRowLens.toUint8Array())
  out.writeBytes(mergedBodies.toUint8Array())

  return out.toUint8Array()
}
