// Tests for useRadarApi's request rules around rate limits: the station list
// keeps one retry for a transient 5xx but never retries a 429, a 429 pauses
// requests, and an answer for an old resolution is dropped.
//
// The composable only touches auto-imported globals (useRuntimeConfig,
// useState, $fetch), stubbed below. No network: $fetch is a fake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'

const states = new Map<string, Ref<unknown>>()
function useStateStub<T>(key: string, init: () => T): Ref<T> {
  let s = states.get(key) as Ref<T> | undefined
  if (!s) {
    s = ref(init()) as Ref<T>
    states.set(key, s as Ref<unknown>)
  }
  return s
}

const fetchMock = vi.fn()
vi.stubGlobal('useState', useStateStub)
vi.stubGlobal('useRuntimeConfig', () => ({ public: { darmaProxyBase: 'https://proxy.test' } }))
vi.stubGlobal('$fetch', (...args: unknown[]) => fetchMock(...args))

const { useRadarApi } = await import('./useRadarApi')

function httpError(status: number, retryAfter: string | null = null) {
  return Object.assign(new Error(`HTTP ${status}`), {
    status,
    statusCode: status,
    response: { headers: new Headers(retryAfter ? { 'retry-after': retryAfter } : {}) },
  })
}

const STATIONS = { ok: true, data: { stations: [{ id: 'JAK', name: 'Jakarta', lat: -6, lon: 106 }] } }

beforeEach(() => {
  states.clear()
  fetchMock.mockReset()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('fetchStations', () => {
  it('retries a transient 502 once and loads the stations', async () => {
    fetchMock.mockRejectedValueOnce(httpError(502)).mockResolvedValueOnce(STATIONS)
    const api = useRadarApi()
    const done = api.fetchStations()
    await vi.runAllTimersAsync()
    await done
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(api.stations.value.map(s => s.id)).toEqual(['JAK'])
    expect(api.stationsError.value).toBeNull()
  })

  it('never retries a 429', async () => {
    fetchMock.mockRejectedValue(httpError(429, '30'))
    const api = useRadarApi()
    const done = api.fetchStations()
    await vi.runAllTimersAsync()
    await done
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('fetchProduct', () => {
  const product = (url: string) => ({
    ok: true,
    data: { station: 'JAK', product: 'CMAX', url, latest: { url, time_utc: '2026-12-10T00:00:00Z', forecast_offset_minutes: null }, last_hour: [] },
  })

  it('pauses all requests after a 429 for Retry-After seconds', async () => {
    fetchMock.mockRejectedValueOnce(httpError(429, '20'))
    const api = useRadarApi()
    await api.fetchProduct('JAK')
    expect(api.backoffUntilMs.value - Date.now()).toBe(20_000)
    expect(api.failedNow.value).toEqual({})
    await api.fetchProduct('JAK', true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('drops an answer that arrives after the resolution changed', async () => {
    let resolve!: (v: unknown) => void
    fetchMock.mockReturnValueOnce(new Promise((r) => { resolve = r }))
    const api = useRadarApi()
    api.resolution.value = 'full'
    const pending = api.fetchProduct('JAK')
    // The map switches resolution (and clears the products) while in flight.
    api.resolution.value = 'low'
    api.productsByStation.value = {}
    api.fetchedAtByStation.value = {}
    resolve(product('https://x/full.png'))
    expect(await pending).toBeNull()
    expect(api.productsByStation.value).toEqual({})
    expect(api.fetchedAtByStation.value).toEqual({})
  })
})
