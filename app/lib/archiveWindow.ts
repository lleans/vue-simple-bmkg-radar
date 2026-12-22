// Request rules of the archive viewer, kept pure so they can be unit tested.

import type { ImageResolution } from '~/composables/useRadarApi'

// The proxy only serves the last 48 hours and checks that when the request
// arrives, so the oldest start stays a little inside the limit.
const HISTORY_MS = 48 * 3_600_000
const HISTORY_MARGIN_MS = 2 * 60_000

/**
 * The window of `hours` ending at `endsAtMs`, moved as a whole to stay between
 * the 48 h limit and now.
 */
export function archiveWindow(hours: number, endsAtMs: number, nowMs: number): { startMs: number, endMs: number } {
  const floor = (ms: number) => Math.floor(ms / 60_000) * 60_000
  const length = hours * 3_600_000
  const now = floor(nowMs)
  const earliest = now - HISTORY_MS + HISTORY_MARGIN_MS
  const endMs = Math.min(now, Math.max(floor(endsAtMs), earliest + length))
  return { startMs: endMs - length, endMs }
}

/**
 * A 24 h window holds some 240 frames. Full-resolution ones (4084 px) are too
 * heavy to scrub, and they are drawn at about 1024 px anyway.
 */
export function archiveResolution(resolution: ImageResolution): ImageResolution {
  return resolution === 'full' ? 'high' : resolution
}
