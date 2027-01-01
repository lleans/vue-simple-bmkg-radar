// Wraps the darma-proxy-rust-cloudflare API. Responses are the standard
// envelope: { ok, cached, cache_age_seconds, pulled_at_utc, data }.
// Worker already caches via the Cloudflare Cache API; we just avoid
// re-fetching during a 30s animation cycle.

import { radarProductInfo, type RadarProductCode } from './radarProducts'
import { withRetry } from './useRadarFetch'
import { routeFrame } from '~/lib/radarFrameUrl'
import { refreshCacheQuery } from '~/lib/radarTimeline'
import { backoffUntil, isRateLimited, parseRetryAfterSeconds } from '~/lib/radarBackoff'

export interface RadarStation {
  id: string
  name: string
  lat: number
  lon: number
}

export interface RadarFrame {
  // The image the mosaic draws. For a combined product (HWIND, SSA) this is
  // the plain product's rain image, and annotated_url is the combined one.
  url: string
  url_original?: string
  annotated_url?: string
  time_utc: string
  forecast_offset_minutes: number | null
}

export interface RadarProduct {
  station: string
  product: string
  latest: RadarFrame
  last_hour: RadarFrame[]
}

export interface RadarTimeseriesPoint {
  time_utc?: string | null
  label?: string
  value: number
  color: string | null
}

export interface RadarTimeseries {
  station: string
  lat: number
  lon: number
  date_utc: string
  units: string
  series: RadarTimeseriesPoint[]
}

export interface RadarVcut {
  station: string
  start_lat: number
  start_lon: number
  stop_lat: number
  stop_lon: number
  datetime_utc: string
  product: string
  image_url: string
  image_url_original?: string
}

export type ImageResolution = 'full' | 'high' | 'medium' | 'low'

export function zoomToResolution(zoom: number): ImageResolution {
  if (zoom >= 8) return 'full'
  if (zoom >= 7) return 'high'
  if (zoom >= 6) return 'medium'
  return 'low'
}

interface Envelope<T> {
  ok: boolean
  cached?: boolean
  data: T
  error?: string
  message?: string
}

/**
 * Typical nowcast answers in ~0.3 s. A request that never answers would hold the
 * station's in-flight slot, and the radar poll waits on it, so the refresh would
 * stop for good. A deadline makes every request finish one way or the other.
 */
const PRODUCT_TIMEOUT_MS = 20_000

async function fetchWithDeadline<T>(url: string, ms = PRODUCT_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    // retry: false: ofetch would otherwise re-send once on 429/5xx; withRetry owns
    // retries, and a 429 must never be retried.
    return await $fetch<T>(url, { signal: controller.signal, retry: false })
  } finally {
    clearTimeout(timer)
  }
}

/** Return a copy of `record` without `key` (used to clear failures). */
function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = { ...record }
  delete next[key]
  return next
}

export const useRadarApi = () => {
  const config = useRuntimeConfig()
  const base = config.public.darmaProxyBase as string

  const stations = useState<RadarStation[]>('radar:stations', () => [])
  const productsByStation = useState<Record<string, RadarProduct>>(
    'radar:products',
    () => ({}),
  )
  const failedStations = useState<Record<string, true>>(
    'radar:failed',
    () => ({}),
  )
  // Stations that failed on the most recent fetch cycle. Unlike
  // `failedStations` (a longer-lived backoff list), this is what the
  // red cross indicator reports, and it is cleared as soon as a station
  // succeeds.
  const failedNow = useState<Record<string, true>>('radar:failedNow', () => ({}))
  const stationsError = useState<string | null>('radar:stationsError', () => null)
  const stationsLoading = useState<boolean>('radar:stationsLoading', () => false)
  const product = useState<RadarProductCode>('radar:product', () => 'CMAX')
  const resolution = useState<ImageResolution>('radar:resolution', () => 'full')
  // productLoading: how many station products are still in flight
  const productsLoading = useState<number>('radar:productsLoading', () => 0)
  // Stations currently waiting on a nowcast response (excludes cache hits).
  // The loading chip in the legend surfaces this list on hover.
  const loadingStations = useState<string[]>('radar:loadingStations', () => [])
  // When each station's nowcast last loaded (ms), for the current product only.
  // A station that comes back into view is force-refreshed when this is old.
  const fetchedAtByStation = useState<Record<string, number>>('radar:fetchedAt', () => ({}))
  // The API answered 429: no radar request goes out before this time (ms); 0 when not paused.
  const backoffUntilMs = useState<number>('radar:backoffUntil', () => 0)

  const fetchStations = async () => {
    stationsLoading.value = true
    stationsError.value = null
    try {
      // One retry for a transient network error or 5xx (it runs once at mount, so
      // a single deploy blip would otherwise leave the map empty); never on a 429.
      const res = await withRetry(() => $fetch<Envelope<{ stations: RadarStation[] }>>(
        `${base}/api/stations`,
        { retry: false },
      ))
      if (res.ok) stations.value = res.data.stations
      else stationsError.value = res.message ?? res.error ?? 'unknown error'
    } catch (e) {
      stationsError.value = e instanceof Error ? e.message : 'network error'
      console.warn('[radar] station list failed', e)
    } finally {
      stationsLoading.value = false
    }
  }

  // One request per station+product at a time: the viewport can change faster
  // than the API answers, so callers may ask for the same station again.
  const inflight = new Map<string, Promise<RadarProduct | null>>()

  // `force` skips the cache and the failure backoff: the tab-return refresh uses
  // it to pull the newest frame list and latest times for the stations in view.
  const fetchProduct = (stationId: string, force = false): Promise<RadarProduct | null> => {
    const code = product.value
    const requestedResolution = resolution.value
    const cached = productsByStation.value[stationId]
    // Paused by a rate limit: keep what we have, send nothing, mark nothing failed.
    if (Date.now() < backoffUntilMs.value) return Promise.resolve(cached ?? null)
    if (!force && cached && cached.product === code) return Promise.resolve(cached)
    if (!force && failedStations.value[stationId]) return Promise.resolve(null)
    const key = `${stationId}:${code}`
    const running = inflight.get(key)
    if (running) return running

    const request = (async () => {
      productsLoading.value++
      loadingStations.value = [...loadingStations.value, stationId]
      try {
        // Transient failures (no CORS header from a mid-deploy instance) are
        // retried; a real API answer is returned as-is.
        const res = await withRetry(() =>
          fetchWithDeadline<Envelope<RadarProduct>>(`${base}/api/nowcast/${stationId}?product=${code}&resolution=${requestedResolution}${refreshCacheQuery(force, Date.now())}`),
        )
        // The product may have been switched while in flight: drop the
        // stale answer instead of mixing products on the map.
        // Same for the resolution: an answer at the old size must not be stored
        // (with a fresh fetch time) after the map cleared it.
        if (product.value !== code || resolution.value !== requestedResolution) return null
        if (res.ok) {
          // Full-resolution frames come back as bucket URLs the mosaic cannot read; route them via wsrv.
          // Combined products are split into rain and annotated images (see routeFrame).
          const info = radarProductInfo(code)
          const rainFrom = info.rainFrom
          const data: RadarProduct = {
            ...res.data,
            latest: routeFrame(res.data.latest, code, rainFrom, info.numbered),
            last_hour: (res.data.last_hour ?? []).map(f => routeFrame(f, code, rainFrom, info.numbered)),
          }
          productsByStation.value = { ...productsByStation.value, [stationId]: data }
          fetchedAtByStation.value = { ...fetchedAtByStation.value, [stationId]: Date.now() }
          failedStations.value = omit(failedStations.value, stationId)
          failedNow.value = omit(failedNow.value, stationId)
          return data
        }
        failedStations.value = { ...failedStations.value, [stationId]: true }
        failedNow.value = { ...failedNow.value, [stationId]: true }
      } catch (e) {
        if (isRateLimited(e)) {
          // The API asked us to slow down: pause every radar request until
          // Retry-After, keep the previous data and do not mark the station failed.
          const now = Date.now()
          const header = (e as { response?: { headers?: { get?: (name: string) => string | null } } })
            .response?.headers?.get?.('retry-after') ?? null
          backoffUntilMs.value = backoffUntil(now, parseRetryAfterSeconds(header, now))
        } else if (product.value === code) {
          failedStations.value = { ...failedStations.value, [stationId]: true }
          failedNow.value = { ...failedNow.value, [stationId]: true }
        }
      } finally {
        productsLoading.value = Math.max(0, productsLoading.value - 1)
        loadingStations.value = loadingStations.value.filter(s => s !== stationId)
      }
      return null
    })().finally(() => inflight.delete(key))

    inflight.set(key, request)
    return request
  }

  // Manual retry support. `failedStations` is a backoff list that makes a
  // station un-fetchable for a while, so a retry has to clear it before the
  // request would actually go out.
  const clearStationFailures = () => {
    failedStations.value = {}
    failedNow.value = {}
  }
  const forceFetchProduct = (stationId: string) => {
    failedStations.value = omit(failedStations.value, stationId)
    failedNow.value = omit(failedNow.value, stationId)
    void fetchProduct(stationId)
  }

  // Fetch the given stations only (the ones in view), with bounded concurrency.
  const fetchProducts = async (ids: string[], concurrency = 6, force = false) => {
    let cursor = 0
    const worker = async () => {
      while (cursor < ids.length) {
        const id = ids[cursor++]
        if (id) await fetchProduct(id, force)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker))
  }

  // Switching product drops the old product's data. Whoever is showing the map
  // reloads what is in view (it watches `product`), so we never fetch all 50.
  const setProduct = (code: RadarProductCode) => {
    if (product.value === code) return
    product.value = code
    productsByStation.value = {}
    fetchedAtByStation.value = {}
    failedStations.value = {}
    failedNow.value = {}
  }

  return {
    base,
    product,
    setProduct,
    resolution,
    stations,
    stationsError,
    stationsLoading,
    productsByStation,
    fetchedAtByStation,
    backoffUntilMs,
    productsLoading,
    loadingStations,
    failedNow,
    clearStationFailures,
    forceFetchProduct,
    fetchStations,
    fetchProduct,
    fetchProducts,
  }
}
