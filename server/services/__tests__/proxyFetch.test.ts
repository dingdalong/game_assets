import { getEventListeners } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { createProxyAwareFetch } from '../proxyFetch.js'

const activeServers = new Set<http.Server>()
const activeSockets = new Set<import('node:stream').Duplex>()
const activeTimers = new Set<NodeJS.Timeout>()

async function listenLocalServer(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler)
  activeServers.add(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}` }
}

afterEach(async () => {
  for (const timer of activeTimers) {
    clearTimeout(timer)
  }
  activeTimers.clear()
  for (const sock of activeSockets) {
    sock.destroy()
  }
  activeSockets.clear()
  for (const server of activeServers) {
    server.closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  activeServers.clear()
})

describe('createProxyAwareFetch abort and lifecycle handling', () => {
  it('aborts an in-flight slow streaming response mid-body, closes server socket, and removes abort listener', async () => {
    let resolveServerClosed!: () => void
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve
    })

    const { baseUrl } = await listenLocalServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.write('chunk-1\n')
      const slowTimer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.write('chunk-2-never-sent\n')
          res.end()
        }
      }, 10_000)
      activeTimers.add(slowTimer)
      const onClose = () => {
        clearTimeout(slowTimer)
        activeTimers.delete(slowTimer)
        resolveServerClosed()
      }
      req.once('close', onClose)
      res.once('close', onClose)
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const response = await proxyFetch(`${baseUrl}/stream`, { signal: controller.signal })

    expect(response.status).toBe(200)
    // Abort listener MUST still be attached after response headers arrive
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)

    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(first.done).toBe(false)
    expect(Buffer.from(first.value!).toString('utf8')).toBe('chunk-1\n')
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)

    const startedAbortAt = Date.now()
    const nextReadPromise = reader.read()
    controller.abort()

    await expect(nextReadPromise).rejects.toMatchObject({ name: 'AbortError' })
    await serverClosed
    expect(Date.now() - startedAbortAt).toBeLessThan(1500)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('rejects response.text() immediately with AbortError when aborted mid-stream', async () => {
    let resolveServerClosed!: () => void
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve
    })

    const { baseUrl } = await listenLocalServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('partial-')
      const slowTimer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) res.end('tail')
      }, 10_000)
      activeTimers.add(slowTimer)
      req.once('close', () => {
        clearTimeout(slowTimer)
        activeTimers.delete(slowTimer)
        resolveServerClosed()
      })
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const response = await proxyFetch(`${baseUrl}/slow-text`, { signal: controller.signal })
    const textPromise = response.text()

    const abortTimer = setTimeout(() => controller.abort('user cancelled'), 40)
    activeTimers.add(abortTimer)

    await expect(textPromise).rejects.toMatchObject({
      name: 'AbortError',
      message: 'user cancelled',
    })
    await serverClosed
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('cleans up abort listener after a streaming response completes normally', async () => {
    const { baseUrl } = await listenLocalServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('hello ')
      const t = setTimeout(() => {
        res.end('world')
      }, 20)
      activeTimers.add(t)
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const response = await proxyFetch(`${baseUrl}/complete`, { signal: controller.signal })
    const text = await response.text()

    expect(text).toBe('hello world')
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('cleans up abort listener for 204 no-body responses', async () => {
    const { baseUrl } = await listenLocalServer((_req, res) => {
      res.writeHead(204)
      res.end()
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const response = await proxyFetch(`${baseUrl}/empty`, { signal: controller.signal })

    expect(response.status).toBe(204)
    await new Promise((r) => setTimeout(r, 20))
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('aborts promptly before response headers arrive and cleans up listener', async () => {
    let resolveServerClosed!: () => void
    const serverClosed = new Promise<void>((resolve) => {
      resolveServerClosed = resolve
    })

    const { baseUrl } = await listenLocalServer((req, res) => {
      const slowTimer = setTimeout(() => {
        if (!res.destroyed && !res.writableEnded) {
          res.writeHead(200)
          res.end('late')
        }
      }, 10_000)
      activeTimers.add(slowTimer)
      req.once('close', () => {
        clearTimeout(slowTimer)
        activeTimers.delete(slowTimer)
        resolveServerClosed()
      })
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const fetchPromise = proxyFetch(`${baseUrl}/hang-headers`, { signal: controller.signal })

    const abortTimer = setTimeout(() => controller.abort(), 40)
    activeTimers.add(abortTimer)

    await expect(fetchPromise).rejects.toMatchObject({ name: 'AbortError' })
    await serverClosed
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('fails immediately without hitting server when signal is already aborted', async () => {
    let hits = 0
    const { baseUrl } = await listenLocalServer((_req, res) => {
      hits++
      res.writeHead(200)
      res.end('ok')
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    controller.abort()

    await expect(
      proxyFetch(`${baseUrl}/never`, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(hits).toBe(0)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('aborts an in-progress HTTP CONNECT tunnel handshake cleanly without leaking listeners', async () => {
    let resolveConnectReceived!: () => void
    let resolveConnectClosed!: () => void
    const connectReceived = new Promise<void>((resolve) => {
      resolveConnectReceived = resolve
    })
    const connectClosed = new Promise<void>((resolve) => {
      resolveConnectClosed = resolve
    })

    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(400)
      res.end()
    })
    proxyServer.on('connect', (_req, clientSocket) => {
      activeSockets.add(clientSocket)
      clientSocket.resume()
      resolveConnectReceived()
      // http.Server enables allowHalfOpen by default; close server side when client FIN arrives
      clientSocket.once('end', () => clientSocket.destroy())
      clientSocket.once('close', () => {
        activeSockets.delete(clientSocket)
        resolveConnectClosed()
      })
    })
    activeServers.add(proxyServer)
    await new Promise<void>((resolve, reject) => {
      proxyServer.once('error', reject)
      proxyServer.listen(0, '127.0.0.1', () => {
        proxyServer.off('error', reject)
        resolve()
      })
    })
    const { port } = proxyServer.address() as AddressInfo

    const proxyFetch = createProxyAwareFetch({ proxyUrl: `http://127.0.0.1:${port}` })
    const controller = new AbortController()
    const fetchPromise = proxyFetch('https://example.invalid/slow-connect', {
      signal: controller.signal,
    })

    await connectReceived
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)
    controller.abort()

    await expect(fetchPromise).rejects.toMatchObject({ name: 'AbortError' })
    await connectClosed
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('follows 302 redirects (including relative Location) and cleans up listeners', async () => {
    const seenPaths: string[] = []
    const { baseUrl } = await listenLocalServer((req, res) => {
      seenPaths.push(req.url || '/')
      if (req.url === '/start') {
        res.writeHead(302, { location: '/hop-2' })
        res.end('redirecting')
        return
      }
      if (req.url === '/hop-2') {
        res.writeHead(307, { location: `${baseUrl}/final` })
        res.end('')
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('downloaded-payload')
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null })
    const controller = new AbortController()
    const response = await proxyFetch(`${baseUrl}/start`, { signal: controller.signal })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('downloaded-payload')
    expect(seenPaths).toEqual(['/start', '/hop-2', '/final'])
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('strips Authorization header on cross-origin redirect and respects maxRedirects', async () => {
    let finalAuthHeader: string | undefined
    const targetServer = await listenLocalServer((req, res) => {
      finalAuthHeader = req.headers.authorization
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })

    const originServer = await listenLocalServer((req, res) => {
      if (req.url === '/loop') {
        res.writeHead(302, { location: '/loop' })
        res.end()
        return
      }
      res.writeHead(302, { location: `${targetServer.baseUrl}/file` })
      res.end()
    })

    const proxyFetch = createProxyAwareFetch({ proxyUrl: null, maxRedirects: 2 })
    const res = await proxyFetch(`${originServer.baseUrl}/auth-redirect`, {
      headers: { Authorization: 'Bearer secret-token' },
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('ok')
    expect(finalAuthHeader).toBeUndefined()

    await expect(proxyFetch(`${originServer.baseUrl}/loop`)).rejects.toThrow(/TOO_MANY_REDIRECTS/)
  })
})
