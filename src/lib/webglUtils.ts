/**
 * Shared WebGL / WebGL2 shader compilation helpers used by
 * `src/lib/mannequinWebGL.ts` and `src/lib/relight2d.ts`.
 */

export function compileWebGLShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string,
  label = 'WebGL'
): WebGLShader {
  const sh = gl.createShader(type)
  if (!sh) throw new Error(`${label} createShader failed`)
  gl.shaderSource(sh, source)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'unknown'
    gl.deleteShader(sh)
    throw new Error(`${label} shader compile failed: ${info}`)
  }
  return sh
}

export function tryCompileWebGLShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string,
  label = 'WebGL'
): WebGLShader | null {
  try {
    return compileWebGLShader(gl, type, source, label)
  } catch (err) {
    console.warn(`[${label}]`, err)
    return null
  }
}
