// The map and the time-range bar each call useRadarArchive(), so request state
// has to be shared between the two instances. Nuxt globals are stubbed; $fetch
// is a fake, so nothing touches the network.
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

const { useRadarArchive } = await import('./useRadarArchive')
const { useRadarApi } = await import('./useRadarApi')

const frame = (name: string) => ({ url: `https://wsrv.nl/?url=${name}`, time_utc: '2026-12-22T08:00:00Z', forecast_offset_minutes: null })
const answer = (name: string) => ({ ok: true, data: { station: 'JAK', product: 'CMAX', start_utc: '2026-12-22T07:30:00Z', end_utc: '2026-12-22T08:30:00Z', frames: [frame(name)] } })
const networkError = () => new Error('[GET] "x": <no response> Failed to fetch')
const requested = (i: number) => new URL(fetchMock.mock.calls[i]![0] as string).searchParams

beforeEach(() => {
  states.clear()
  fetchMock.mockReset()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-22T08:30:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useRadarArchive', () => {
  it('asks for at most high resolution', async () => {
    fetchMock.mockResolvedValue(answer('a'))
    useRadarApi().resolution.value = 'full'
    await useRadarArchive().setStation('JAK')
    expect(requested(0).get('resolution')).toBe('high')
  })

  it('fetches again when the resolution changes for the same window', async () => {
    fetchMock.mockResolvedValue(answer('a'))
    useRadarApi().resolution.value = 'low'
    const archive = useRadarArchive()
    await archive.setStation('JAK')
    useRadarApi().resolution.value = 'medium'
    await archive.fetch()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rides out several failed requests before giving up', async () => {
    fetchMock
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(answer('a'))
    const archive = useRadarArchive()
    const done = archive.setStation('JAK')
    await vi.runAllTimersAsync()
    await done
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(archive.frames.value).toHaveLength(1)
    expect(archive.error.value).toBeNull()
  })

  it('reports a readable error when every attempt fails', async () => {
    fetchMock.mockRejectedValue(networkError())
    const archive = useRadarArchive()
    const done = archive.setStation('JAK')
    await vi.runAllTimersAsync()
    await done
    expect(archive.error.value).toBe('Couldn’t load the archive.')
    expect(archive.loading.value).toBe(false)
  })

  it('lets a request from one instance supersede one from the other', async () => {
    let finishFirst!: (v: unknown) => void
    fetchMock
      .mockImplementationOnce(() => new Promise((r) => { finishFirst = r }))
      .mockResolvedValueOnce(answer('newer'))
    const map = useRadarArchive()
    const bar = useRadarArchive()
    const first = map.setStation('JAK')
    await bar.setRange('6h')
    finishFirst(answer('older'))
    await first
    expect(map.frames.value[0]!.url).toContain('newer')
  })

  it('does not stay loading when the user returns to the window already shown', async () => {
    fetchMock
      .mockResolvedValueOnce(answer('a'))
      .mockImplementationOnce(() => new Promise(() => {}))
    const archive = useRadarArchive()
    await archive.setStation('JAK')
    void archive.setRange('6h')
    await archive.setRange('1h')
    expect(archive.loading.value).toBe(false)
  })

  it('leaves no error or spinner behind when cleared mid-request', async () => {
    fetchMock.mockImplementationOnce((_url: string, opts: { signal: AbortSignal }) => new Promise((_r, reject) => {
      opts.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const archive = useRadarArchive()
    const done = archive.setStation('JAK')
    archive.clear()
    await done
    expect(archive.error.value).toBeNull()
    expect(archive.loading.value).toBe(false)
  })
})
