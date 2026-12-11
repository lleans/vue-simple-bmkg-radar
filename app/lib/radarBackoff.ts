// Back-off decisions for API rate limits (HTTP 429), kept pure for unit tests.
// The API answers 429 with a Retry-After header (seconds); the map then pauses
// all radar requests until that deadline instead of retrying.

/** Pause used when the 429 carries no usable Retry-After. */
export const DEFAULT_BACKOFF_SECONDS = 30

/** Longest pause honoured, whatever the server asks for. */
export const MAX_BACKOFF_SECONDS = 300

/**
 * Seconds to wait from a Retry-After value: integer seconds or an HTTP date,
 * rounded up. Null when missing or unparsable; a past date gives 0.
 */
export function parseRetryAfterSeconds(value: string | null | undefined, nowMs: number): number | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (/^\d+$/.test(trimmed)) return Number(trimmed)
  if (/^[+-]?\d/.test(trimmed)) return null
  const at = Date.parse(trimmed)
  if (Number.isNaN(at)) return null
  return Math.max(0, Math.ceil((at - nowMs) / 1000))
}

/** The time (ms) until which requests stay paused: 1 s to 300 s, default 30 s. */
export function backoffUntil(nowMs: number, retryAfterSeconds: number | null): number {
  const seconds = Math.min(MAX_BACKOFF_SECONDS, Math.max(1, retryAfterSeconds ?? DEFAULT_BACKOFF_SECONDS))
  return nowMs + 1000 * seconds
}

/** True when a fetch error is an HTTP 429. */
export function isRateLimited(error: unknown): boolean {
  if (error == null || typeof error !== 'object') return false
  const e = error as { status?: unknown, statusCode?: unknown }
  return e.status === 429 || e.statusCode === 429
}
