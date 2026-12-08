/**
 * Zero-dependency 60fps WebGL renderer for the shared CC0 13,743-triangle humanoid mannequin mesh.
 * Reuses `shared/mannequinMesh.ts` so the live browser 3D preview matches the backend 720p
 * Omni reference MP4 pixel-for-pixel in geometry, pose, framing, and 3-point studio clay shading.
 */

import type { Direction8, PerspectiveMode } from '@shared/types'
import type { SkeletonClip } from '@shared/skeletonCore'
import {
  createMannequinSkinScratch,
  matchClipToMannequinRig,
  parseMannequinMeshGlb,
  skinMannequinFrame,
  type LoadedMannequinMesh,
  type MannequinFrameResult,
  type MannequinSkinScratch,
} from '@shared/mannequinMesh'

let sharedMeshPromise: Promise<LoadedMannequinMesh | null> | null = null
let cachedBrowserMesh: LoadedMannequinMesh | null | undefined

/**
 * Fetch and parse `/api/motions/mannequin-mesh` once per browser session.
 */
export function loadBrowserMannequinMesh(): Promise<LoadedMannequinMesh | null> {
  if (cachedBrowserMesh !== undefined) {
    return Promise.resolve(cachedBrowserMesh)
  }
  if (!sharedMeshPromise) {
    sharedMeshPromise = fetch('/api/motions/mannequin-mesh')
      .then((resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        return resp.arrayBuffer()
      })
      .then((buf) => {
        const parsed = parseMannequinMeshGlb(new Uint8Array(buf))
        cachedBrowserMesh = parsed
        return parsed
      })
      .catch((err) => {
        console.warn('[mannequinWebGL] Failed to load shared mannequin mesh, falling back:', err)
        sharedMeshPromise = null
        return null
      })
  }
  return sharedMeshPromise
}

export function getCachedBrowserMannequinMesh(): LoadedMannequinMesh | null {
  return cachedBrowserMesh ?? null
}

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aCol;
varying vec3 vCol;
void main() {
  vCol = aCol;
  gl_Position = vec4(aPos, 1.0);
}
`

const FRAG_SRC = `
precision mediump float;
varying vec3 vCol;
void main() {
  gl_FragColor = vec4(vCol, 1.0);
}
`

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const sh = gl.createShader(type)
  if (!sh) return null
  gl.shaderSource(sh, source)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.warn('[mannequinWebGL] Shader compile error:', gl.getShaderInfoLog(sh))
    gl.deleteShader(sh)
    return null
  }
  return sh
}

class SharedMannequinWebGLRenderer {
  private canvas: HTMLCanvasElement
  private gl: WebGLRenderingContext | null = null
  private program: WebGLProgram | null = null
  private aPos = -1
  private aCol = -1
  private vbo: WebGLBuffer | null = null
  private ibo: WebGLBuffer | null = null
  private boundMesh: LoadedMannequinMesh | null = null
  private scratch: MannequinSkinScratch | null = null
  private vertData: Float32Array | null = null
  private indexCount = 0
  private contextLost = false

  constructor() {
    this.canvas = document.createElement('canvas')
    this.canvas.width = 640
    this.canvas.height = 360
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      this.contextLost = true
      this.gl = null
      this.boundMesh = null
    })
    this.initContext()
  }

  private initContext(): boolean {
    if (this.gl && !this.contextLost) return true
    const gl =
      (this.canvas.getContext('webgl', {
        alpha: true,
        antialias: true,
        depth: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
      }) as WebGLRenderingContext | null) ||
      (this.canvas.getContext('experimental-webgl', {
        alpha: true,
        antialias: true,
        depth: true,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
      }) as WebGLRenderingContext | null)

    if (!gl) return false

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
    if (!vs || !fs) return false

    const prog = gl.createProgram()
    if (!prog) return false
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    gl.deleteShader(vs)
    gl.deleteShader(fs)

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[mannequinWebGL] Program link error:', gl.getProgramInfoLog(prog))
      gl.deleteProgram(prog)
      return false
    }

    this.gl = gl
    this.program = prog
    this.aPos = gl.getAttribLocation(prog, 'aPos')
    this.aCol = gl.getAttribLocation(prog, 'aCol')
    this.vbo = gl.createBuffer()
    this.ibo = gl.createBuffer()
    this.contextLost = false
    this.boundMesh = null
    return true
  }

  private bindMesh(mesh: LoadedMannequinMesh): boolean {
    const gl = this.gl
    if (!gl || !this.vbo || !this.ibo) return false
    if (this.boundMesh === mesh) return true
    if (mesh.totalVertices > 65535) return false

    let totalIndices = 0
    for (const p of mesh.primitives) totalIndices += p.indices.length
    const mergedIndices = new Uint16Array(totalIndices)
    let vOff = 0
    let iOff = 0
    for (const p of mesh.primitives) {
      for (let i = 0; i < p.indices.length; i++) {
        mergedIndices[iOff++] = p.indices[i] + vOff
      }
      vOff += p.vertexCount
    }

    this.vertData = new Float32Array(mesh.totalVertices * 6)
    this.scratch = createMannequinSkinScratch(mesh)
    this.indexCount = totalIndices

    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo)
    gl.bufferData(gl.ARRAY_BUFFER, this.vertData.byteLength, gl.DYNAMIC_DRAW)

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mergedIndices, gl.STATIC_DRAW)

    this.boundMesh = mesh
    return true
  }

  render(params: {
    mesh: LoadedMannequinMesh
    clip: SkeletonClip
    jointToNode: Int32Array
    timeSec: number
    width: number
    height: number
    direction: Direction8
    perspective: PerspectiveMode
    yawOffsetDeg: number
  }): { canvas: HTMLCanvasElement; frame: MannequinFrameResult } | null {
    if (!this.initContext() || !this.gl || !this.program || !this.vbo || !this.ibo) {
      return null
    }
    if (!this.bindMesh(params.mesh) || !this.vertData || !this.scratch) {
      return null
    }

    const { width, height } = params
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }

    const frame = skinMannequinFrame({
      mesh: params.mesh,
      clip: params.clip,
      jointToNode: params.jointToNode,
      timeSec: params.timeSec,
      width,
      height,
      direction: params.direction,
      perspective: params.perspective,
      yawOffsetDeg: params.yawOffsetDeg,
      lockRootXZ: true,
      heightFill: 0.68,
      scratch: this.scratch,
    })

    const out = this.vertData
    const invW2 = 2 / Math.max(1, width)
    const invH2 = 2 / Math.max(1, height)
    const inv255 = 1 / 255
    let ptr = 0

    for (const prim of frame.primitives) {
      const { sx, sy, sz, vr, vg, vb, vertexCount } = prim
      for (let i = 0; i < vertexCount; i++) {
        out[ptr++] = sx[i] * invW2 - 1
        out[ptr++] = 1 - sy[i] * invH2
        let ndcZ = -sz[i] * 0.35
        if (ndcZ < -0.99) ndcZ = -0.99
        else if (ndcZ > 0.99) ndcZ = 0.99
        out[ptr++] = ndcZ
        out[ptr++] = vr[i] * inv255
        out[ptr++] = vg[i] * inv255
        out[ptr++] = vb[i] * inv255
      }
    }

    const gl = this.gl
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LESS)
    gl.enable(gl.CULL_FACE)
    gl.frontFace(gl.CCW)
    gl.cullFace(gl.BACK)

    gl.useProgram(this.program)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, out)

    const stride = 6 * 4
    gl.enableVertexAttribArray(this.aPos)
    gl.vertexAttribPointer(this.aPos, 3, gl.FLOAT, false, stride, 0)
    gl.enableVertexAttribArray(this.aCol)
    gl.vertexAttribPointer(this.aCol, 3, gl.FLOAT, false, stride, 3 * 4)

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo)
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0)

    return { canvas: this.canvas, frame }
  }
}

let sharedRenderer: SharedMannequinWebGLRenderer | null | undefined

/**
 * Render one anti-aliased WebGL frame of the 13,743-triangle mannequin onto the shared offscreen canvas.
 * Returns `null` if WebGL is unavailable or `clip` does not match the mannequin rig.
 */
export function renderMannequinWebGLFrame(params: {
  mesh: LoadedMannequinMesh
  clip: SkeletonClip
  jointToNode: Int32Array | null
  timeSec: number
  width: number
  height: number
  direction: Direction8
  perspective: PerspectiveMode
  yawOffsetDeg: number
}): { canvas: HTMLCanvasElement; frame: MannequinFrameResult } | null {
  if (!params.jointToNode) return null
  if (sharedRenderer === undefined) {
    try {
      sharedRenderer = new SharedMannequinWebGLRenderer()
    } catch {
      sharedRenderer = null
    }
  }
  if (!sharedRenderer) return null
  return sharedRenderer.render({
    ...params,
    jointToNode: params.jointToNode,
  })
}

const rigMatchCache = new WeakMap<SkeletonClip, Int32Array | null>()

export function getCachedRigMatch(
  mesh: LoadedMannequinMesh | null,
  clip: SkeletonClip | null
): Int32Array | null {
  if (!mesh || !clip) return null
  if (rigMatchCache.has(clip)) return rigMatchCache.get(clip) ?? null
  const matched = matchClipToMannequinRig(mesh, clip)
  rigMatchCache.set(clip, matched)
  return matched
}
