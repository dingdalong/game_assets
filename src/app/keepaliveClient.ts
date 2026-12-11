/**
 * Safe `fetch(..., { keepalive: true })` JSON sender for browser `pagehide` handlers.
 *
 * Browsers enforce a strict 64 KiB (65,536 bytes) total body+overhead cap across in-flight
 * keepalive requests; exceeding it rejects the fetch asynchronously and silently drops edits.
 * This helper measures exact UTF-8 byte length before sending, automatically degrades to a
 * smaller `fallbackPayload` when over `KEEPALIVE_SAFE_BYTES` (60 KiB), logs warnings if
 * skipped or rejected, and never mutates caller dirty flags prematurely (preserving BFCache).
 */

export const KEEPALIVE_SAFE_BYTES = 60 * 1024

export interface SendKeepaliveJsonOptions {
  headers?: Record<string, string>
  /** Smaller fallback payload attempted automatically when primary payload exceeds 60 KiB. */
  fallbackPayload?: unknown
  /** Diagnostic label shown in console warnings. */
  label?: string
  /** Optional fetch implementation override (for unit tests). */
  fetchFn?: typeof fetch
  /** Optional custom byte cap override (default `KEEPALIVE_SAFE_BYTES`). */
  maxBytes?: number
}

export interface SendKeepaliveJsonResult {
  sent: boolean
  usedFallback: boolean
  byteLength: number
}

const textEncoder = new TextEncoder()

export function measureUtf8Bytes(text: string): number {
  return textEncoder.encode(text).byteLength
}

export function sendKeepaliveJson(
  url: string,
  payload: unknown,
  options: SendKeepaliveJsonOptions = {}
): SendKeepaliveJsonResult {
  const maxBytes = options.maxBytes ?? KEEPALIVE_SAFE_BYTES
  const label = options.label || url
  const fetchImpl = options.fetchFn ?? fetch

  let body: string
  try {
    body = JSON.stringify(payload)
  } catch (err) {
    console.warn(`[keepaliveClient] Failed to serialize payload for ${label}:`, err)
    return { sent: false, usedFallback: false, byteLength: 0 }
  }

  let byteLength = measureUtf8Bytes(body)
  let usedFallback = false

  if (byteLength > maxBytes) {
    if (options.fallbackPayload !== undefined) {
      try {
        const fallbackBody = JSON.stringify(options.fallbackPayload)
        const fallbackBytes = measureUtf8Bytes(fallbackBody)
        if (fallbackBytes <= maxBytes) {
          console.warn(
            `[keepaliveClient] Payload for ${label} (${byteLength}B) exceeded ${maxBytes}B keepalive limit; falling back to slim payload (${fallbackBytes}B).`
          )
          body = fallbackBody
          byteLength = fallbackBytes
          usedFallback = true
        } else {
          console.warn(
            `[keepaliveClient] Both primary (${byteLength}B) and fallback (${fallbackBytes}B) payloads for ${label} exceeded ${maxBytes}B keepalive limit; skipping pagehide send.`
          )
          return { sent: false, usedFallback: false, byteLength }
        }
      } catch (err) {
        console.warn(`[keepaliveClient] Failed to serialize fallback payload for ${label}:`, err)
        return { sent: false, usedFallback: false, byteLength }
      }
    } else {
      console.warn(
        `[keepaliveClient] Payload for ${label} (${byteLength}B) exceeded ${maxBytes}B keepalive limit with no fallback; skipping pagehide send.`
      )
      return { sent: false, usedFallback: false, byteLength }
    }
  }

  try {
    const req = fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body,
      keepalive: true,
    })
    void Promise.resolve(req).catch((err) => {
      console.warn(`[keepaliveClient] Keepalive flush rejected for ${label}:`, err)
    })
    return { sent: true, usedFallback, byteLength }
  } catch (err) {
    console.warn(`[keepaliveClient] Keepalive flush threw synchronously for ${label}:`, err)
    return { sent: false, usedFallback, byteLength }
  }
}
