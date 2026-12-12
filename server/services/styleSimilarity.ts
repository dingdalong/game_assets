/**
 * Local CSD (Contrastive Style Descriptor) ONNX visual style similarity service.
 *
 * - Downloads `csd_clip_model.onnx` (~582MB, CC-BY-4.0 / MIT ONNX export by yuxi-liu-wired/CSD)
 *   lazily on first use into `.cache/models/csd_clip_model.onnx` via `proxyFetch` (with 302
 *   redirects & atomic `.part` -> rename write).
 * - Decodes PNG directly via `pngjs`, and JPG/WebP/GIF via bundled `ffmpeg-static` into RGBA.
 * - Preprocesses images for CLIP ViT-L/14 without center-cropping (transparent -> neutral gray
 *   RGB 128, pixel art nearest-neighbor upscale, square neutral-gray padding, CLIP mean/std).
 * - Runs lazy CPU ONNX InferenceSession using `Uint16Array` backing for IEEE-754 `float16`
 *   inputs (required for N-API v6 compatibility on Node v26 where native `Float16Array` exists)
 *   and reads the 768-dim `style_output` embedding.
 * - Caches reference embeddings by SHA-256 content hash so repeated rounds never recompute them.
 */

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import ffmpegStatic from 'ffmpeg-static'
import { PNG } from 'pngjs'
import type { CsdModelState, CsdModelStatus, StyleCsdScoreStatus } from '../../shared/types.js'
import { getNetworkProxyStatus, redactSensitiveText } from '../config.js'
import { isAbortError } from '../jobs/jobContext.js'
import { atomicWriteJson } from '../storage/fsUtils.js'
import { getStudioConfig } from '../storage/gameProjectStore.js'
import { createProxyAwareFetch } from './proxyFetch.js'

const execFileAsync = promisify(execFile)

export const CSD_MODEL_URL =
  'https://huggingface.co/yuxi-liu-wired/CSD/resolve/main/csd_clip_model.onnx'
export const CSD_INPUT_SIZE = 224
export const CSD_STYLE_DIM = 768

const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073] as const
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711] as const
const NEUTRAL_GRAY = 128
const MIN_VALID_MODEL_BYTES = 100 * 1024 * 1024 // 100MB sanity floor for 582MB ONNX file
const MAX_CACHED_EMBEDDINGS = 512

const DEFAULT_MODEL_DIR = path.join(process.cwd(), '.cache', 'models')
const DEFAULT_MODEL_PATH = path.join(DEFAULT_MODEL_DIR, 'csd_clip_model.onnx')
const DEFAULT_EMBEDDING_CACHE_PATH = path.join(DEFAULT_MODEL_DIR, 'csd-embeddings.json')

type OrtModule = typeof import('onnxruntime-node')
type OrtInferenceSession = import('onnxruntime-node').InferenceSession

interface DownloadState {
  state: CsdModelState
  downloadedBytes: number
  totalBytes: number
  error: string | null
  updatedAt: string
}

let modelPathOverride: string | null = null
let embeddingCachePathOverride: string | null = null
let activeSession: OrtInferenceSession | null = null
let sessionLoadingPromise: Promise<OrtInferenceSession> | null = null
let activeDownloadPromise: Promise<string> | null = null
let diskCacheLoaded = false
const embeddingCache = new Map<string, number[]>()

let downloadState: DownloadState = {
  state: 'not_downloaded',
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  updatedAt: new Date().toISOString(),
}

function getModelPath(): string {
  return modelPathOverride ?? DEFAULT_MODEL_PATH
}

function getEmbeddingCachePath(): string {
  return embeddingCachePathOverride ?? DEFAULT_EMBEDDING_CACHE_PATH
}

function hasValidModelFile(filePath: string): { ok: boolean; sizeBytes: number } {
  try {
    if (!fs.existsSync(filePath)) return { ok: false, sizeBytes: 0 }
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return { ok: false, sizeBytes: 0 }
    return { ok: stat.size >= MIN_VALID_MODEL_BYTES, sizeBytes: stat.size }
  } catch {
    return { ok: false, sizeBytes: 0 }
  }
}

export function isCsdScoringEnabled(): boolean {
  return getStudioConfig().csdScoringEnabled !== false
}

export function getCsdModelStatus(): CsdModelStatus {
  const enabled = isCsdScoringEnabled()
  const modelPath = getModelPath()
  const check = hasValidModelFile(modelPath)

  if (activeDownloadPromise && downloadState.state === 'downloading') {
    return {
      enabled,
      state: 'downloading',
      modelPath,
      downloadedBytes: downloadState.downloadedBytes,
      totalBytes: downloadState.totalBytes || undefined,
      error: null,
      updatedAt: downloadState.updatedAt,
    }
  }

  if (check.ok) {
    return {
      enabled,
      state: downloadState.state === 'failed' ? 'failed' : 'ready',
      modelPath,
      fileSizeBytes: check.sizeBytes,
      error: downloadState.state === 'failed' ? downloadState.error : null,
      updatedAt: downloadState.updatedAt,
    }
  }

  return {
    enabled,
    state: downloadState.state === 'failed' ? 'failed' : 'not_downloaded',
    modelPath,
    error: downloadState.state === 'failed' ? downloadState.error : null,
    updatedAt: downloadState.updatedAt,
  }
}

function setDownloadState(patch: Partial<DownloadState>): void {
  downloadState = {
    ...downloadState,
    ...patch,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Download `csd_clip_model.onnx` into `.cache/models/` via existing network proxy settings
 * using a `.part` temp file + atomic rename so interrupted downloads never corrupt the cache.
 */
function createAbortError(message = 'The operation was aborted'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

/**
 * Race a shared singleton promise against an individual caller's AbortSignal so cancelling
 * one job unblocks that job immediately without aborting concurrent callers sharing the download/session.
 */
function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(createAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

export async function ensureCsdModelDownloaded(options?: {
  signal?: AbortSignal
  forceRedownload?: boolean
}): Promise<string> {
  if (options?.signal?.aborted) {
    throw createAbortError()
  }
  const modelPath = getModelPath()
  if (!options?.forceRedownload && hasValidModelFile(modelPath).ok) {
    if (downloadState.state !== 'ready') {
      setDownloadState({ state: 'ready', error: null })
    }
    return modelPath
  }

  if (activeDownloadPromise) {
    return awaitWithSignal(activeDownloadPromise, options?.signal)
  }

  const task = (async () => {
    const dir = path.dirname(modelPath)
    fs.mkdirSync(dir, { recursive: true })
    const partPath = `${modelPath}.${process.pid}.${Date.now()}.part`
    setDownloadState({
      state: 'downloading',
      downloadedBytes: 0,
      totalBytes: 0,
      error: null,
    })

    try {
      const proxyStatus = getNetworkProxyStatus()
      console.log(
        `[CSD] Downloading style model to ${modelPath} (egress: ${proxyStatus.label})`
      )
      const fetchFn = createProxyAwareFetch({
        proxyUrl: proxyStatus.effectiveProxyUrl,
        connectTimeoutMs: 15_000,
      })
      // Shared singleton download is intentionally decoupled from any single caller's AbortSignal
      const res = await fetchFn(CSD_MODEL_URL)
      if (!res.ok || !res.body) {
        throw new Error(`下载 CSD 模型失败：HTTP ${res.status} ${res.statusText || ''}`.trim())
      }

      const totalBytes = Number(res.headers.get('content-length') || '0') || 0
      setDownloadState({ totalBytes })

      let downloadedBytes = 0
      const nodeStream = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream)
      nodeStream.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.length
        setDownloadState({ downloadedBytes, totalBytes })
      })

      await pipeline(nodeStream, fs.createWriteStream(partPath))

      const finalStat = fs.statSync(partPath)
      if (finalStat.size < MIN_VALID_MODEL_BYTES) {
        throw new Error(
          `下载的 CSD 模型体积异常（仅 ${(finalStat.size / (1024 * 1024)).toFixed(1)} MB），请重试。`
        )
      }
      if (totalBytes > 0 && finalStat.size !== totalBytes) {
        throw new Error(
          `下载的 CSD 模型不完整（已收到 ${finalStat.size} / 预期 ${totalBytes} 字节），已丢弃残缺文件，请重试。`
        )
      }

      fs.renameSync(partPath, modelPath)
      setDownloadState({
        state: 'ready',
        downloadedBytes: finalStat.size,
        totalBytes: finalStat.size,
        error: null,
      })
      console.log(
        `[CSD] Model ready (${(finalStat.size / (1024 * 1024)).toFixed(1)} MB)`
      )
      return modelPath
    } catch (err) {
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
      } catch {
        // Ignore cleanup failure
      }
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err))
      console.error(`[CSD] Model download failed: ${message}`)
      setDownloadState({ state: 'failed', error: message })
      throw new Error(message)
    } finally {
      activeDownloadPromise = null
    }
  })()

  activeDownloadPromise = task
  return awaitWithSignal(task, options?.signal)
}

export function triggerCsdModelDownload(): CsdModelStatus {
  const forceRedownload = downloadState.state === 'failed'
  if ((forceRedownload || !hasValidModelFile(getModelPath()).ok) && !activeDownloadPromise) {
    void ensureCsdModelDownloaded({ forceRedownload }).catch(() => {
      // Error state is already recorded in `downloadState`
    })
  }
  return getCsdModelStatus()
}

// ============================================================================
// Pure IEEE-754 Float16 Conversion & Preprocessing (Testable in Isolation)
// ============================================================================

const _f32Scratch = new Float32Array(1)
const _u32Scratch = new Uint32Array(_f32Scratch.buffer)

export function float32ToFloat16Bits(val: number): number {
  _f32Scratch[0] = val
  const x = _u32Scratch[0]
  const sign = (x >> 16) & 0x8000
  let mantissa = x & 0x007fffff
  let exp = (x >> 23) & 0xff
  if (exp === 0xff) {
    return sign | 0x7c00 | (mantissa ? 0x0200 : 0)
  }
  exp = exp - 127 + 15
  if (exp >= 0x1f) return sign | 0x7c00
  if (exp <= 0) {
    if (exp < -10) return sign
    mantissa = (mantissa | 0x00800000) >> (1 - exp)
    return sign | ((mantissa + 0x00001000) >> 13)
  }
  return sign | (exp << 10) | ((mantissa + 0x00001000) >> 13)
}

export function float16BitsToFloat32(h: number): number {
  const s = (h & 0x8000) >> 15
  const e = (h & 0x7c00) >> 10
  const f = h & 0x03ff
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return f ? Number.NaN : s ? -Infinity : Infinity
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024)
}

/**
 * Pure preprocessing for CSD CLIP ViT-L/14:
 * 1. Composite RGBA pixels over neutral gray (128, 128, 128) so transparent areas never turn black.
 * 2. Preserve full aspect ratio with NO center cropping (keeps UI borders & full sprites intact):
 *    - Pixel art (`isPixel: true`): nearest-neighbor scale to fit 224x224 so hard pixel edges stay crisp.
 *    - Smooth/HD art (`isPixel: false`): bilinear scale to fit 224x224.
 * 3. Center on a 224x224 neutral gray square canvas.
 * 4. Normalize RGB `[0..1]` with CLIP mean/std into CHW `Float32Array` of length `3 * 224 * 224`.
 */
export function preprocessRgbaForCsd(
  rgba: Uint8Array | Buffer,
  width: number,
  height: number,
  options?: { isPixel?: boolean; targetSize?: number }
): Float32Array {
  const targetSize = options?.targetSize ?? CSD_INPUT_SIZE
  const isPixel = Boolean(options?.isPixel)
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error(`无效的图片 RGBA 缓冲区（${width}x${height}）。`)
  }

  // Step 1: Alpha-composite onto neutral gray RGB buffer
  const flatRgb = new Uint8Array(width * height * 3)
  for (let i = 0, p = 0; i < width * height; i++, p += 3) {
    const idx = i * 4
    const a = rgba[idx + 3] / 255
    const invA = 1 - a
    flatRgb[p] = Math.round(rgba[idx] * a + NEUTRAL_GRAY * invA)
    flatRgb[p + 1] = Math.round(rgba[idx + 1] * a + NEUTRAL_GRAY * invA)
    flatRgb[p + 2] = Math.round(rgba[idx + 2] * a + NEUTRAL_GRAY * invA)
  }

  // Step 2: Fit inside targetSize x targetSize preserving aspect ratio (pad, never crop)
  const scale = targetSize / Math.max(width, height)
  const dstW = Math.max(1, Math.min(targetSize, Math.round(width * scale)))
  const dstH = Math.max(1, Math.min(targetSize, Math.round(height * scale)))
  const padX = Math.floor((targetSize - dstW) / 2)
  const padY = Math.floor((targetSize - dstH) / 2)

  // Step 3: Fill square RGB canvas with neutral gray and sample scaled image
  const canvasRgb = new Uint8Array(targetSize * targetSize * 3)
  canvasRgb.fill(NEUTRAL_GRAY)

  for (let dy = 0; dy < dstH; dy++) {
    const outY = padY + dy
    const srcYf = ((dy + 0.5) * height) / dstH - 0.5
    for (let dx = 0; dx < dstW; dx++) {
      const outX = padX + dx
      const dstIdx = (outY * targetSize + outX) * 3
      const srcXf = ((dx + 0.5) * width) / dstW - 0.5

      if (isPixel) {
        const sx = Math.max(0, Math.min(width - 1, Math.floor(((dx + 0.5) * width) / dstW)))
        const sy = Math.max(0, Math.min(height - 1, Math.floor(((dy + 0.5) * height) / dstH)))
        const sIdx = (sy * width + sx) * 3
        canvasRgb[dstIdx] = flatRgb[sIdx]
        canvasRgb[dstIdx + 1] = flatRgb[sIdx + 1]
        canvasRgb[dstIdx + 2] = flatRgb[sIdx + 2]
      } else {
        const x0 = Math.max(0, Math.min(width - 1, Math.floor(srcXf)))
        const y0 = Math.max(0, Math.min(height - 1, Math.floor(srcYf)))
        const x1 = Math.max(0, Math.min(width - 1, x0 + 1))
        const y1 = Math.max(0, Math.min(height - 1, y0 + 1))
        const wx = Math.max(0, Math.min(1, srcXf - x0))
        const wy = Math.max(0, Math.min(1, srcYf - y0))
        const i00 = (y0 * width + x0) * 3
        const i10 = (y0 * width + x1) * 3
        const i01 = (y1 * width + x0) * 3
        const i11 = (y1 * width + x1) * 3
        for (let c = 0; c < 3; c++) {
          const top = flatRgb[i00 + c] * (1 - wx) + flatRgb[i10 + c] * wx
          const bot = flatRgb[i01 + c] * (1 - wx) + flatRgb[i11 + c] * wx
          canvasRgb[dstIdx + c] = Math.round(top * (1 - wy) + bot * wy)
        }
      }
    }
  }

  // Step 4: Normalize into CHW Float32Array
  const planeSize = targetSize * targetSize
  const out = new Float32Array(3 * planeSize)
  for (let i = 0; i < planeSize; i++) {
    const rgbIdx = i * 3
    out[i] = (canvasRgb[rgbIdx] / 255 - CLIP_MEAN[0]) / CLIP_STD[0]
    out[planeSize + i] = (canvasRgb[rgbIdx + 1] / 255 - CLIP_MEAN[1]) / CLIP_STD[1]
    out[2 * planeSize + i] = (canvasRgb[rgbIdx + 2] / 255 - CLIP_MEAN[2]) / CLIP_STD[2]
  }
  return out
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length)
  if (len === 0) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (denom <= 1e-12) return 0
  return Math.max(-1, Math.min(1, dot / denom))
}

/** Map cosine similarity (-1..1, typical positive range 0..1) into intuitive 0..100 integer display score */
export function cosineToScore100(cosine: number): number {
  if (!Number.isFinite(cosine)) return 0
  return Math.max(0, Math.min(100, Math.round(Math.max(0, cosine) * 100)))
}

// ============================================================================
// Cross-Format Image Decoding (PNG direct + JPG/WebP/GIF via ffmpeg-static)
// ============================================================================

function isPngBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  )
}

export async function decodeImageBufferToRgba(
  buf: Buffer,
  hintExt = '.img'
): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  if (isPngBuffer(buf)) {
    const png = PNG.sync.read(buf)
    return { width: png.width, height: png.height, rgba: png.data }
  }

  const bin = typeof ffmpegStatic === 'string' && ffmpegStatic.length > 0 ? ffmpegStatic : null
  if (!bin) {
    throw new Error('内置 ffmpeg-static 不可用，无法解码非 PNG 格式图片。')
  }

  const safeExt = /^\.[a-z0-9]{2,5}$/i.test(hintExt) ? hintExt.toLowerCase() : '.img'
  const token = `pf_csd_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const tmpIn = path.join(os.tmpdir(), `${token}${safeExt}`)
  const tmpOut = path.join(os.tmpdir(), `${token}.png`)
  try {
    await fs.promises.writeFile(tmpIn, buf)
    await execFileAsync(
      bin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        tmpIn,
        '-frames:v',
        '1',
        '-pix_fmt',
        'rgba',
        tmpOut,
      ],
      { maxBuffer: 4 * 1024 * 1024, timeout: 15_000 }
    )
    const pngBuf = await fs.promises.readFile(tmpOut)
    const png = PNG.sync.read(pngBuf)
    return { width: png.width, height: png.height, rgba: png.data }
  } finally {
    await Promise.all([
      fs.promises.unlink(tmpIn).catch(() => {}),
      fs.promises.unlink(tmpOut).catch(() => {}),
    ])
  }
}

// ============================================================================
// Persistent Embedding Cache + Lazy ONNX Inference
// ============================================================================

function loadEmbeddingDiskCache(): void {
  if (diskCacheLoaded) return
  diskCacheLoaded = true
  try {
    const cachePath = getEmbeddingCachePath()
    if (!fs.existsSync(cachePath)) return
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as Record<string, number[]>
    if (!raw || typeof raw !== 'object') return
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v) && v.length === CSD_STYLE_DIM) {
        embeddingCache.set(k, v)
      }
    }
  } catch (err) {
    console.warn(
      '[CSD] Failed to load embedding cache:',
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }
}

function saveEmbeddingDiskCache(): void {
  try {
    while (embeddingCache.size > MAX_CACHED_EMBEDDINGS) {
      const oldest = embeddingCache.keys().next().value
      if (oldest === undefined) break
      embeddingCache.delete(oldest)
    }
    const obj: Record<string, number[]> = {}
    for (const [k, v] of embeddingCache.entries()) {
      obj[k] = v
    }
    atomicWriteJson(getEmbeddingCachePath(), obj)
  } catch (err) {
    console.warn(
      '[CSD] Failed to save embedding cache:',
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    )
  }
}

async function getOrCreateSession(signal?: AbortSignal): Promise<{
  ort: OrtModule
  session: OrtInferenceSession
}> {
  if (signal?.aborted) {
    throw createAbortError()
  }
  const ort = (await import('onnxruntime-node')) as OrtModule
  if (activeSession) {
    return { ort, session: activeSession }
  }
  if (!sessionLoadingPromise) {
    sessionLoadingPromise = (async () => {
      try {
        const modelPath = await ensureCsdModelDownloaded()
        const t0 = Date.now()
        const session = await ort.InferenceSession.create(modelPath, {
          executionProviders: ['cpu'],
        })
        activeSession = session
        setDownloadState({ state: 'ready', error: null })
        console.log(`[CSD] ONNX session ready in ${Date.now() - t0}ms (cpu)`)
        return session
      } catch (err) {
        const message = redactSensitiveText(err instanceof Error ? err.message : String(err))
        setDownloadState({ state: 'failed', error: message })
        throw new Error(message)
      } finally {
        sessionLoadingPromise = null
      }
    })()
  }
  const session = await awaitWithSignal(sessionLoadingPromise, signal)
  return { ort, session }
}

/**
 * Build an `ort.Tensor` for float16 models backed by a `Uint16Array` view so
 * `onnxruntime-node`'s N-API v6 native binding reads all bytes cleanly on Node v26
 * (where `onnxruntime-common` otherwise auto-wraps into native `Float16Array`).
 */
function buildFloat16InputTensor(ort: OrtModule, chwFloat32: Float32Array) {
  const u16 = new Uint16Array(chwFloat32.length)
  for (let i = 0; i < chwFloat32.length; i++) {
    u16[i] = float32ToFloat16Bits(chwFloat32[i])
  }
  const tensor = new ort.Tensor('float16', u16, [1, 3, CSD_INPUT_SIZE, CSD_INPUT_SIZE])
  if (!(tensor.data instanceof Uint16Array)) {
    Object.defineProperty(tensor, 'data', {
      value: u16,
      enumerable: true,
      configurable: true,
    })
  }
  return tensor
}

function normalizeEmbeddingVector(raw: ArrayLike<number>): number[] {
  const isUint16 = raw instanceof Uint16Array
  const vec = new Array<number>(raw.length)
  let normSq = 0
  for (let i = 0; i < raw.length; i++) {
    const val = isUint16 ? float16BitsToFloat32(raw[i]) : Number(raw[i])
    vec[i] = Number.isFinite(val) ? val : 0
    normSq += vec[i] * vec[i]
  }
  const norm = Math.sqrt(normSq)
  if (norm > 1e-12) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] = Number((vec[i] / norm).toFixed(6))
    }
  }
  return vec
}

/**
 * Compute (or retrieve from SHA-256 cache) the 768-dim L2-normalized CSD style embedding
 * for a raw image buffer.
 */
export async function computeCsdStyleEmbedding(
  imageBuffer: Buffer,
  options?: { isPixel?: boolean; hintExt?: string; signal?: AbortSignal }
): Promise<number[]> {
  loadEmbeddingDiskCache()
  const isPixel = Boolean(options?.isPixel)
  const cacheKey = `${crypto.createHash('sha256').update(imageBuffer).digest('hex').slice(0, 24)}:${isPixel ? 'px' : 'hd'}`
  const cached = embeddingCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const decoded = await decodeImageBufferToRgba(imageBuffer, options?.hintExt)
  const chw = preprocessRgbaForCsd(decoded.rgba, decoded.width, decoded.height, { isPixel })
  const { ort, session } = await getOrCreateSession(options?.signal)
  const inputName = session.inputNames[0] || 'input'
  const outputName = session.outputNames.includes('style_output')
    ? 'style_output'
    : session.outputNames[session.outputNames.length - 1]
  const inputTensor = buildFloat16InputTensor(ort, chw)
  const outputs = await session.run({ [inputName]: inputTensor }, [outputName])
  const outTensor = outputs[outputName]
  if (!outTensor || !outTensor.data) {
    throw new Error(`CSD 模型未返回有效的风格向量输出（${outputName}）。`)
  }
  const vec = normalizeEmbeddingVector(outTensor.data as ArrayLike<number>)
  if (vec.length !== CSD_STYLE_DIM) {
    throw new Error(`CSD 风格向量维度异常：期望 ${CSD_STYLE_DIM}，实际 ${vec.length}。`)
  }

  embeddingCache.set(cacheKey, vec)
  saveEmbeddingDiskCache()
  return vec
}

export interface CsdScoreResult {
  score: number | null
  refCount: number
  status: StyleCsdScoreStatus
  error?: string | null
}

/**
 * Score one generated image against same-category reference image buffers using CSD.
 * - Returns `disabled` (without touching the ONNX model) when user turned CSD off in Settings.
 * - Returns `no_category_refs` when `referenceBuffers` is empty.
 * - Returns `failed` with explicit `error` message when enabled but download/inference fails.
 */
export async function scoreImageAgainstReferences(params: {
  candidateBuffer: Buffer
  referenceBuffers: readonly { buffer: Buffer; hintExt?: string }[]
  isPixel?: boolean
  enabled?: boolean
  signal?: AbortSignal
  computeEmbedding?: typeof computeCsdStyleEmbedding
}): Promise<CsdScoreResult> {
  const enabled = params.enabled ?? isCsdScoringEnabled()
  if (!enabled) {
    return { score: null, refCount: params.referenceBuffers.length, status: 'disabled', error: null }
  }
  if (params.referenceBuffers.length === 0) {
    return { score: null, refCount: 0, status: 'no_category_refs', error: null }
  }

  const embed = params.computeEmbedding ?? computeCsdStyleEmbedding
  try {
    const candidateVec = await embed(params.candidateBuffer, {
      isPixel: params.isPixel,
      hintExt: '.png',
      signal: params.signal,
    })
    const refVecs: number[][] = []
    for (const ref of params.referenceBuffers) {
      refVecs.push(
        await embed(ref.buffer, {
          isPixel: params.isPixel,
          hintExt: ref.hintExt,
          signal: params.signal,
        })
      )
    }

    // Average normalized reference style centroid & individual similarities -> average cosine
    let simSum = 0
    for (const rv of refVecs) {
      simSum += cosineSimilarity(candidateVec, rv)
    }
    const meanCos = simSum / refVecs.length
    return {
      score: cosineToScore100(meanCos),
      refCount: refVecs.length,
      status: 'scored',
      error: null,
    }
  } catch (err) {
    if (isAbortError(err) || params.signal?.aborted) {
      throw err
    }
    const message = redactSensitiveText(err instanceof Error ? err.message : String(err))
    console.error(`[CSD] Similarity scoring failed: ${message}`)
    return {
      score: null,
      refCount: params.referenceBuffers.length,
      status: 'failed',
      error: message,
    }
  }
}

/** Test-only helper to isolate model/cache paths and clear lazy runtime state. */
export async function configureCsdPathsForTest(opts?: {
  modelPath?: string | null
  embeddingCachePath?: string | null
}): Promise<void> {
  if (activeSession) {
    try {
      await activeSession.release()
    } catch {
      // Ignore release errors
    }
    activeSession = null
  }
  sessionLoadingPromise = null
  activeDownloadPromise = null
  diskCacheLoaded = false
  embeddingCache.clear()
  modelPathOverride = opts?.modelPath ?? null
  embeddingCachePathOverride = opts?.embeddingCachePath ?? null
  downloadState = {
    state: 'not_downloaded',
    downloadedBytes: 0,
    totalBytes: 0,
    error: null,
    updatedAt: new Date().toISOString(),
  }
}
