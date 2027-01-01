// Wraps `/api/archive/{station}?product=...&start=YYYYMMDDHHmm&end=...`, one
// request per station for a single shared time window. Frames come back ordered
// oldest -> newest and share the live `RadarFrame` shape.

import type { Ref } from 'vue'
import type { ImageResolution, RadarFrame } from './useRadarApi'
import { useRadarApi } from './useRadarApi'
import { withRetry } from './useRadarFetch'
import { archiveResolution, archiveWindow } from '~/lib/archiveWindow'
import { routeFrame } from '~/lib/radarFrameUrl'
import { radarProductInfo } from './radarProducts'

interface ArchiveEnvelope {
  ok: boolean
  data?: { frames: RadarFrame[] }
  error?: string
  message?: string
}

export type RangeOption = '1h' | '6h' | '24h'

const RANGE_HOURS: Record<RangeOption, number> = { '1h': 1, '6h': 6, '24h': 24 }

// The proxy drops a share of requests (Cloudflare 1102), more than one retry can
// ride out: waits of 1, 2 and 4 s.
const ARCHIVE_ATTEMPTS = 4
const ARCHIVE_RETRY_MS = 1000

// The proxy drops bursts, and allows 30 archive requests a minute.
const PARALLEL_REQUESTS = 3

interface ArchiveWindow { startMs: number, endMs: number }
// `code` is the product the request was made for: its frames are routed with it,
// even if the user has switched product while the request was in flight.
interface Job { key: string, url: string, code: string }

// Shared by every caller (the map and the time-range bar). Requests only happen
// in the browser.
let queue: Job[] = []
const running = new Map<string, { ac: AbortController, done: Promise<void> }>()

function compact(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 12)
}

export const useRadarArchive = () => {
  const { base, product: productRef, stations } = useRadarApi()

  const stationIds = useState<string[]>('radar:archive:stations', () => [])
  const range = useState<RangeOption>('radar:archive:range', () => '1h')
  // Fixed when first loaded, so that panning shows the same moment elsewhere.
  const timeWindow = useState<ArchiveWindow | null>('radar:archive:window', () => null)
  const size = useState<ImageResolution | null>('radar:archive:size', () => null)
  const code = useState<string | null>('radar:archive:product', () => null)
  const lists = useState<Record<string, RadarFrame[]>>('radar:archive:lists', () => ({}))
  const failed = useState<Record<string, true>>('radar:archive:failed', () => ({}))

  function keyOf(station: string): string {
    const w = timeWindow.value
    return `${station}:${code.value}:${size.value}:${w?.startMs}:${w?.endMs}`
  }

  const framesByStation = computed(() => {
    const out: Record<string, RadarFrame[]> = {}
    for (const id of stationIds.value) {
      const frames = lists.value[keyOf(id)]
      if (frames) out[id] = frames
    }
    return out
  })
  const failedCount = computed(() => stationIds.value.filter(id => failed.value[keyOf(id)]).length)
  const loading = computed(() =>
    !!timeWindow.value && stationIds.value.some(id => !lists.value[keyOf(id)] && !failed.value[keyOf(id)]),
  )
  const error = computed(() => {
    const total = stationIds.value.length
    if (!failedCount.value) return null
    return failedCount.value === total
      ? 'Archive not loaded'
      : `${failedCount.value} of ${total} stations not loaded`
  })
  // True once every station answered and none had a frame.
  const empty = computed(() =>
    !!stationIds.value.length && stationIds.value.every(id => lists.value[keyOf(id)]?.length === 0),
  )
  const endUtc = computed(() => (timeWindow.value ? compact(timeWindow.value.endMs) : null))

  function start({ key, url, code }: Job) {
    const ac = new AbortController()
    const request = async () => {
      try {
        const res = await withRetry(
          () => $fetch<ArchiveEnvelope>(url, { signal: ac.signal, retry: false }),
          { signal: ac.signal, attempts: ARCHIVE_ATTEMPTS, baseDelayMs: ARCHIVE_RETRY_MS },
        )
        if (ac.signal.aborted) return
        if (!res.ok) throw new Error(res.message ?? res.error ?? 'archive request failed')
        const info = radarProductInfo(code)
        lists.value = {
          ...lists.value,
          [key]: (res.data?.frames ?? []).map(f => routeFrame(f, code, info.rainFrom, info.numbered)),
        }
      } catch {
        if (ac.signal.aborted) return
        failed.value = { ...failed.value, [key]: true }
      } finally {
        // An aborted request is already gone, and its key may be running again.
        if (running.get(key)?.ac === ac) {
          running.delete(key)
          pump()
        }
      }
    }
    const entry = { ac, done: Promise.resolve() }
    running.set(key, entry)
    entry.done = request()
  }

  function pump() {
    while (running.size < PARALLEL_REQUESTS && queue.length) start(queue.shift()!)
  }

  // Requests what is shown and not yet loaded; drops everything else.
  async function load() {
    const w = timeWindow.value
    if (!w) return
    const product = code.value!
    const wanted = stationIds.value.map(id => ({
      key: keyOf(id),
      url: `${base}/api/archive/${id}?${new URLSearchParams({ product, start: compact(w.startMs), end: compact(w.endMs), resolution: size.value! })}`,
      code: product,
    }))
    const keys = new Set(wanted.map(j => j.key))
    for (const [key, { ac }] of running) {
      if (keys.has(key)) continue
      running.delete(key)
      ac.abort()
    }
    queue = wanted.filter(j => !lists.value[j.key] && !failed.value[j.key] && !running.has(j.key))
    pump()
    while (running.size) await Promise.race([...running.values()].map(r => r.done))
  }

  /** Moves the window, keeping it inside what the proxy serves. */
  function placeWindow(endsAtMs: number) {
    const next = archiveWindow(RANGE_HOURS[range.value], endsAtMs, Date.now())
    if (next.startMs !== timeWindow.value?.startMs || next.endMs !== timeWindow.value.endMs) timeWindow.value = next
  }

  function setStations(ids: string[], resolution: ImageResolution) {
    stationIds.value = ids
    size.value = archiveResolution(resolution)
    code.value = productRef.value
    if (ids.length) placeWindow(timeWindow.value?.endMs ?? Date.now())
    return load()
  }

  function setRange(option: RangeOption) {
    range.value = option
    if (timeWindow.value) placeWindow(timeWindow.value.endMs)
    return load()
  }

  function shift(minutes: number) {
    placeWindow((timeWindow.value?.endMs ?? Date.now()) + minutes * 60_000)
    return load()
  }

  function goToNow() {
    placeWindow(Date.now())
    return load()
  }

  function retry() {
    failed.value = {}
    return load()
  }

  function clear() {
    for (const { ac } of running.values()) ac.abort()
    running.clear()
    queue = []
    stationIds.value = []
    timeWindow.value = null
    size.value = null
    code.value = null
    lists.value = {}
    failed.value = {}
  }

  return {
    stationIds: stationIds as Ref<string[]>,
    range: range as Ref<RangeOption>,
    window: timeWindow as Ref<ArchiveWindow | null>,
    size: size as Ref<ImageResolution | null>,
    endUtc,
    framesByStation,
    failedCount,
    loading,
    error,
    empty,
    stations,
    setStations,
    setRange,
    shift,
    goToNow,
    retry,
    clear,
  }
}
