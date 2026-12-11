// Tests for the 429 back-off decisions (lib/radarBackoff.ts): parsing
// Retry-After, the clamped pause deadline, and spotting a rate-limit error.
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BACKOFF_SECONDS,
  MAX_BACKOFF_SECONDS,
  backoffUntil,
  isRateLimited,
  parseRetryAfterSeconds,
} from './radarBackoff'

const n = 1_800_000_000_000

describe('parseRetryAfterSeconds', () => {
  it('reads integer seconds', () => {
    expect(parseRetryAfterSeconds('30', n)).toBe(30)
    expect(parseRetryAfterSeconds('0', n)).toBe(0)
  })

  it('returns null for missing or unusable values', () => {
    for (const v of ['-5', 'abc', '', null, undefined]) {
      expect(parseRetryAfterSeconds(v, n)).toBeNull()
    }
  })

  it('reads an HTTP date relative to now', () => {
    expect(parseRetryAfterSeconds(new Date(n + 45_000).toUTCString(), n)).toBe(45)
  })

  it('treats a past HTTP date as 0', () => {
    expect(parseRetryAfterSeconds(new Date(n - 60_000).toUTCString(), n)).toBe(0)
  })
})

describe('backoffUntil', () => {
  it('uses the defaults and clamps to 1 s .. 300 s', () => {
    expect(DEFAULT_BACKOFF_SECONDS).toBe(30)
    expect(MAX_BACKOFF_SECONDS).toBe(300)
    expect(backoffUntil(n, 0)).toBe(n + 1000)
    expect(backoffUntil(n, null)).toBe(n + 30_000)
    expect(backoffUntil(n, 99999)).toBe(n + 300_000)
    expect(backoffUntil(n, 20)).toBe(n + 20_000)
  })
})

describe('isRateLimited', () => {
  it('is true for status or statusCode 429', () => {
    expect(isRateLimited({ status: 429 })).toBe(true)
    expect(isRateLimited({ statusCode: 429 })).toBe(true)
  })

  it('is false for anything else', () => {
    expect(isRateLimited({ status: 503 })).toBe(false)
    expect(isRateLimited(new Error('x'))).toBe(false)
    expect(isRateLimited(null)).toBe(false)
    expect(isRateLimited(undefined)).toBe(false)
  })
})
