// Pure decision logic for the radar playback timeline and for the refresh on
// tab return. Nothing here touches Vue, timers or the DOM.
//
// The playback is a ONE-SHOT PASS, not a loop. A pass runs from the oldest
// frame to the newest, holds on the newest for a moment and stops there. It
// starts:
//  - on app open;
//  - on a play press (from the current frame, or from the oldest when the
//    playhead is already on the newest, since a pass from there would stop
//    at once);
//  - after a fetch that brings a NEWER newest frame (shouldReplay).
// It never wraps back to frame 0 by itself.
//
// A pass that is requested while the page is busy (the user is scrubbing or
// hovering the timeline, or the tab is hidden, or the map is being dragged) is
// kept PENDING and starts from the oldest frame once the page is free. A
// reduced-motion user never gets a pass: the playhead sits on the newest frame.
//
// The state is a plain object and every step is a function from state to
// state, so the composable (composables/useRadarTimeline.ts) only owns the
// timers and the listeners. See radarTimeline.test.ts for the rules.

import { REST_REFRESH_MS } from './lightningLive'

/** The tab-return refetch of frames and product times runs at most this often. */
export const REFETCH_THROTTLE_MS = 60_000
/** On tab return, lightning REST data older than this is refreshed. */
export const LIGHTNING_STALE_MS = REST_REFRESH_MS

/** The part of a frame this module reads. */
export interface FrameTimed {
  time_utc: string
}

// --- Stepping --------------------------------------------------------------

/**
 * The index after `idx` in a list of `length` frames, or null when `idx` is
 * already the last frame (or there are no frames). There is no wrap: the pass
 * ends at the newest frame instead of starting over.
 */
export function nextIndex(idx: number, length: number): number | null {
  if (!(length > 0) || !Number.isFinite(idx)) return null
  const next = Math.max(0, Math.floor(idx)) + 1
  return next < length ? next : null
}

/** Newest frame time in ms since epoch, or null when there is no usable frame. */
export function newestTimeMs(frames: readonly FrameTimed[]): number | null {
  let newest: number | null = null
  for (const f of frames) {
    const t = Date.parse(f.time_utc)
    if (Number.isFinite(t) && (newest === null || t > newest)) newest = t
  }
  return newest
}

/**
 * True when a fetch brought a NEWER newest frame: the first time any frame is
 * known (prev null), or a strictly later newest time. An unchanged or older
 * newest, or no frames at all, does not replay.
 */
export function shouldReplay(prevNewestMs: number | null, nextNewestMs: number | null): boolean {
  if (nextNewestMs === null) return false
  return prevNewestMs === null || nextNewestMs > prevNewestMs
}

/**
 * The live one-hour window ends at the newest scan itself, so that scan is the
 * last frame and is labelled with its own time. (Flooring it to the 5-minute
 * step hid each scan until the next step, up to 5 minutes late.) A scan that is
 * not newer than the current end, or no scan (0), leaves the end where it is.
 * Used by the capture, the tab-return refresh and the poll.
 */
export function advanceLiveWindowEnd(currentEndMs: number, newestScanMs: number): number {
  if (!(newestScanMs > 0)) return currentEndMs
  return newestScanMs > currentEndMs ? newestScanMs : currentEndMs
}

/** How far ahead of this device's clock a scan may be dated and still be trusted. */
export const MAX_SCAN_AHEAD_MS = 5 * 60_000

/** True when a scan time is too far in the future to be a real observation. */
export function isScanAhead(scanMs: number, nowMs: number): boolean {
  return scanMs > nowMs + MAX_SCAN_AHEAD_MS
}

/**
 * The next end of the live window, given every loaded scan time. BMKG sometimes
 * dates one station's scans in the future (BMA by 88 minutes on 2026-12-24).
 * Following those would leave every healthy station over an hour behind, and so
 * marked "No data". They are ignored, and a window already ending in the future
 * comes back. If every scan is ahead, this device's clock is slow, so they are
 * used as they are. `forecast` is for products whose frames are meant to be ahead.
 */
export function nextLiveWindowEnd(
  currentEndMs: number,
  scanTimesMs: Iterable<number>,
  nowMs: number,
  forecast = false,
): number {
  let newest = 0
  let newestTrusted = 0
  for (const t of scanTimesMs) {
    if (t > newest) newest = t
    if ((forecast || !isScanAhead(t, nowMs)) && t > newestTrusted) newestTrusted = t
  }
  if (!newest) return currentEndMs
  const current = !forecast && isScanAhead(currentEndMs, nowMs) ? 0 : currentEndMs
  return advanceLiveWindowEnd(current, newestTrusted || newest)
}

// --- Refresh on tab return and the periodic poll ---------------------------

/**
 * The proxy answers with `max-age=300` (browser) and `s-maxage=300` (CDN), so a
 * forced refetch under the same URL can return a scan up to 5 min old. A key
 * that changes once per minute makes the browser and CDN miss, at most one
 * origin hit per station per minute.
 */
export const REFRESH_CACHE_SLOT_MS = 60_000

/** Query fragment for forced refreshes (e.g. `&_=28…`); empty for normal loads. */
export function refreshCacheQuery(force: boolean, nowMs: number): string {
  return force ? `&_=${Math.floor(nowMs / REFRESH_CACHE_SLOT_MS)}` : ''
}

/** True when the frame and product refetch may run now (at most once a minute). */
export function shouldRefetchOnReturn(lastRefetchMs: number | null, nowMs: number): boolean {
  return lastRefetchMs === null || nowMs - lastRefetchMs >= REFETCH_THROTTLE_MS
}

/**
 * True when a periodic radar refresh may run now: the page is visible and no
 * previous refresh is still in flight (ticks never stack), and the API has not
 * asked us to pause (HTTP 429).
 */
export function shouldPollRadar(hidden: boolean, inFlight: boolean, paused = false): boolean {
  return !hidden && !inFlight && !paused
}

// --- Resume from the last viewed frame -------------------------------------

/** localStorage key for the timestamp (ms) of the last frame the user viewed. */
export const LAST_FRAME_STORAGE_KEY = 'darma.radar.lastFrame'

/** The part of the Web Storage API this module uses (injected, so it is testable). */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** The stored last-viewed time (ms), or null when missing, unusable or unreadable. */
export function readLastFrameMs(storage: KeyValueStorage | null): number | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(LAST_FRAME_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return null
    const t = Number(raw)
    return Number.isFinite(t) && t > 0 ? t : null
  } catch {
    return null
  }
}

/** Saves the last-viewed time (ms). Never throws: a full or blocked storage just keeps nothing. */
export function writeLastFrameMs(storage: KeyValueStorage | null, ms: number): void {
  if (!storage || !Number.isFinite(ms)) return
  try {
    storage.setItem(LAST_FRAME_STORAGE_KEY, String(ms))
  } catch {
    // Quota, private mode or blocked storage: resume simply starts from the oldest frame.
  }
}

/** Index of the frame whose time is `ms`, or -1 when it is not in the list (or ms is null). */
export function indexOfFrameTime(frames: readonly FrameTimed[], ms: number | null): number {
  if (ms === null) return -1
  for (let i = 0; i < frames.length; i++) {
    if (Date.parse(frames[i]!.time_utc) === ms) return i
  }
  return -1
}

/**
 * Where a pass starts: the index of the last viewed frame when it is still in
 * the list, otherwise the oldest frame (0), including for an empty list.
 */
export function startIndexFor(frames: readonly FrameTimed[], lastViewedMs: number | null): number {
  return Math.max(0, indexOfFrameTime(frames, lastViewedMs))
}

/**
 * True when the lightning REST list is older than `maxAgeMs` (5 min by
 * default). Never fetched counts as stale.
 */
export function shouldRefreshLightningOnReturn(
  lastRestMs: number | null,
  nowMs: number,
  maxAgeMs: number = LIGHTNING_STALE_MS,
): boolean {
  return lastRestMs === null || nowMs - lastRestMs > maxAgeMs
}

// --- The pass state machine ------------------------------------------------

export interface PassState {
  /** Frame on screen. Clamped to the list, never wrapped. */
  idx: number
  /** How many frames the list holds. */
  length: number
  /** Newest frame time last seen (ms), or null with no frames. */
  newest: number | null
  /** A pass is running, or is pending and will start when the page is free. */
  playing: boolean
  /** A replay was asked for and waits for the page to be free. */
  replayPending: boolean
  /** The frame index a pending or running replay starts from (0 = oldest). */
  replayFrom: number
  /** The user is scrubbing or hovering the timeline (or dragging the map). */
  interacting: boolean
  /** The tab is in the background. */
  hidden: boolean
  /** prefers-reduced-motion: no animation, the newest frame is shown. */
  reduced: boolean
}

export function initialPassState(): PassState {
  return {
    idx: 0,
    length: 0,
    newest: null,
    playing: false,
    replayPending: false,
    replayFrom: 0,
    interacting: false,
    hidden: false,
    reduced: false,
  }
}

function lastIndex(length: number): number {
  return Math.max(0, length - 1)
}

function clampIdx(i: number, length: number): number {
  if (length <= 0 || !Number.isFinite(i)) return 0
  return Math.min(Math.max(0, Math.floor(i)), length - 1)
}

/** True while the playhead is allowed to move: a pass runs and the page is free. */
export function canAdvance(s: PassState): boolean {
  return s.playing && !s.reduced && !s.interacting && !s.hidden && s.length > 0
}

/**
 * Which timer the composable should run next: 'tick' to step to the next frame
 * after tickMs, 'hold' to rest on the newest frame for holdMs before the pass
 * stops, or null for no timer.
 */
export function timerFor(s: PassState): 'tick' | 'hold' | null {
  if (!canAdvance(s)) return null
  return s.idx >= lastIndex(s.length) ? 'hold' : 'tick'
}

/**
 * Brings a pending replay in line with what the page allows. Reduced motion
 * always rests on the newest frame. A pending replay starts from its start
 * frame (replayFrom) once the page is not busy; until then it stays pending.
 */
function settle(s: PassState): PassState {
  if (s.reduced) {
    const last = lastIndex(s.length)
    if (s.idx === last && !s.playing && !s.replayPending) return s
    return { ...s, idx: last, playing: false, replayPending: false }
  }
  if (!s.replayPending || s.length === 0) return s
  if (s.interacting || s.hidden) return s
  return { ...s, idx: clampIdx(s.replayFrom, s.length), replayPending: false }
}

/**
 * Asks for one pass from `from` (the oldest frame by default) to the newest.
 */
export function requestReplay(s: PassState, from = 0): PassState {
  return settle({ ...s, replayPending: true, playing: true, replayFrom: from })
}

/**
 * Takes a new frame list. A newer newest time asks for a replay. `foundIdx` is
 * the index of the last viewed frame in the new list (-1 when it is gone): when
 * found, the playhead follows that frame even though the list shifted; the
 * replay then starts there (or at the oldest when it is gone). With no index
 * given, the playhead is clamped into the list as before. Never wraps.
 */
export function setFrames(s: PassState, length: number, newest: number | null, foundIdx = -1): PassState {
  const replay = shouldReplay(s.newest, newest)
  const found = foundIdx >= 0
  const idx = clampIdx(found ? foundIdx : s.idx, length)
  let next: PassState = { ...s, length, newest, idx }
  if (replay) next = { ...next, replayPending: true, playing: true, replayFrom: found ? idx : 0 }
  return settle(next)
}

export function setInteracting(s: PassState, on: boolean): PassState {
  if (s.interacting === on) return s
  return settle({ ...s, interacting: on })
}

export function setHidden(s: PassState, on: boolean): PassState {
  if (s.hidden === on) return s
  return settle({ ...s, hidden: on })
}

export function setReduced(s: PassState, on: boolean): PassState {
  if (s.reduced === on) return s
  return settle({ ...s, reduced: on })
}

/**
 * The play button. A pass runs from `from` (the last viewed frame, the current
 * frame by default) to the newest. A start on the newest frame restarts from
 * the oldest, otherwise the press would do nothing. Reduced motion just shows
 * the newest frame.
 */
export function play(s: PassState, from?: number): PassState {
  if (s.length === 0) return s
  if (s.reduced) return settle(s)
  const start = clampIdx(from ?? s.idx, s.length)
  const at = start >= lastIndex(s.length) ? 0 : start
  return { ...s, idx: at, playing: true, replayPending: false }
}

/** The pause button: stops the pass and cancels a pending replay. */
export function pause(s: PassState): PassState {
  if (!s.playing && !s.replayPending) return s
  return { ...s, playing: false, replayPending: false }
}

/** Scrubbing. The pass, if any, carries on from the new frame. */
export function seekTo(s: PassState, i: number): PassState {
  const idx = clampIdx(i, s.length)
  if (idx === s.idx) return s
  return { ...s, idx }
}

/**
 * One timer step. Moves to the next frame while a pass runs. Past the hold on
 * the newest frame, the pass stops.
 */
export function tick(s: PassState): PassState {
  if (!canAdvance(s)) return s
  const next = nextIndex(s.idx, s.length)
  if (next === null) return { ...s, playing: false }
  return { ...s, idx: next }
}
