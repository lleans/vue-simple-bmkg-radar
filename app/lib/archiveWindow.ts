// Request rules of the archive viewer, kept pure so they can be unit tested.

import type { ImageResolution, RadarFrame } from '~/composables/useRadarApi'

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

const TICK_MS = 5 * 60_000
// Stations scan every 5 to 10 minutes: older than this is a gap in the data,
// and a tick just before the first scan of the window may still show it.
const FRAME_MAX_AGE_MS = 30 * 60_000
const FIRST_FRAME_LEAD_MS = 10 * 60_000

/** The seek bar steps of a window: every 5 minutes, ending on its end. */
export function archiveTicks(startMs: number, endMs: number): number[] {
  const count = Math.floor((endMs - startMs) / TICK_MS)
  return Array.from({ length: count + 1 }, (_, i) => endMs - (count - i) * TICK_MS)
}

/** A station's frame at a tick. `frames` are ordered oldest first. */
export function archiveFrameAt(frames: readonly RadarFrame[], tickMs: number): RadarFrame | null {
  let chosen: RadarFrame | null = null
  for (const f of frames) {
    if (Date.parse(f.time_utc) > tickMs) break
    chosen = f
  }
  if (chosen) return tickMs - Date.parse(chosen.time_utc) <= FRAME_MAX_AGE_MS ? chosen : null
  const first = frames[0]
  return first && Date.parse(first.time_utc) - tickMs <= FIRST_FRAME_LEAD_MS ? first : null
}
