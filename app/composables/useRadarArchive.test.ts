// The map and the time-range bar each call useRadarArchive(), so request state
// has to be shared between the two instances. Nuxt globals are stubbed; $fetch
// is a fake, so nothing touches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, type Ref } from 'vue'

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
vi.stubGlobal('computed', computed)
vi.stubGlobal('useRuntimeConfig', () => ({ public: { darmaProxyBase: 'https://proxy.test' } }))
vi.stubGlobal('$fetch', (...args: unknown[]) => fetchMock(...args))

const { useRadarArchive } = await import('./useRadarArchive')
const { useRadarApi } = await import('./useRadarApi')

type Opts = { signal: AbortSignal }
const stationOf = (url: string) => new URL(url).pathname.split('/').pop()!
const answer = (name: string) => ({ ok: true, data: { frames: [{ url: `https://wsrv.nl/?url=${name}`, time_utc: '2026-12-22T08:00:00Z', forecast_offset_minutes: null }] } })
const answerStation = async (url: string) => answer(stationOf(url))
const networkError = () => new Error('[GET] "x": <no response> Failed to fetch')
const requested = (i: number) => new URL(fetchMock.mock.calls[i]![0] as string).searchParams
const requestedStations = () => fetchMock.mock.calls.map(c => stationOf(c[0] as string))
const hang = (_url: string, opts: Opts) => new Promise((_r, reject) => {
  opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
})
const loaded = (archive: ReturnType<typeof useRadarArchive>) => Object.keys(archive.framesByStation.value)

beforeEach(() => {
  states.clear()
  fetchMock.mockReset()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-22T08:30:00Z'))
})
afterEach(() => {
  useRadarArchive().clear()
  vi.useRealTimers()
})

describe('useRadarArchive', () => {
  it('loads a list for each station', async () => {
    fetchMock.mockImplementation(answerStation)
    const archive = useRadarArchive()
    await archive.setStations(['JAK', 'SBY'], 'low')
    expect(loaded(archive)).toEqual(['JAK', 'SBY'])
    expect(archive.framesByStation.value.SBY![0]!.url).toContain('SBY')
    expect(archive.loading.value).toBe(false)
  })

  it('requests three stations at a time', async () => {
    fetchMock.mockImplementation(hang)
    void useRadarArchive().setStations(['A', 'B', 'C', 'D', 'E'], 'low')
    expect(requestedStations()).toEqual(['A', 'B', 'C'])
  })

  it('asks only for stations it does not have, for the same window after time passes', async () => {
    fetchMock.mockImplementation(answerStation)
    const archive = useRadarArchive()
    await archive.setStations(['JAK', 'SBY'], 'low')
    vi.setSystemTime(new Date('2026-12-22T08:41:00Z'))
    await archive.setStations(['SBY', 'DPS'], 'low')
    await archive.setStations(['JAK'], 'low')
    expect(requestedStations()).toEqual(['JAK', 'SBY', 'DPS'])
    expect(requested(2).get('end')).toBe(requested(0).get('end'))
    expect(loaded(archive)).toEqual(['JAK'])
  })

  it('aborts and drops requests for stations no longer wanted', async () => {
    const signals: AbortSignal[] = []
    fetchMock.mockImplementation((url: string, opts: Opts) => {
      signals.push(opts.signal)
      return stationOf(url) === 'Z' ? answerStation(url) : hang(url, opts)
    })
    const archive = useRadarArchive()
    void archive.setStations(['A', 'B', 'C', 'D'], 'low')
    await archive.setStations(['Z'], 'low')
    expect(signals.slice(0, 3).map(s => s.aborted)).toEqual([true, true, true])
    expect(requestedStations()).not.toContain('D')
    expect(archive.error.value).toBeNull()
    expect(archive.loading.value).toBe(false)
  })

  it('asks for at most high resolution', async () => {
    fetchMock.mockImplementation(answerStation)
    await useRadarArchive().setStations(['JAK'], 'full')
    expect(requested(0).get('resolution')).toBe('high')
  })

  it('fetches again when the size or product changes', async () => {
    fetchMock.mockImplementation(answerStation)
    const archive = useRadarArchive()
    await archive.setStations(['JAK'], 'low')
    await archive.setStations(['JAK'], 'medium')
    useRadarApi().product.value = 'SRI'
    await archive.setStations(['JAK'], 'medium')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(requested(2).get('product')).toBe('SRI')
  })

  it('changes the window length and keeps its end', async () => {
    fetchMock.mockImplementation(answerStation)
    const archive = useRadarArchive()
    await archive.setStations(['JAK'], 'low')
    await archive.setRange('6h')
    expect(requested(1).get('start')).toBe('202612220230')
    expect(requested(1).get('end')).toBe('202612220830')
    await archive.shift(-60)
    expect(archive.endUtc.value).toBe('202612220730')
    await archive.goToNow()
    expect(archive.endUtc.value).toBe('202612220830')
  })

  it('rides out several failed requests before giving up', async () => {
    fetchMock
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockImplementation(answerStation)
    const archive = useRadarArchive()
    const done = archive.setStations(['JAK'], 'low')
    await vi.runAllTimersAsync()
    await done
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(loaded(archive)).toEqual(['JAK'])
    expect(archive.error.value).toBeNull()
  })

  it('reports failures and retries only what failed', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (stationOf(url) === 'SBY') throw networkError()
      return answerStation(url)
    })
    const archive = useRadarArchive()
    const done = archive.setStations(['JAK', 'SBY'], 'low')
    await vi.runAllTimersAsync()
    await done
    expect(archive.error.value).toBe('Couldn’t load 1 of 2 stations.')
    expect(archive.loading.value).toBe(false)
    fetchMock.mockClear()
    fetchMock.mockImplementation(answerStation)
    await archive.retry()
    expect(requestedStations()).toEqual(['SBY'])
    expect(archive.error.value).toBeNull()
  })

  it('says the archive could not load when every station failed', async () => {
    fetchMock.mockRejectedValue(networkError())
    const archive = useRadarArchive()
    const done = archive.setStations(['JAK'], 'low')
    await vi.runAllTimersAsync()
    await done
    expect(archive.error.value).toBe('Couldn’t load the archive.')
  })

  it('shares one window and its lists between instances', async () => {
    fetchMock.mockImplementation(answerStation)
    const map = useRadarArchive()
    const bar = useRadarArchive()
    await map.setStations(['JAK'], 'low')
    await bar.setRange('6h')
    expect(map.endUtc.value).toBe(bar.endUtc.value)
    expect(loaded(map)).toEqual(['JAK'])
    expect(map.window.value!.endMs - map.window.value!.startMs).toBe(6 * 3_600_000)
  })

  it('leaves nothing behind when cleared mid-request', async () => {
    fetchMock.mockImplementation(hang)
    const archive = useRadarArchive()
    const done = archive.setStations(['JAK'], 'low')
    archive.clear()
    await done
    expect(archive.error.value).toBeNull()
    expect(archive.loading.value).toBe(false)
    expect(archive.window.value).toBeNull()
    expect(archive.stationIds.value).toEqual([])
  })
})
