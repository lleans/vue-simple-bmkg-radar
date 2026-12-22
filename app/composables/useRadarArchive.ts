// Wraps `/api/archive/{station}?product=...&start=YYYYMMDDHHmm&end=...`.
// Frames come back ordered oldest -> newest and share the live `RadarFrame`
// shape, so the existing timeline + image cache keep working.

import type { Ref } from 'vue'
import type { RadarFrame } from './useRadarApi'
import { useRadarApi } from './useRadarApi'
import { withRetry } from './useRadarFetch'
import { archiveResolution, archiveWindow } from '~/lib/archiveWindow'
import { withCorsReadableFrame } from '~/lib/radarFrameUrl'

interface ArchiveEnvelope {
  ok: boolean
  data?: { station: string, product: string, start_utc: string, end_utc: string, frames: RadarFrame[] }
  error?: string
  message?: string
}

export type RangeOption = '1h' | '6h' | '24h'

const RANGE_HOURS: Record<RangeOption, number> = { '1h': 1, '6h': 6, '24h': 24 }

// The proxy drops a share of requests (Cloudflare 1102), more than one retry can
// ride out: waits of 1, 2 and 4 s.
const ARCHIVE_ATTEMPTS = 4
const ARCHIVE_RETRY_MS = 1000

// Shared by every caller (the map and the time-range bar), so the newest request
// supersedes the others whoever made it. Requests only happen in the browser.
let inflight: AbortController | null = null
let latestToken = 0

export const useRadarArchive = () => {
  const { base, product: productRef, resolution, stations } = useRadarApi()

  const stationId = useState<string | null>('radar:archive:station', () => null)
  const range = useState<RangeOption>('radar:archive:range', () => '1h')
  // `now` is captured each time the user changes the range so the window
  // stays anchored to the latest frame we asked for. We keep the same
  // endUtc across re-picks for stability.
  const endUtc = useState<string | null>('radar:archive:endUtc', () => null)
  const frames = useState<RadarFrame[]>('radar:archive:frames', () => [])
  const loading = useState<boolean>('radar:archive:loading', () => false)
  const error = useState<string | null>('radar:archive:error', () => null)
  const lastFetchKey = useState<string | null>('radar:archive:key', () => null)

  function compact(date: Date): string {
    return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}`
  }

  function parseUtcMinute(s: string | null): Date | null {
    if (!s || s.length < 12) return null
    const y = +s.slice(0, 4)
    const m = +s.slice(4, 6) - 1
    const d = +s.slice(6, 8)
    const h = +s.slice(8, 10)
    const n = +s.slice(10, 12)
    const date = new Date(Date.UTC(y, m, d, h, n))
    return Number.isNaN(date.getTime()) ? null : date
  }

  async function setStation(id: string | null) {
    stationId.value = id
    if (id) await fetch()
  }

  async function setRange(option: RangeOption) {
    range.value = option
    await fetch()
  }

  async function shift(minutes: number) {
    const endsAt = parseUtcMinute(endUtc.value) ?? new Date()
    endsAt.setUTCMinutes(endsAt.getUTCMinutes() + minutes)
    endUtc.value = compact(endsAt)
    await fetch()
  }

  async function goToNow() {
    endUtc.value = null
    await fetch()
  }

  async function fetch() {
    if (!stationId.value) return
    inflight?.abort()
    const ac = new AbortController()
    inflight = ac
    // Every call gets a token; only the newest one may write state. Without
    // it, the aborted request's catch block could clear the frames that the
    // newer request had already stored.
    const token = ++latestToken
    const station = stationId.value
    const code = productRef.value
    const size = archiveResolution(resolution.value)
    const now = Date.now()
    const { startMs, endMs } = archiveWindow(RANGE_HOURS[range.value], parseUtcMinute(endUtc.value)?.getTime() ?? now, now)
    const end = new Date(endMs)
    const startCompact = compact(new Date(startMs))
    const endCompact = compact(end)
    const key = `${station}:${code}:${size}:${startCompact}:${endCompact}`
    if (key === lastFetchKey.value && frames.value.length) {
      loading.value = false
      error.value = null
      return
    }
    loading.value = true
    error.value = null
    try {
      const params = new URLSearchParams({ product: code, start: startCompact, end: endCompact, resolution: size })
      const res = await withRetry(
        () => $fetch<ArchiveEnvelope>(`${base}/api/archive/${station}?${params}`, { signal: ac.signal, retry: false }),
        { signal: ac.signal, attempts: ARCHIVE_ATTEMPTS, baseDelayMs: ARCHIVE_RETRY_MS },
      )
      // A newer request superseded this one: drop the result entirely.
      if (token !== latestToken) return
      if (!res.ok) throw new Error(res.message ?? res.error ?? 'archive request failed')
      const data = res.data
      endUtc.value = (data?.end_utc ?? end.toISOString()).replace(/[-:]/g, '').slice(0, 12)
      frames.value = (data?.frames ?? []).map(withCorsReadableFrame)
      lastFetchKey.value = key
    } catch {
      // A superseded request must never touch state, otherwise its catch
      // would clear frames the newer request already stored.
      if (token !== latestToken) return
      error.value = 'Couldn’t load the archive.'
      frames.value = []
    } finally {
      if (token === latestToken) loading.value = false
      if (inflight === ac) inflight = null
    }
  }

  function clear() {
    latestToken++
    inflight?.abort()
    loading.value = false
    frames.value = []
    endUtc.value = null
    lastFetchKey.value = null
    error.value = null
  }

  return {
    stationId: stationId as Ref<string | null>,
    range: range as Ref<RangeOption>,
    endUtc: endUtc as Ref<string | null>,
    frames: frames as Ref<RadarFrame[]>,
    loading: loading as Ref<boolean>,
    error: error as Ref<string | null>,
    stations,
    setStation,
    setRange,
    shift,
    goToNow,
    fetch,
    clear,
  }
}
