// Tests the socket-only useLightning composable WITHOUT Nuxt.
//
// The composable only touches four auto-imported globals: useRuntimeConfig,
// useState, watch and $fetch. All four are stubbed here before the module is
// imported, so the real composable (not a copy) is exercised. $fetch is stubbed
// only so a test can prove it is NEVER called: the strikes come from the
// WebSocket alone.
//
// The composable keeps its refs AND its socket in module scope (one instance
// per page), and registers its `enabled` watch only once. The tests therefore
// share those refs too: each test starts from the layer's OFF branch
// (resetLayer), which closes the socket and drops every derived ref.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref, type Ref } from 'vue'

const states = new Map<string, Ref<unknown>>()

function useStateStub<T>(key: string, init: () => T): Ref<T> {
  const existing = states.get(key) as Ref<T> | undefined
  if (existing) return existing
  // `ref()` wraps its input in UnwrapRef<T>, which the stub does not need to
  // model: it hands back the same ref on every call, as useState does.
  const created = ref(init()) as unknown as Ref<T>
  states.set(key, created as Ref<unknown>)
  return created
}

const fetchMock = vi.fn()

vi.stubGlobal('useState', useStateStub)
vi.stubGlobal('useRuntimeConfig', () => ({ public: { darmaProxyBase: 'https://proxy.test' } }))
vi.stubGlobal('$fetch', (...args: unknown[]) => fetchMock(...args))
// A minimal WebSocket: the composable only assigns handlers and closes it.
class FakeSocket {
  static last: FakeSocket | null = null
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  closed = false
  constructor(public url: string) { FakeSocket.last = this }
  close() { this.closed = true }
  /** Simulates the relay pushing one frame. */
  push(data: string) { this.onmessage?.({ data }) }
}
vi.stubGlobal('WebSocket', FakeSocket)

// The composable registers a watch on `enabled` when first called. Running the
// callbacks on demand keeps this test free of Vue's scheduler while still
// letting a test drive the toggle (which is what opens the socket).
const watchers: { run: () => void }[] = []
vi.stubGlobal('watch', (source: unknown, cb: (value: unknown) => void) => {
  watchers.push({
    run: () => {
      const v = (source as { value?: unknown })?.value
      cb(v)
    },
  })
  return () => {}
})
function flushWatchers() {
  for (const w of watchers) w.run()
}

/** Puts the composable back to "layer off": the socket and timers are stopped. */
function resetLayer() {
  const l = useLightning()
  l.enabled.value = false
  flushWatchers()
  l.sensorsLayerOn.value = false
}

const { useLightning } = await import('./useLightning')

const NOW = Date.parse('2026-12-22T09:36:00Z')
const NOW_S = NOW / 1000
const ago = (minutes: number) => NOW_S - minutes * 60

/** One socket feature with the feed's own epoch_sec. */
function feature(id: number, current: number, epochSec: number) {
  return {
    properties: { id, current, epoch_sec: epochSec.toFixed(3), time: '' },
    geometry: { type: 'Point', coordinates: [106.8, -6.18] },
  }
}

const SENSORS = JSON.stringify([
  { SerialNumber: 10209, RealName: 'AAILD', Latitude: '-3.687151', Longitude: '128.181503', Online: 1, StrikesPerMinute: 143, StrikesGoodPct: 100, StrikesCorrelatedPct: 67.851321, SatellitesTracked: 12, CaptureLastReceived: '28-Nov-2026 20:17:38', LastConnected: '28-Nov-2026 09:16:52' },
  { SerialNumber: 10083, RealName: 'MDRLD', Latitude: '-7.041423', Longitude: '113.915803', Online: 0, StrikesPerMinute: 0, StrikesGoodPct: 0, StrikesCorrelatedPct: 0, SatellitesTracked: 3, CaptureLastReceived: '28-Nov-2026 20:23:29', LastConnected: '28-Nov-2026 09:16:52' },
])

/** A `data_petir` frame carrying the given features, and optionally a sensor list. */
function frame(features: unknown[], sensor: string | null = null): string {
  const data = JSON.stringify({ type: 'FeatureCollection', features })
  const payload = sensor === null ? { data } : { data, sensor, epoch: 1795869860 }
  return `42["data_petir", ${JSON.stringify(payload)}]`
}

/** Switches the layer on, opens the socket and returns it. */
function openLayer(sensorsOn = false) {
  const l = useLightning()
  l.sensorsLayerOn.value = sensorsOn
  l.enabled.value = true
  flushWatchers()
  const ws = FakeSocket.last!
  ws.onopen?.()
  return { l, ws }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  fetchMock.mockReset()
  FakeSocket.last = null
  resetLayer()
})

afterEach(() => {
  resetLayer()
  vi.useRealTimers()
})

describe('useLightning — socket only', () => {
  it('opens the live socket when the layer goes on, and never requests REST', () => {
    const { ws } = openLayer()
    expect(ws.url).toBe('wss://proxy.test/api/lightning/live')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('draws the strikes of the newest frame that are within the last 30 minutes', () => {
    const { l, ws } = openLayer()
    ws.push(frame([
      feature(1, 13674, ago(5)),
      feature(2, 19429, ago(25)),
      feature(3, 15080, ago(45)),
    ]))
    expect(l.strikes.value.map(s => s.current_ka)).toEqual([13.674, 19.429])
  })

  it('replaces the list on every frame instead of appending to it', () => {
    const { l, ws } = openLayer()
    ws.push(frame([feature(1, 13674, ago(5))]))
    ws.push(frame([feature(2, 19429, ago(2))]))
    expect(l.strikes.value.map(s => s.id)).toEqual([2])
  })

  it('shows a stale frame as nothing, and reports the newest feed time', () => {
    const { l, ws } = openLayer()
    // The frame measured on 2026-12-22: 174 strikes stamped 14 days back, and one
    // dated 20 h ahead of the page clock.
    ws.push(frame([
      feature(10, 17831, 1798003696.023),
      feature(11, 17039, 1796664843),
      feature(12, 9120, 1796664843),
    ]))
    expect(l.strikes.value).toEqual([])
    expect(l.feedNewestMs.value).toBe(1796664843000)
  })

  it('ages a strike out of the map with no new frame, once it passes 30 minutes', () => {
    const { l, ws } = openLayer()
    ws.push(frame([feature(1, 13674, ago(29))]))
    expect(l.strikes.value).toHaveLength(1)
    // No frame arrives; the page's own timer re-checks the window.
    vi.advanceTimersByTime(2 * 60_000)
    expect(l.strikes.value).toEqual([])
  })

  it('clears the strikes and the newest-feed time when the socket drops', () => {
    const { l, ws } = openLayer()
    ws.push(frame([feature(1, 13674, ago(5))]))
    expect(l.strikes.value).toHaveLength(1)
    ws.onclose?.()
    expect(l.strikes.value).toEqual([])
    expect(l.feedNewestMs.value).toBeNull()
  })

  it('stops the socket and the ageing timer when the layer goes off', () => {
    const { l, ws } = openLayer()
    ws.push(frame([feature(1, 13674, ago(5))]))
    l.enabled.value = false
    flushWatchers()
    expect(ws.closed).toBe(true)
    expect(l.strikes.value).toEqual([])
  })
})

describe('useLightning — the socket sensor list', () => {
  it('parses the sensors out of each frame, and keeps them apart from strikes', () => {
    const { l, ws } = openLayer(true)
    ws.push(frame([feature(1, 1000, ago(1))], SENSORS))
    expect(l.sensors.value.map(s => s.id)).toEqual([10083, 10209])
    expect(l.sensors.value.find(s => s.id === 10209)!.strikesPerMinute).toBe(143)
    expect(l.strikes.value).toHaveLength(1)
    expect(l.strikes.value[0]!.current_ka).toBe(1)
  })

  it('replaces the whole sensor list on every frame', () => {
    const { l, ws } = openLayer(true)
    ws.push(frame([feature(1, 1000, ago(1))], SENSORS))
    expect(l.sensors.value).toHaveLength(2)
    ws.push(frame([feature(1, 1000, ago(1))], JSON.stringify([{ SerialNumber: 10150, RealName: 'YOGLD', Latitude: '-7.5', Longitude: '110.3', Online: 1 }])))
    expect(l.sensors.value.map(s => s.id)).toEqual([10150])
  })

  it('clears the sensors when the socket drops', () => {
    const { l, ws } = openLayer(true)
    ws.push(frame([feature(1, 1000, ago(1))], SENSORS))
    expect(l.sensors.value).toHaveLength(2)
    ws.onclose?.()
    expect(l.sensors.value).toEqual([])
  })

  it('keeps a broken sensor field from costing the frame its strikes', () => {
    const { l, ws } = openLayer(true)
    ws.push(frame([feature(1, 1000, ago(1))], 'not json'))
    expect(l.sensors.value).toEqual([])
    expect(l.strikes.value).toHaveLength(1)
  })

  it('does not parse sensors while the sensor layer is off', () => {
    const { l, ws } = openLayer(false)
    ws.push(frame([feature(1, 1000, ago(1))], SENSORS))
    expect(l.sensors.value).toEqual([])
  })
})
