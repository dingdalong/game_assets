import { execFileSync } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import type { NetworkProxyStatus, ProxySource } from '../../shared/types.js'

const MACOS_PROXY_CACHE_TTL_MS = 10_000
export const DEFAULT_CONNECT_TIMEOUT_MS = 8_000

let macOsProxyCache: { checkedAt: number; proxyUrl: string | null } | null = null

export function invalidateMacOsProxyCache(): void {
  macOsProxyCache = null
}

/**
 * Normalize and validate a user- or env-provided proxy URL.
 * Accepts '' (auto), 'direct'/'none' (force direct), '127.0.0.1:7897' (auto-prefixed http://),
 * or a valid http:// / https:// URL.
 */
export function normalizeProxyInput(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()
  if (lower === 'direct' || lower === 'none') return 'direct'

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    throw new Error(`代理地址格式无效：「${trimmed}」，示例：http://127.0.0.1:7897`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `暂仅支持 HTTP / HTTPS 代理协议（例如 http://127.0.0.1:7897），当前为：${parsed.protocol}`
    )
  }
  if (!parsed.hostname) {
    throw new Error(`代理地址缺少主机名：「${trimmed}」`)
  }
  return parsed.toString().replace(/\/$/, '')
}

/**
 * Mask credentials in a proxy URL before logging or returning to UI.
 */
export function maskProxyUrl(proxyUrl: string): string {
  try {
    const parsed = new URL(proxyUrl)
    if (parsed.username || parsed.password) {
      parsed.username = '***'
      parsed.password = '***'
    }
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return proxyUrl
  }
}

/**
 * Parse macOS `scutil --proxy` output and return the active HTTP(S) proxy URL if enabled.
 */
export function parseMacOsScutilProxy(stdout: string): string | null {
  const kv: Record<string, string> = {}
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/)
    if (m) kv[m[1]] = m[2]
  }
  if (kv.HTTPSEnable === '1' && kv.HTTPSProxy && kv.HTTPSPort) {
    return `http://${kv.HTTPSProxy}:${kv.HTTPSPort}`
  }
  if (kv.HTTPEnable === '1' && kv.HTTPProxy && kv.HTTPPort) {
    return `http://${kv.HTTPProxy}:${kv.HTTPPort}`
  }
  return null
}

function detectMacOsSystemProxy(): string | null {
  if (process.platform !== 'darwin') return null
  const now = Date.now()
  if (macOsProxyCache && now - macOsProxyCache.checkedAt < MACOS_PROXY_CACHE_TTL_MS) {
    return macOsProxyCache.proxyUrl
  }
  try {
    const out = execFileSync('scutil', ['--proxy'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const proxyUrl = parseMacOsScutilProxy(out)
    macOsProxyCache = { checkedAt: now, proxyUrl }
    return proxyUrl
  } catch {
    macOsProxyCache = { checkedAt: now, proxyUrl: null }
    return null
  }
}

function formatEgressLabel(proxyUrl: string | null, source: ProxySource, forcedDirect = false): string {
  if (!proxyUrl) {
    return forcedDirect ? '直连（手动强制直连）' : '直连（未检测到代理）'
  }
  const safe = maskProxyUrl(proxyUrl)
  if (source === 'manual') return `${safe}（手动配置代理）`
  if (source === 'env') return `${safe}（环境变量代理）`
  return `${safe}（自动识别 macOS 系统代理）`
}

/**
 * Resolve effective outbound network proxy using clear precedence:
 * 1. Manual setting (`configuredProxyUrl`: 'direct' or explicit http(s) URL)
 * 2. Environment variables (`HTTPS_PROXY` / `https_proxy` / `HTTP_PROXY` / `http_proxy`)
 * 3. macOS System Proxy (`scutil --proxy`, auto-refreshed every 10s without server restart)
 * 4. Direct connection
 */
export function resolveEffectiveProxy(opts?: {
  configuredProxyUrl?: string
  env?: NodeJS.ProcessEnv
  platform?: string
  readMacOsProxy?: () => string | null
}): NetworkProxyStatus {
  const rawConfigured = (opts?.configuredProxyUrl || '').trim()
  const configuredProxyUrl = rawConfigured ? normalizeProxyInput(rawConfigured) : ''
  const env = opts?.env ?? process.env
  const platform = opts?.platform ?? process.platform

  if (configuredProxyUrl === 'direct') {
    return {
      configuredProxyUrl: 'direct',
      effectiveProxyUrl: null,
      source: 'direct',
      label: formatEgressLabel(null, 'direct', true),
    }
  }
  if (configuredProxyUrl) {
    return {
      configuredProxyUrl,
      effectiveProxyUrl: configuredProxyUrl,
      source: 'manual',
      label: formatEgressLabel(configuredProxyUrl, 'manual'),
    }
  }

  const rawEnvProxy =
    env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || ''
  if (rawEnvProxy.trim()) {
    try {
      const normalized = normalizeProxyInput(rawEnvProxy)
      if (normalized && normalized !== 'direct') {
        return {
          configuredProxyUrl: '',
          effectiveProxyUrl: normalized,
          source: 'env',
          label: formatEgressLabel(normalized, 'env'),
        }
      }
    } catch {
      // Ignore malformed unrelated env proxy and continue fallback
    }
  }

  if (platform === 'darwin') {
    const macProxy = opts?.readMacOsProxy ? opts.readMacOsProxy() : detectMacOsSystemProxy()
    if (macProxy) {
      return {
        configuredProxyUrl: '',
        effectiveProxyUrl: macProxy,
        source: 'macos_system',
        label: formatEgressLabel(macProxy, 'macos_system'),
      }
    }
  }

  return {
    configuredProxyUrl: '',
    effectiveProxyUrl: null,
    source: 'direct',
    label: formatEgressLabel(null, 'direct', false),
  }
}

async function readBodyBuffer(
  input: string | URL | Request,
  init?: RequestInit
): Promise<Buffer | null> {
  if (init && init.body !== undefined) {
    const body = init.body
    if (body === null) return null
    if (typeof body === 'string') return Buffer.from(body, 'utf8')
    if (Buffer.isBuffer(body)) return body
    if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
    if (body instanceof ArrayBuffer) return Buffer.from(body)
    if (ArrayBuffer.isView(body)) {
      return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
    }
    if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8')
    if (body instanceof Blob) return Buffer.from(await body.arrayBuffer())
    if (typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
      const reader = (body as ReadableStream<Uint8Array>).getReader()
      const chunks: Buffer[] = []
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) chunks.push(Buffer.from(value))
      }
      return Buffer.concat(chunks)
    }
    return Buffer.from(String(body), 'utf8')
  }

  if (input instanceof Request && input.body !== null) {
    return Buffer.from(await input.arrayBuffer())
  }
  return null
}

function collectRequestHeaders(
  input: string | URL | Request,
  init?: RequestInit,
  bodyBuf?: Buffer | null
): Record<string, string> {
  const merged = new Headers(input instanceof Request ? input.headers : undefined)
  if (init?.headers) {
    const extra = new Headers(init.headers)
    extra.forEach((value, key) => merged.set(key, value))
  }
  const out: Record<string, string> = {}
  merged.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') return
    out[key] = value
  })
  if (bodyBuf && bodyBuf.length > 0) {
    out['content-length'] = String(bodyBuf.length)
  }
  out.connection = 'close'
  return out
}

function openHttpConnectTunnel(
  proxy: URL,
  targetHost: string,
  targetPort: number,
  connectTimeoutMs: number,
  signal?: AbortSignal | null
): Promise<{ socket: import('node:net').Socket; head: Buffer }> {
  return new Promise((resolve, reject) => {
    const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80)
    const connectHeaders: Record<string, string> = {
      Host: `${targetHost}:${targetPort}`,
    }
    if (proxy.username || proxy.password) {
      const creds = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
      connectHeaders['Proxy-Authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
    }

    const transport = proxy.protocol === 'https:' ? https : http
    let settled = false
    const finish = (err: Error | null, value?: { socket: import('node:net').Socket; head: Buffer }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(value!)
    }

    const req = transport.request({
      hostname: proxy.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: connectHeaders,
      agent: false,
    })

    const onAbort = () => {
      req.destroy()
      const abortErr = new Error('The operation was aborted')
      abortErr.name = 'AbortError'
      finish(abortErr)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const timer = setTimeout(() => {
      req.destroy()
      const err = new Error(
        `PROXY_CONNECT_TIMEOUT: 连接代理 ${maskProxyUrl(proxy.toString())} 超时 (${Math.round(connectTimeoutMs / 1000)}s)`
      )
      finish(err)
    }, connectTimeoutMs)

    req.on('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        finish(
          new Error(
            `PROXY_CONNECT_FAILED: 代理 ${maskProxyUrl(proxy.toString())} 拒绝 CONNECT 隧道 (HTTP ${res.statusCode} ${res.statusMessage || ''})`
          )
        )
        return
      }
      finish(null, { socket, head })
    })

    req.on('error', (err) => {
      const code = (err as NodeJS.ErrnoException).code
      const wrapped = new Error(
        `PROXY_CONNECTION_ERROR (${code || 'ERR'}): 无法连接代理 ${maskProxyUrl(proxy.toString())} — ${err.message}`
      )
      ;(wrapped as { cause?: unknown }).cause = err
      finish(wrapped)
    })

    req.end()
  })
}

function sendNodeRequest(params: {
  target: URL
  method: string
  headers: Record<string, string>
  bodyBuf: Buffer | null
  proxy: URL | null
  tunnelSocket?: import('node:net').Socket
  connectTimeoutMs: number
  signal?: AbortSignal | null
}): Promise<Response> {
  const { target, method, headers, bodyBuf, proxy, tunnelSocket, connectTimeoutMs, signal } = params
  return new Promise((resolve, reject) => {
    const isHttps = target.protocol === 'https:'
    const targetPort = Number(target.port) || (isHttps ? 443 : 80)

    let settled = false
    let connectTimer: NodeJS.Timeout | null = null
    const clearConnectTimer = () => {
      if (connectTimer) {
        clearTimeout(connectTimer)
        connectTimer = null
      }
    }

    const finishError = (err: Error) => {
      if (settled) return
      settled = true
      clearConnectTimer()
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    }

    let req: http.ClientRequest
    if (!isHttps && proxy) {
      // Plain HTTP target forwarded through HTTP(S) proxy
      const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80)
      const fwdHeaders: Record<string, string> = {
        ...headers,
        host: target.host,
      }
      if (proxy.username || proxy.password) {
        const creds = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
        fwdHeaders['proxy-authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
      }
      const transport = proxy.protocol === 'https:' ? https : http
      req = transport.request(
        {
          hostname: proxy.hostname,
          port: proxyPort,
          path: target.toString(),
          method,
          headers: fwdHeaders,
          agent: false,
        },
        onResponse
      )
    } else if (isHttps) {
      const httpsOpts: https.RequestOptions & { socket?: import('node:net').Socket } = {
        hostname: target.hostname,
        port: targetPort,
        servername: target.hostname,
        path: target.pathname + target.search,
        method,
        headers: { ...headers, host: target.host },
        socket: tunnelSocket,
        agent: false,
      }
      req = https.request(httpsOpts, onResponse)
    } else {
      req = http.request(
        {
          hostname: target.hostname,
          port: targetPort,
          path: target.pathname + target.search,
          method,
          headers: { ...headers, host: target.host },
          agent: false,
        },
        onResponse
      )
    }

    function onResponse(res: http.IncomingMessage) {
      if (settled) return
      settled = true
      clearConnectTimer()
      signal?.removeEventListener('abort', onAbort)

      const webHeaders = new Headers()
      for (const [key, val] of Object.entries(res.headers)) {
        if (Array.isArray(val)) {
          for (const item of val) webHeaders.append(key, item)
        } else if (val !== undefined) {
          webHeaders.set(key, val)
        }
      }
      const status = res.statusCode || 200
      const noBody = status === 204 || status === 205 || status === 304 || method === 'HEAD'
      const bodyStream = noBody ? null : (Readable.toWeb(res) as ReadableStream)
      resolve(
        new Response(bodyStream, {
          status,
          statusText: res.statusMessage || '',
          headers: webHeaders,
        })
      )
    }

    const onAbort = () => {
      req.destroy()
      tunnelSocket?.destroy()
      const abortErr = new Error('The operation was aborted')
      abortErr.name = 'AbortError'
      finishError(abortErr)
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    // Enforce connect / TLS-handshake timeout ONLY (cleared immediately once connected,
    // so long image/video generations up to several minutes never hit a false client timeout!)
    connectTimer = setTimeout(() => {
      req.destroy()
      tunnelSocket?.destroy()
      const via = proxy ? `代理 ${maskProxyUrl(proxy.toString())}` : '直连'
      finishError(
        new Error(
          `CONNECT_TIMEOUT: 经由${via}连接 ${target.hostname}:${targetPort} 超时 (${Math.round(connectTimeoutMs / 1000)}s)`
        )
      )
    }, connectTimeoutMs)

    req.on('socket', (sock) => {
      if (isHttps) {
        sock.once('secureConnect', clearConnectTimer)
      } else {
        sock.once('connect', clearConnectTimer)
      }
    })

    req.on('error', (err) => {
      tunnelSocket?.destroy()
      const code = (err as NodeJS.ErrnoException).code
      const via = proxy ? `代理 ${maskProxyUrl(proxy.toString())}` : '直连'
      const wrapped = new Error(
        `NETWORK_ERROR (${code || 'ERR'}): 经由${via}请求 ${target.hostname} 失败 — ${err.message}`
      )
      ;(wrapped as { cause?: unknown }).cause = err
      finishError(wrapped)
    })

    if (bodyBuf && bodyBuf.length > 0) {
      req.write(bodyBuf)
    }
    req.end()
  })
}

/**
 * Create a Fetch-compatible transport backed by pure Node `http`/`https` that supports
 * automatic/manual HTTP(S) proxy tunneling via CONNECT and a fast connect/TLS timeout
 * while allowing unlimited response duration for slow Gemini image/video generations.
 */
export function createProxyAwareFetch(options?: {
  proxyUrl?: string | null
  connectTimeoutMs?: number
}): typeof fetch {
  const connectTimeoutMs = options?.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const proxy = options?.proxyUrl ? new URL(options.proxyUrl) : null

  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    const target = new URL(rawUrl)
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const bodyBuf =
      method === 'GET' || method === 'HEAD' ? null : await readBodyBuffer(input, init)
    const headers = collectRequestHeaders(input, init, bodyBuf)

    if (proxy && target.protocol === 'https:') {
      const targetPort = Number(target.port) || 443
      const { socket, head } = await openHttpConnectTunnel(
        proxy,
        target.hostname,
        targetPort,
        connectTimeoutMs,
        signal
      )
      if (head && head.length > 0) {
        socket.unshift(head)
      }
      return sendNodeRequest({
        target,
        method,
        headers,
        bodyBuf,
        proxy,
        tunnelSocket: socket,
        connectTimeoutMs,
        signal,
      })
    }

    return sendNodeRequest({
      target,
      method,
      headers,
      bodyBuf,
      proxy,
      connectTimeoutMs,
      signal,
    })
  }) as typeof fetch
}
