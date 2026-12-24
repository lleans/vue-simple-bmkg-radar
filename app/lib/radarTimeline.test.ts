// Tests for the radar playback rules (lib/radarTimeline.ts): one pass from the
// oldest frame to the newest, no wrap, replay only on a newer newest frame,
// the interaction defer, reduced motion, and the tab-return throttles.
//
// Time is simulated by stepping tick() exactly where the composable's timer
// would fire, so no real timers run.
import { describe, expect, it } from 'vitest'
import {
  LAST_FRAME_STORAGE_KEY,
  LIGHTNING_STALE_MS,
  REFETCH_THROTTLE_MS,
  REFRESH_CACHE_SLOT_MS,
  advanceLiveWindowEnd,
  refreshCacheQuery,
  canAdvance,
  indexOfFrameTime,
  isScanAhead,
  nextLiveWindowEnd,
  initialPassState,
  nextIndex,
  newestTimeMs,
  pause,
  play,
  readLastFrameMs,
  requestReplay,
  seekTo,
  setFrames,
  setHidden,
  setInteracting,
  setReduced,
  shouldPollRadar,
  shouldRefetchOnReturn,
  shouldRefreshLightningOnReturn,
  shouldReplay,
  startIndexFor,
  tick,
  timerFor,
  writeLastFrameMs,
  type KeyValueStorage,
  type PassState,
} from './radarTimeline'

const T0 = Date.parse('2026-11-29T10:00:00Z')
const MIN = 60_000

/**
 * Steps the timer until it stops. `trace` lists each frame the playhead moved
 * to, in order; the hold tick that ends the pass moves nothing and is not listed.
 */
function runPass(start: PassState, maxSteps = 100): { trace: number[], end: PassState } {
  const trace: number[] = []
  let s = start
  for (let i = 0; i < maxSteps && timerFor(s) !== null; i++) {
    const before = s.idx
    s = tick(s)
    if (s.idx !== before) trace.push(s.idx)
  }
  return { trace, end: s }
}

/** A ready list of `n` frames, with the page free and the pass requested. */
function loaded(n: number, newest: number | null = n > 0 ? T0 : null): PassState {
  return requestReplay(setFrames(initialPassState(), n, newest))
}

describe('nextIndex — no wrap', () => {
  it('steps forward one frame at a time', () => {
    expect(nextIndex(0, 3)).toBe(1)
    expect(nextIndex(1, 3)).toBe(2)
  })

  it('returns null at the newest frame, instead of wrapping to 0', () => {
    expect(nextIndex(2, 3)).toBeNull()
    expect(nextIndex(9, 3)).toBeNull()
  })

  it('returns null with no frames', () => {
    expect(nextIndex(0, 0)).toBeNull()
    expect(nextIndex(0, -1)).toBeNull()
    expect(nextIndex(Number.NaN, 3)).toBeNull()
  })
})

describe('newestTimeMs / shouldReplay', () => {
  it('takes the latest time of the list, whatever the order', () => {
    expect(newestTimeMs([
      { time_utc: '2026-11-29T10:05:00Z' },
      { time_utc: '2026-11-29T10:00:00Z' },
      { time_utc: '2026-11-29T10:10:00Z' },
    ])).toBe(Date.parse('2026-11-29T10:10:00Z'))
  })

  it('is null with no frames or only unusable times', () => {
    expect(newestTimeMs([])).toBeNull()
    expect(newestTimeMs([{ time_utc: 'not a date' }])).toBeNull()
  })

  it('replays when a newer newest time arrives', () => {
    expect(shouldReplay(T0, T0 + 5 * MIN)).toBe(true)
  })

  it('replays on the first known frame (app open)', () => {
    expect(shouldReplay(null, T0)).toBe(true)
  })

  it('does NOT replay when the newest time is unchanged', () => {
    expect(shouldReplay(T0, T0)).toBe(false)
  })

  it('does NOT replay when the newest time is older', () => {
    expect(shouldReplay(T0, T0 - 5 * MIN)).toBe(false)
  })

  it('does NOT replay when there are no frames', () => {
    expect(shouldReplay(T0, null)).toBe(false)
    expect(shouldReplay(null, null)).toBe(false)
  })
})

describe('the one-shot pass', () => {
  it('plays once from the oldest frame to the newest, then stops on the newest', () => {
    const { trace, end } = runPass(loaded(4))
    expect(trace).toEqual([1, 2, 3])
    expect(end.idx).toBe(3)
    expect(end.playing).toBe(false)
  })

  it('never goes back to frame 0 after the pass', () => {
    const { end } = runPass(loaded(4))
    // The composable's timer no longer runs: any further tick is a no-op.
    expect(timerFor(end)).toBeNull()
    expect(tick(end)).toBe(end)
    expect(tick(tick(end)).idx).toBe(3)
  })

  it('rests on the newest frame for the hold before stopping', () => {
    let s = loaded(3)
    s = tick(s) // to 1
    s = tick(s) // to 2, the newest
    expect(s.idx).toBe(2)
    expect(timerFor(s)).toBe('hold')
    s = tick(s) // the hold is over
    expect(s.playing).toBe(false)
  })

  it('uses the tick timer on the way and the hold timer on the newest frame', () => {
    let s = loaded(3)
    expect(timerFor(s)).toBe('tick')
    s = tick(s)
    expect(timerFor(s)).toBe('tick')
    s = tick(s)
    expect(timerFor(s)).toBe('hold')
  })

  it('a single frame gives a hold and a stop, with no movement', () => {
    const { trace, end } = runPass(loaded(1))
    expect(trace).toEqual([])
    expect(end.idx).toBe(0)
    expect(end.playing).toBe(false)
  })

  it('with no frames yet, waits and does not run a timer', () => {
    const s = loaded(0)
    expect(s.playing).toBe(true)
    expect(timerFor(s)).toBeNull()
    // Frames arrive later: the pending pass starts from the oldest frame.
    const started = setFrames(s, 3, T0)
    expect(started.idx).toBe(0)
    expect(runPass(started).trace).toEqual([1, 2])
  })
})

describe('play and pause', () => {
  it('play from the current frame runs to the newest, then stops', () => {
    const s = seekTo(initialPassState(), 0)
    const framed = setFrames(s, 5, T0)
    const playing = play(seekTo(framed, 2))
    const { trace, end } = runPass(playing)
    expect(trace).toEqual([3, 4])
    expect(end.idx).toBe(4)
    expect(end.playing).toBe(false)
  })

  it('play on the newest frame restarts from the oldest (the pass would otherwise do nothing)', () => {
    const framed = setFrames(initialPassState(), 4, T0)
    const stopped = { ...framed, idx: 3 }
    const { trace, end } = runPass(play(stopped))
    expect(trace).toEqual([1, 2, 3])
    expect(end.idx).toBe(3)
    expect(end.playing).toBe(false)
  })

  it('pause stops the pass where it is', () => {
    const s = tick(loaded(5))
    const paused = pause(s)
    expect(paused.playing).toBe(false)
    expect(timerFor(paused)).toBeNull()
    expect(paused.idx).toBe(s.idx)
  })

  it('pause cancels a pending replay as well', () => {
    const busy = setFrames(setInteracting(loaded(3), true), 3, T0 + 10 * MIN)
    expect(busy.replayPending).toBe(true)
    const paused = pause(busy)
    expect(paused.replayPending).toBe(false)
    expect(setInteracting(paused, false).idx).toBe(busy.idx)
    expect(setInteracting(paused, false).playing).toBe(false)
  })

  it('scrubbing during a pass moves the playhead and the pass carries on', () => {
    const s = tick(loaded(6))
    const scrubbed = seekTo(s, 4)
    expect(scrubbed.idx).toBe(4)
    expect(scrubbed.playing).toBe(true)
    expect(runPass(scrubbed).trace).toEqual([5])
  })
})

describe('replay on new data', () => {
  it('a newer newest time plays one pass from the oldest frame', () => {
    // The first pass has finished on the newest frame.
    const done = runPass(loaded(3)).end
    expect(done.playing).toBe(false)
    const refreshed = setFrames(done, 4, T0 + 5 * MIN)
    expect(refreshed.playing).toBe(true)
    expect(refreshed.idx).toBe(0)
    const { trace, end } = runPass(refreshed)
    expect(trace).toEqual([1, 2, 3])
    expect(end.playing).toBe(false)
  })

  it('an unchanged newest time does not replay', () => {
    const done = runPass(loaded(3)).end
    const same = setFrames(done, 3, T0)
    expect(same.playing).toBe(false)
    expect(same.idx).toBe(done.idx)
    expect(timerFor(same)).toBeNull()
  })

  it('an older newest time does not replay', () => {
    const done = runPass(loaded(3)).end
    const older = setFrames(done, 3, T0 - 5 * MIN)
    expect(older.playing).toBe(false)
    expect(older.idx).toBe(done.idx)
  })

  it('a shorter list clamps the playhead into it, and does not wrap', () => {
    const done = runPass(loaded(5)).end
    expect(done.idx).toBe(4)
    const shorter = setFrames(done, 3, T0)
    expect(shorter.idx).toBe(2)
    expect(shorter.playing).toBe(false)
  })
})

describe('interaction defer', () => {
  it('a replay due while the user interacts waits until the interaction ends', () => {
    const done = runPass(loaded(3)).end
    const busy = setInteracting(done, true)
    const refreshed = setFrames(busy, 4, T0 + 5 * MIN)
    // Pending, not started: the playhead stays where it is and no timer runs.
    expect(refreshed.replayPending).toBe(true)
    expect(refreshed.idx).toBe(done.idx)
    expect(timerFor(refreshed)).toBeNull()
    // The interaction ends: the pass starts from the oldest frame.
    const free = setInteracting(refreshed, false)
    expect(free.replayPending).toBe(false)
    expect(free.idx).toBe(0)
    expect(runPass(free).trace).toEqual([1, 2, 3])
  })

  it('a replay due while the tab is hidden waits for the tab to be shown', () => {
    const done = runPass(loaded(3)).end
    const hidden = setHidden(done, true)
    const refreshed = setFrames(hidden, 4, T0 + 5 * MIN)
    expect(refreshed.replayPending).toBe(true)
    expect(setHidden(refreshed, false).idx).toBe(0)
  })

  it('an interaction during a running pass freezes it, and it resumes from the same frame', () => {
    const s = tick(loaded(5))
    const frozen = setInteracting(s, true)
    expect(timerFor(frozen)).toBeNull()
    expect(frozen.idx).toBe(s.idx)
    const resumed = setInteracting(frozen, false)
    expect(timerFor(resumed)).toBe('tick')
    expect(runPass(resumed).trace).toEqual([2, 3, 4])
  })
})

describe('reduced motion', () => {
  it('shows the newest frame and never animates on app open', () => {
    const s = setReduced(loaded(4), true)
    expect(s.idx).toBe(3)
    expect(s.playing).toBe(false)
    expect(timerFor(s)).toBeNull()
  })

  it('a replay under reduced motion jumps to the newest frame, no pass', () => {
    const reduced = setReduced(initialPassState(), true)
    const refreshed = setFrames(reduced, 4, T0)
    expect(refreshed.idx).toBe(3)
    expect(refreshed.playing).toBe(false)
    expect(timerFor(refreshed)).toBeNull()
  })

  it('play under reduced motion only shows the newest frame', () => {
    const reduced = setFrames(setReduced(initialPassState(), true), 4, T0)
    const pressed = play(seekTo(reduced, 0))
    expect(pressed.idx).toBe(3)
    expect(pressed.playing).toBe(false)
  })

  it('turning reduced motion on during a pass stops it on the newest frame', () => {
    const s = tick(loaded(5))
    const stopped = setReduced(s, true)
    expect(stopped.idx).toBe(4)
    expect(stopped.playing).toBe(false)
  })
})

describe('canAdvance / timerFor', () => {
  it('needs a running pass, a free page and some frames', () => {
    const s = loaded(3)
    expect(canAdvance(s)).toBe(true)
    expect(canAdvance({ ...s, interacting: true })).toBe(false)
    expect(canAdvance({ ...s, hidden: true })).toBe(false)
    expect(canAdvance({ ...s, reduced: true })).toBe(false)
    expect(canAdvance({ ...s, length: 0 })).toBe(false)
    expect(canAdvance({ ...s, playing: false })).toBe(false)
  })
})

describe('tab-return throttles', () => {
  it('refetches on the first return, then at most once every 60 seconds', () => {
    expect(REFETCH_THROTTLE_MS).toBe(60_000)
    expect(shouldRefetchOnReturn(null, T0)).toBe(true)
    expect(shouldRefetchOnReturn(T0, T0 + 59_999)).toBe(false)
    expect(shouldRefetchOnReturn(T0, T0 + 60_000)).toBe(true)
    expect(shouldRefetchOnReturn(T0, T0 + 5 * MIN)).toBe(true)
  })

  it('refreshes lightning REST only when it is older than 5 minutes', () => {
    expect(LIGHTNING_STALE_MS).toBe(5 * MIN)
    expect(shouldRefreshLightningOnReturn(null, T0)).toBe(true)
    expect(shouldRefreshLightningOnReturn(T0, T0 + 4 * MIN)).toBe(false)
    expect(shouldRefreshLightningOnReturn(T0, T0 + 5 * MIN)).toBe(false)
    expect(shouldRefreshLightningOnReturn(T0, T0 + 5 * MIN + 1)).toBe(true)
  })
})

describe('periodic radar poll', () => {
  it('polls only while the page is visible and no refresh is in flight', () => {
    expect(shouldPollRadar(false, false)).toBe(true)
    expect(shouldPollRadar(true, false)).toBe(false)
    expect(shouldPollRadar(false, true)).toBe(false)
    expect(shouldPollRadar(true, true)).toBe(false)
  })

  it('does not poll while paused by a rate limit', () => {
    expect(shouldPollRadar(false, false, true)).toBe(false)
    expect(shouldPollRadar(false, false, false)).toBe(true)
  })
})

describe('live window follows a newer scan', () => {
  it('ends the window at the newest scan itself, not a floored step', () => {
    expect(advanceLiveWindowEnd(T0, T0 + 17 * MIN)).toBe(T0 + 17 * MIN)
    expect(advanceLiveWindowEnd(T0, T0 + 5 * MIN + 30_000)).toBe(T0 + 5 * MIN + 30_000)
  })

  it('keeps the window end when the newest scan is not newer than it', () => {
    expect(advanceLiveWindowEnd(T0 + 5 * MIN, T0 + 4 * MIN)).toBe(T0 + 5 * MIN)
    expect(advanceLiveWindowEnd(T0 + 5 * MIN, T0 + 5 * MIN)).toBe(T0 + 5 * MIN)
  })

  it('keeps the window end when there is no scan (0)', () => {
    expect(advanceLiveWindowEnd(T0, 0)).toBe(T0)
  })
})

describe('one station with a wrong clock does not move the live window', () => {
  const NOW = T0 + 8 * MIN

  it('ignores a scan dated in the future (BMA, 2026-12-24: 88 minutes ahead)', () => {
    expect(nextLiveWindowEnd(0, [T0, NOW + 88 * MIN], NOW)).toBe(T0)
    expect(nextLiveWindowEnd(T0 - 10 * MIN, [T0, NOW + 88 * MIN], NOW)).toBe(T0)
  })

  it('allows a few minutes of clock difference', () => {
    expect(nextLiveWindowEnd(T0, [NOW + 5 * MIN], NOW)).toBe(NOW + 5 * MIN)
    expect(isScanAhead(NOW + 5 * MIN, NOW)).toBe(false)
    expect(isScanAhead(NOW + 5 * MIN + 1, NOW)).toBe(true)
  })

  it('comes back when the window already ends in the future', () => {
    expect(nextLiveWindowEnd(NOW + 88 * MIN, [T0, NOW + 88 * MIN], NOW)).toBe(T0)
  })

  it('still shows frames when every scan is ahead (this device\'s clock is slow)', () => {
    expect(nextLiveWindowEnd(0, [NOW + 60 * MIN, NOW + 70 * MIN], NOW)).toBe(NOW + 70 * MIN)
  })

  it('keeps future frames for a forecast product', () => {
    expect(nextLiveWindowEnd(T0, [T0, NOW + 180 * MIN], NOW, true)).toBe(NOW + 180 * MIN)
  })

  it('keeps the window end when there are no scans', () => {
    expect(nextLiveWindowEnd(T0, [], NOW)).toBe(T0)
    expect(nextLiveWindowEnd(NOW + 88 * MIN, [], NOW)).toBe(NOW + 88 * MIN)
  })
})

/** A list of `n` frames, 5 minutes apart, oldest first, from `from`. */
function framesFrom(n: number, from = T0) {
  return Array.from({ length: n }, (_, i) => ({ time_utc: new Date(from + i * 5 * MIN).toISOString() }))
}

describe('resume from the last viewed frame', () => {
  it('finds the index of a listed timestamp', () => {
    const list = framesFrom(4)
    expect(indexOfFrameTime(list, T0 + 10 * MIN)).toBe(2)
    expect(startIndexFor(list, T0 + 10 * MIN)).toBe(2)
  })

  it('a timestamp that is no longer in the list starts at the oldest frame', () => {
    const list = framesFrom(4)
    expect(indexOfFrameTime(list, T0 - 5 * MIN)).toBe(-1)
    expect(startIndexFor(list, T0 - 5 * MIN)).toBe(0)
  })

  it('an empty list, or no remembered time, starts at 0 and finds nothing', () => {
    expect(startIndexFor([], T0)).toBe(0)
    expect(indexOfFrameTime([], T0)).toBe(-1)
    expect(startIndexFor(framesFrom(3), null)).toBe(0)
    expect(indexOfFrameTime(framesFrom(3), null)).toBe(-1)
  })

  it('a pass resumed from a listed frame runs to the newest and stops', () => {
    const list = framesFrom(5)
    const s = setFrames(initialPassState(), 5, newestTimeMs(list), indexOfFrameTime(list, T0 + 10 * MIN))
    expect(s.idx).toBe(2)
    const { trace, end } = runPass(s)
    expect(trace).toEqual([3, 4])
    expect(end.idx).toBe(4)
    expect(end.playing).toBe(false)
  })

  it('a pass resumed from a frame that is gone starts at the oldest frame', () => {
    const list = framesFrom(5)
    const s = setFrames(initialPassState(), 5, newestTimeMs(list), indexOfFrameTime(list, T0 - 30 * MIN))
    expect(s.idx).toBe(0)
    expect(runPass(s).trace).toEqual([1, 2, 3, 4])
  })

  it('when the newest frame was viewed, newer frames replay only the new ones', () => {
    // The first pass ended on its newest frame, T0+10min.
    const done = runPass(loaded(3)).end
    const lastViewed = Date.parse(framesFrom(3)[2]!.time_utc)
    // Newer scans arrive: the window now holds T0..T0+20min.
    const grown = framesFrom(5)
    const replayed = setFrames(done, 5, newestTimeMs(grown), indexOfFrameTime(grown, lastViewed))
    expect(replayed.playing).toBe(true)
    expect(replayed.idx).toBe(2)
    const { trace } = runPass(replayed)
    expect(trace).toEqual([3, 4])
  })

  it('a replay from a resumed frame does not start at the oldest frame', () => {
    const list = framesFrom(5)
    const done = runPass(loaded(3)).end
    const replayed = setFrames(done, 5, newestTimeMs(list), indexOfFrameTime(list, T0 + 10 * MIN))
    expect(replayed.idx).not.toBe(0)
  })

  it('play starts from the resumed frame, and from the oldest when that frame is the newest', () => {
    const framed = setFrames(initialPassState(), 5, T0)
    expect(runPass(play(framed, 2)).trace).toEqual([3, 4])
    expect(runPass(play(framed, 4)).trace).toEqual([1, 2, 3, 4])
  })

  it('under reduced motion a resumed replay still shows only the newest frame', () => {
    const reduced = setReduced(initialPassState(), true)
    const s = setFrames(reduced, 5, T0 + 20 * MIN, 2)
    expect(s.idx).toBe(4)
    expect(s.playing).toBe(false)
    expect(timerFor(s)).toBeNull()
  })
})

describe('last viewed frame in storage', () => {
  function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
    const data = new Map<string, string>()
    return {
      data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => { data.set(k, v) },
    }
  }

  it('uses exactly the key darma.radar.lastFrame', () => {
    expect(LAST_FRAME_STORAGE_KEY).toBe('darma.radar.lastFrame')
  })

  it('round-trips the last viewed time through that key', () => {
    const st = memoryStorage()
    writeLastFrameMs(st, T0 + 5 * MIN)
    expect(st.data.get('darma.radar.lastFrame')).toBe(String(T0 + 5 * MIN))
    expect(readLastFrameMs(st)).toBe(T0 + 5 * MIN)
  })

  it('reads a missing, junk or non-positive stored value as none', () => {
    const st = memoryStorage()
    expect(readLastFrameMs(st)).toBeNull()
    st.data.set('darma.radar.lastFrame', 'not a number')
    expect(readLastFrameMs(st)).toBeNull()
    st.data.set('darma.radar.lastFrame', '')
    expect(readLastFrameMs(st)).toBeNull()
    st.data.set('darma.radar.lastFrame', '0')
    expect(readLastFrameMs(st)).toBeNull()
  })

  it('never throws when storage throws, and reads as none', () => {
    const broken: KeyValueStorage = {
      getItem: () => { throw new Error('access denied') },
      setItem: () => { throw new Error('quota exceeded') },
    }
    expect(() => writeLastFrameMs(broken, T0)).not.toThrow()
    expect(readLastFrameMs(broken)).toBeNull()
  })

  it('with no storage at all, reads none and writes nothing', () => {
    expect(readLastFrameMs(null)).toBeNull()
    expect(() => writeLastFrameMs(null, T0)).not.toThrow()
  })
})

describe('refreshCacheQuery', () => {
  it('adds a per-minute key on forced refreshes, so the browser and CDN cannot serve an old scan', () => {
    expect(REFRESH_CACHE_SLOT_MS).toBe(60_000)
    const a = refreshCacheQuery(true, T0)
    expect(a).toBe(`&_=${Math.floor(T0 / 60_000)}`)
    // Same minute: same key. Next minute: a new key, so the cache misses.
    expect(refreshCacheQuery(true, T0 + 59_000)).toBe(a)
    expect(refreshCacheQuery(true, T0 + 60_000)).not.toBe(a)
  })

  it('adds nothing on a normal load, so the cache still serves it', () => {
    expect(refreshCacheQuery(false, T0)).toBe('')
  })
})
