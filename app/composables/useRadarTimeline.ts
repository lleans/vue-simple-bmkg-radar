// Drives the radar playback. The decisions (one-shot pass, no wrap, interaction
// defer, replay on a newer newest frame, reduced motion) are pure functions in
// lib/radarTimeline.ts; this file owns the reactive state, the timers and the
// browser listeners.
//
// The playback is a ONE-SHOT PASS: a start frame to the newest, a short hold on
// the newest, then it stops. It starts on app open, on a play press and whenever
// a fetch brings a newer newest frame. The start is the LAST VIEWED frame (by
// its timestamp, so it survives the list shifting on each refresh), or the oldest
// frame when that frame is no longer in the list. The last viewed time is kept
// in localStorage (LAST_FRAME_STORAGE_KEY), so a return visit resumes there too.
// A pass that is due while the user is scrubbing or hovering the timeline (or the
// tab is hidden) waits until the page is free.
//
// `speed` is a multiplier: 0.5 = half speed (slower), 2 = double speed.
// Default is 1x = 1500ms per frame, 2400ms hold on the newest frame.

import type { RadarFrame } from './useRadarApi'
import {
  indexOfFrameTime,
  initialPassState,
  newestTimeMs,
  pause as pauseState,
  play as playState,
  readLastFrameMs,
  requestReplay,
  seekTo,
  setFrames,
  setHidden,
  setInteracting,
  setReduced,
  startIndexFor,
  tick,
  timerFor,
  writeLastFrameMs,
  type KeyValueStorage,
  type PassState,
} from '~/lib/radarTimeline'

// localStorage, or null when unavailable (SSR, private mode, blocked storage).
function browserStorage(): KeyValueStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

// Resume this long after the last interaction.
const INTERACTION_IDLE_MS = 1200
// Scroll events stream continuously, so a shorter idle is enough.
const SCROLL_IDLE_MS = 400

export const useRadarTimeline = (frames: Ref<RadarFrame[]>) => {
  const state = ref<PassState>(initialPassState())
  const speed = ref(1)
  const baseTickMs = 1500
  const baseHoldMs = 2400

  const tickMs = computed(() => Math.round(baseTickMs / speed.value))
  const holdMs = computed(() => Math.round(baseHoldMs / speed.value))

  const idx = computed(() => state.value.idx)
  const playing = computed(() => state.value.playing)
  const interacting = computed(() => state.value.interacting)
  const currentFrame = computed(() => frames.value[idx.value] ?? null)

  let timer: ReturnType<typeof setTimeout> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let mounted = false
  let reduceMq: MediaQueryList | null = null
  // Timestamp (ms) of the frame on screen. Read from storage on mount; updated
  // on every change of the displayed frame and written back.
  let lastViewedMs: number | null = null

  // Records the frame shown at `i` in the current list as the last viewed one.
  function noteViewed(i: number) {
    const f = frames.value[i]
    if (!f) return
    const t = Date.parse(f.time_utc)
    if (!Number.isFinite(t) || t === lastViewedMs) return
    lastViewedMs = t
    writeLastFrameMs(browserStorage(), t)
  }

  // The timer only depends on what the next step is and when, so a change that
  // leaves those alone must not restart the wait (that would stall the pass).
  const scheduleKey = (s: PassState) => `${timerFor(s)}|${s.idx}|${s.length}`

  function schedule() {
    if (timer) clearTimeout(timer)
    timer = null
    if (!mounted) return
    const kind = timerFor(state.value)
    if (kind) timer = setTimeout(onTimer, kind === 'hold' ? holdMs.value : tickMs.value)
  }

  function onTimer() {
    timer = null
    commit(tick(state.value))
  }

  function commit(next: PassState) {
    const prev = state.value
    if (next === prev) return
    state.value = next
    // The index is into the list as it is now, so the viewed time is read here.
    // noteViewed skips it when the time has not changed.
    noteViewed(next.idx)
    if (scheduleKey(next) !== scheduleKey(prev)) schedule()
  }

  // Frame list changes. The playhead follows the last viewed frame by time; a
  // newer newest frame asks for one pass from there (or the oldest, if gone).
  watch(frames, (f) => {
    commit(setFrames(state.value, f.length, newestTimeMs(f), indexOfFrameTime(f, lastViewedMs)))
  })

  // Freeze the animation now; it resumes `idleMs` after the last call. The
  // map calls this on drags, zooms, wheel, touch and keys; the timeline bar on
  // scrub and hover.
  const hold = (idleMs = INTERACTION_IDLE_MS) => {
    commit(setInteracting(state.value, true))
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimer = null
      commit(setInteracting(state.value, false))
    }, idleMs)
  }

  const onWindowScroll = () => hold(SCROLL_IDLE_MS)

  const onVisibilityChange = () => {
    commit(setHidden(state.value, typeof document !== 'undefined' && document.hidden))
  }

  const onReduceMotionChange = (e: MediaQueryListEvent) => {
    commit(setReduced(state.value, e.matches))
  }

  // A pass from the last viewed frame (the oldest when it is gone).
  const play = () => commit(playState(state.value, startIndexFor(frames.value, lastViewedMs)))
  const pause = () => commit(pauseState(state.value))
  const seek = (i: number) => commit(seekTo(state.value, i))
  const setSpeed = (s: number) => {
    speed.value = Math.max(0.25, Math.min(4, s))
    schedule()
  }

  onMounted(() => {
    if (typeof window === 'undefined') return
    reduceMq = window.matchMedia('(prefers-reduced-motion: reduce)')
    mounted = true
    // Client only: the last viewed frame from a previous visit (null if none).
    // Read once, before any commit, because a commit records the frame shown.
    const resumeMs = readLastFrameMs(browserStorage())
    lastViewedMs = resumeMs
    let s = setHidden(state.value, typeof document !== 'undefined' && document.hidden)
    s = setReduced(s, reduceMq.matches)
    s = setFrames(s, frames.value.length, newestTimeMs(frames.value), indexOfFrameTime(frames.value, resumeMs))
    // App open: one pass from the last viewed frame (the oldest if it is gone) to the newest, then stop.
    commit(requestReplay(s, startIndexFor(frames.value, resumeMs)))
    schedule()
    reduceMq.addEventListener('change', onReduceMotionChange)
    window.addEventListener('scroll', onWindowScroll, { passive: true })
    document.addEventListener('visibilitychange', onVisibilityChange)
  })

  onUnmounted(() => {
    mounted = false
    if (timer) clearTimeout(timer)
    timer = null
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (typeof window !== 'undefined') {
      reduceMq?.removeEventListener('change', onReduceMotionChange)
      window.removeEventListener('scroll', onWindowScroll)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  })

  return { idx, playing, interacting, speed, currentFrame, play, pause, seek, setSpeed, hold }
}
