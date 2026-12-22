import { describe, it, expect } from 'vitest'
import * as lib from './lightningLive'
import {
  LIGHTNING_HISTORY_MS,
  LIGHTNING_FUTURE_SKEW_MS,
  STRIKE_COLOR,
  coord3,
  feedNewestMs,
  liveSocketUrl,
  nextReconnectDelayMs,
  parseLiveFrame,
  recentStrikes,
  socketCurrentToKa,
  socketKey,
  strikeDisplay,
  strikeTimeMs,
  strikesFromFeatures,
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
  type LightningFeature,
  type LightningFeatureCollection,
  type LightningStrike,
} from './lightningLive'

// A socket feature as the relay sends it: Point geometry [lng, lat], no
// polarity, no strike_type, `current` in amperes, and the feed's own time both
// as `time` (WIB wall clock, written as if UTC) and `epoch_sec` (the same
// instant as a UTC epoch in seconds).
function feature(id: number, current: number, lng: number, lat: number, epochSec: number): LightningFeature {
  const epoch = epochSec.toFixed(3)
  return {
    properties: {
      id,
      current,
      detector: 'YOGLD,SMGLD,CLPLD,SRGLD',
      detector_kode: '10150,10149,10148,10084',
      tanggal: new Date(epochSec * 1000).toISOString().slice(0, 10),
      time: new Date(epochSec * 1000).toISOString().slice(0, 19).replace('T', ' '),
      epoch_sec: epoch,
      menit: 0,
    },
    geometry: { type: 'Point', coordinates: [lng, lat] },
  }
}

const NOW = Date.parse('2026-12-22T09:36:00Z')
const NOW_S = NOW / 1000

// The feed's clock for a strike `minutesAgo` before NOW.
const ago = (minutesAgo: number) => NOW_S - minutesAgo * 60

// The frame measured on 2026-12-22 at 09:35 UTC: 183 strikes, 174 of them
// carrying the same timestamp (2026-12-08 00:33 UTC, about 14 days before the
// page clock), one strike dated about 20 h AHEAD of the page clock, and no
// strike in the last 30 minutes. This is the case the page must not show as live.
const MEASURED_FRAME_FEATURES: LightningFeature[] = [
  feature(186990356, 17831, 107.47756958007812, 0.1733500063419342, 1798003696.023),
  feature(179668001, 17039, 101.2, 3.4, 1796664843),
  feature(179668002, 9120, 102.3, 1.1, 1796664843),
  feature(179668003, 21622, 103.4, -0.8, 1796664843),
]


// Seven features shaped like a real captured frame, all inside the 30 minute window.
const CAPTURED_FRAME_FEATURES: LightningFeature[] = [
  feature(169862539, 13674, 101.68727111816406, 3.1699540615081787, ago(3)),
  feature(179668003, 19429, 103.1, 0.5, ago(5)),
  feature(193570327, 15080, 104.2, 1.5, ago(8)),
  feature(193597289, 5471, 105.3, 2.5, ago(11)),
  feature(193570091, 21176, 106.4, 3.5, ago(14)),
  feature(193538866, 21622, 107.5, 4.5, ago(20)),
  feature(193519831, 17357, 108.6, 5.5, ago(25)),
]

function frameOf(features: LightningFeature[]): string {
  const data = JSON.stringify({ type: 'FeatureCollection', features })
  return `42["data_petir", {"data": ${JSON.stringify(data)}, "sensor": "[]", "epoch": 1795869860}]`
}

const FRAME_EPOCH_CLUSTER_MS = 1796664843 * 1000

describe('the strike list is socket-only', () => {
  it('no longer exports the REST merge, the REST poll or their helpers', () => {
    const names = Object.keys(lib)
    for (const gone of [
      'mergeLightning',
      'createRestPoller',
      'REST_REFRESH_MS',
      'restErrorMessage',
      'shouldUseRestFallback',
      'updateSocketWindow',
      'expireSocketWindow',
      'strikeColor',
      'IC_COLOR',
      'CG_COLOR',
    ]) {
      expect(names).not.toContain(gone)
    }
  })

  it('shows at most 30 minutes of history, and says so in one constant', () => {
    expect(LIGHTNING_HISTORY_MS).toBe(30 * 60_000)
  })

  it('draws every strike in one colour (the socket has no strike type)', () => {
    expect(STRIKE_COLOR).toBe('#FFD700')
  })
})

describe('strikesFromFeatures — feed time', () => {
  it('dates each strike from the feed epoch_sec, not from the page clock', () => {
    const [s] = strikesFromFeatures({ type: 'FeatureCollection', features: [
      feature(1, 19429, 103.1, 0.5, 1798002022.12),
    ] })
    expect(s!.time_utc).toBe('2026-12-23T05:00:22.120Z')
    expect(s!.current_ka).toBe(19.429)
    expect(s!.id).toBe(1)
  })

  it('carries no polarity, strike type or arrival stamp: the socket has none', () => {
    const [s] = strikesFromFeatures({ type: 'FeatureCollection', features: [
      feature(2, 13674, 106.8, -6.2, ago(1) ),
    ] })
    expect('polarity' in s!).toBe(false)
    expect('strike_type' in s!).toBe(false)
    expect('arrival_ms' in s!).toBe(false)
  })

  it('falls back to the time field when epoch_sec is missing', () => {
    const [s] = strikesFromFeatures({ type: 'FeatureCollection', features: [
      { properties: { id: 3, current: 5000, time: '2026-12-23 05:00:22' }, geometry: { type: 'Point', coordinates: [106, -6] } },
    ] })
    expect(s!.time_utc).toBe('2026-12-23T05:00:22.000Z')
  })

  it('skips a strike that has no usable time at all', () => {
    const out = strikesFromFeatures({ type: 'FeatureCollection', features: [
      { properties: { id: 4, current: 5000, time: 'nope', epoch_sec: 'nope' }, geometry: { type: 'Point', coordinates: [106, -6] } },
    ] })
    expect(out).toEqual([])
  })

  it('keeps negative currents and converts them the same way', () => {
    const [s] = strikesFromFeatures({ type: 'FeatureCollection', features: [
      feature(5, -42000, 112.64, -7.82, ago(1)),
    ] })
    expect(s!.current_ka).toBe(-42)
  })

  it('skips features without usable coordinates', () => {
    const bad: LightningFeature = {
      properties: { id: 6, current: 5, epoch_sec: String(ago(1)) },
      // @ts-expect-error — malformed geometry: empty coordinates array.
      geometry: { coordinates: [] },
    }
    const ok = feature(7, 5000, 106.8, -6.1, ago(1))
    expect(strikesFromFeatures({ type: 'FeatureCollection', features: [bad, ok] })).toHaveLength(1)
  })

  it('keeps the detector lists from the frame on the strike', () => {
    const [s] = strikesFromFeatures({ type: 'FeatureCollection', features: [
      feature(8, 5000, 106.8, -6.1, ago(1)),
    ] })
    expect(s!.detectors).toEqual([
      { id: 10150, code: 'YOGLD' },
      { id: 10149, code: 'SMGLD' },
      { id: 10148, code: 'CLPLD' },
      { id: 10084, code: 'SRGLD' },
    ])
  })

  it('returns an empty list for an empty frame', () => {
    expect(strikesFromFeatures({ type: 'FeatureCollection', features: [] })).toEqual([])
  })
})

describe('recentStrikes — the 30 minute history', () => {
  const at = (minutesAgo: number): LightningStrike => ({
    time_utc: new Date(NOW - minutesAgo * 60_000).toISOString(),
    lat: -6, lon: 106, current_ka: 10,
  })

  it('keeps strikes from the last 30 minutes and drops older ones', () => {
    const kept = recentStrikes([at(1), at(12), at(29)], NOW)
    expect(kept).toHaveLength(3)
    expect(recentStrikes([at(31), at(45), at(600)], NOW)).toEqual([])
  })

  it('keeps a strike exactly 30 minutes old and drops one 1 ms older', () => {
    expect(recentStrikes([at(30)], NOW)).toHaveLength(1)
    const justOver: LightningStrike = { ...at(30), time_utc: new Date(NOW - 30 * 60_000 - 1).toISOString() }
    expect(recentStrikes([justOver], NOW)).toEqual([])
  })

  it('tolerates a page clock that is slightly behind the feed, and no more', () => {
    expect(LIGHTNING_FUTURE_SKEW_MS).toBe(60_000)
    const ahead30s: LightningStrike = { ...at(0), time_utc: new Date(NOW + 30_000).toISOString() }
    const ahead20h: LightningStrike = { ...at(0), time_utc: new Date(NOW + 20 * 3600_000).toISOString() }
    expect(recentStrikes([ahead30s], NOW)).toHaveLength(1)
    expect(recentStrikes([ahead20h], NOW)).toEqual([])
  })

  it('shows nothing for the frame measured on 2026-12-22: stale and future-dated only', () => {
    const measured = strikesFromFeatures({ type: 'FeatureCollection', features: MEASURED_FRAME_FEATURES })
    expect(measured).toHaveLength(4)
    expect(recentStrikes(measured, NOW)).toEqual([])
    // ...but the newest of them is still readable, so the page can say how stale the feed is.
    expect(feedNewestMs(measured)).toBe(1798003696023)
  })

  it('keeps the frame epoch cluster out of a 30 minute window', () => {
    const cluster = strikesFromFeatures({ type: 'FeatureCollection', features: [
      feature(9, 17039, 101.2, 3.4, FRAME_EPOCH_CLUSTER_MS / 1000),
    ] })
    expect(cluster[0]!.time_utc).toBe(new Date(FRAME_EPOCH_CLUSTER_MS).toISOString())
    expect(recentStrikes(cluster, NOW)).toEqual([])
  })
})

describe('feedNewestMs', () => {
  it('returns the newest strike time, or null for an empty list', () => {
    const a: LightningStrike = { time_utc: '2026-12-22T09:00:00.000Z', lat: 0, lon: 0, current_ka: 1 }
    const b: LightningStrike = { time_utc: '2026-12-22T09:20:00.000Z', lat: 0, lon: 0, current_ka: 1 }
    expect(feedNewestMs([a, b])).toBe(Date.parse(b.time_utc))
    expect(feedNewestMs([])).toBeNull()
  })
})

describe('strikeTimeMs', () => {
  it('reads the strike time from time_utc, and is null when it is unusable', () => {
    expect(strikeTimeMs({ time_utc: '2026-12-22T09:00:00.000Z', lat: 0, lon: 0, current_ka: 1 })).toBe(Date.parse('2026-12-22T09:00:00.000Z'))
    expect(strikeTimeMs({ time_utc: 'nope', lat: 0, lon: 0, current_ka: 1 })).toBeNull()
  })
})

describe('strikeDisplay', () => {
  const s: LightningStrike = { time_utc: '2026-12-22T09:00:00.000Z', lat: -6, lon: 106, current_ka: 19.42 }
  const fmt = (iso: string) => `T(${iso})`

  it('shows the strike time and its current in kA, one decimal', () => {
    const d = strikeDisplay(s, fmt)
    expect(d.time).toBe('T(2026-12-22T09:00:00.000Z)')
    expect(d.detail).toBe('19.4 kA')
  })

  it('has no polarity or type: the socket does not carry them', () => {
    const d = strikeDisplay(s, fmt)
    expect(Object.keys(d).sort()).toEqual(['detail', 'time'])
  })

  it('never formats an ampere-scale current as kA', () => {
    const d = strikeDisplay({ ...s, current_ka: socketCurrentToKa(21622) }, fmt)
    expect(d.detail).toBe('21.6 kA')
  })

  it('tolerates a missing time', () => {
    expect(strikeDisplay({ ...s, time_utc: '' }, fmt).time).toBe('—')
  })
})

describe('socketKey and coord3', () => {
  it('rounds coordinates to 3 decimals, and keys a strike on id, place and kA', () => {
    expect(coord3(-6.18064)).toBe(-6.181)
    const a: LightningStrike = { id: 1, time_utc: 'x', lat: -6.18064, lon: 106.8117, current_ka: 10 }
    const b: LightningStrike = { id: 1, time_utc: 'y', lat: -6.1806, lon: 106.8117, current_ka: 10 }
    expect(socketKey(a)).toBe(socketKey(b))
    expect(socketKey({ ...b, id: 2 })).not.toBe(socketKey(b))
  })
})


describe('parseLiveFrame', () => {
  it('parses a data_petir frame into its FeatureCollection', () => {
    const fc = parseLiveFrame(frameOf(CAPTURED_FRAME_FEATURES))
    expect(fc).not.toBeNull()
    expect(fc!.type).toBe('FeatureCollection')
    expect(fc!.features).toHaveLength(7)
    expect(fc!.features[0]!.properties.current).toBe(13674)
  })

  it('ignores engine/Socket.IO control frames', () => {
    expect(parseLiveFrame('0{"sid":"abc123","upgrades":["websocket"],"pingInterval":25000}')).toBeNull()
    expect(parseLiveFrame('1')).toBeNull()
    expect(parseLiveFrame('2')).toBeNull()
    expect(parseLiveFrame('40{"sid":"abc123"}')).toBeNull()
    expect(parseLiveFrame('41["connect",{}]')).toBeNull()
  })

  it('ignores 42 frames that are not data_petir', () => {
    const data = JSON.stringify({ type: 'FeatureCollection', features: [] })
    expect(parseLiveFrame('42["connect", {"sid":"abc"}]')).toBeNull()
    expect(parseLiveFrame(`42["other_event", {"data": ${JSON.stringify(data)}}]`)).toBeNull()
  })

  it('returns null for malformed frames', () => {
    expect(parseLiveFrame('42not json at all')).toBeNull()
    expect(parseLiveFrame('42["data_petir", {"data": "not a json string"}]')).toBeNull()
    expect(parseLiveFrame('42["data_petir", {"data": "null"}]')).toBeNull()
    expect(parseLiveFrame('42["data_petir", {"sensor": "[]"}]')).toBeNull()
    expect(parseLiveFrame('42["data_petir", {"data": "{}"}]')).toBeNull()
    expect(parseLiveFrame(`42["data_petir", {"data": ${JSON.stringify(JSON.stringify({ type: 'FeatureCollection' }))}}]`)).toBeNull()
  })

  it('returns null for non-string input', () => {
    // @ts-expect-error — defensive: the socket can hand over non-strings.
    expect(parseLiveFrame(null)).toBeNull()
  })
})


describe('socketCurrentToKa', () => {
  it('divides amperes by 1000', () => {
    expect(socketCurrentToKa(13674)).toBe(13.674)
    expect(socketCurrentToKa(19429)).toBe(19.429)
    expect(socketCurrentToKa(5471)).toBe(5.471)
    expect(socketCurrentToKa('21176')).toBe(21.176)
  })

  it('floors unusable input to 0 kA instead of NaN', () => {
    expect(socketCurrentToKa(undefined)).toBe(0)
    expect(socketCurrentToKa(null)).toBe(0)
    expect(socketCurrentToKa('abc')).toBe(0)
    expect(socketCurrentToKa(Number.NaN)).toBe(0)
  })

  it('never yields an ampere-scale number for the observed range', () => {
    // Guards the "13674.0 kA" bug: the whole observed range must read 5–22 kA.
    for (const amps of [5471, 13674, 15080, 17357, 19429, 21622]) {
      const ka = socketCurrentToKa(amps)
      expect(ka).toBeGreaterThan(5)
      expect(ka).toBeLessThan(22)
      expect(`${ka.toFixed(1)} kA`).not.toContain('13674')
    }
  })
})


describe('nextReconnectDelayMs', () => {
  it('backs off from 3 s, doubling each consecutive failure, capped at 30 s', () => {
    expect(RECONNECT_MIN_MS).toBe(3000)
    expect(RECONNECT_MAX_MS).toBe(30_000)
    expect(nextReconnectDelayMs(0)).toBe(3000)
    expect(nextReconnectDelayMs(1)).toBe(6000)
    expect(nextReconnectDelayMs(2)).toBe(12_000)
    expect(nextReconnectDelayMs(3)).toBe(24_000)
    expect(nextReconnectDelayMs(4)).toBe(30_000)
    expect(nextReconnectDelayMs(10)).toBe(30_000)
  })

  it('treats negative failure counts like the first retry', () => {
    expect(nextReconnectDelayMs(-1)).toBe(3000)
  })
})


describe('liveSocketUrl', () => {
  it('switches https to wss and http to ws, appending the live path', () => {
    expect(liveSocketUrl('https://darma-proxy.lleans.dev')).toBe('wss://darma-proxy.lleans.dev/api/lightning/live')
    expect(liveSocketUrl('http://localhost:8787')).toBe('ws://localhost:8787/api/lightning/live')
  })
})

