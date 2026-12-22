// Pure helpers for the live lightning feed (see useLightning.ts).
//
// The strikes come from ONE source: the darma-proxy WebSocket relay on
// /api/lightning/live. The relay forwards each BMKG `data_petir` frame as it
// is, so the browser sees exactly what BMKG sends:
//
//   42["data_petir", {"data": "<GeoJSON FeatureCollection as a JSON string>",
//                     "sensor": "<sensor array as a JSON string>", "epoch": <int>}]
//
// Each frame is a rolling window and REPLACES the previous one. A feature
// carries: `id`, `current` (AMPERES), `tanggal` and `time` (the feed's wall
// clock, written as if UTC), `epoch_sec` (the same instant as a UTC epoch in
// seconds, as a string), `menit`, `detector_kode` and `detector`, and a Point
// geometry [lng, lat]. It has NO polarity and NO strike type, so the page does
// not show either.
//
// Freshness: a strike is dated from the feed's own `epoch_sec` (the proxy's
// REST code treats the same feed time as UTC). The page shows only the strikes
// from the last LIGHTNING_HISTORY_MS (30 minutes) of its own clock, so a feed
// that is stale is shown as stale: nothing, and the page says when the newest
// strike was. The page clock is trusted for this comparison, and nothing else.

import { parseDetectorList } from './lightningDetectors'

export interface LightningStrike {
  time_utc: string
  lat: number
  lon: number
  current_ka: number
  // Upstream strike id. It is the de-duplication identity across frames.
  id?: string | number
  // The sensors that detected this strike, as [id, code] pairs, parsed from
  // the strike's `detector_kode` and `detector` lists (see
  // lib/lightningDetectors.ts). Drawn as lines on hover.
  detectors?: { id: number, code: string }[]
}

export interface LightningFeature {
  properties: Record<string, unknown>
  geometry: { type?: string, coordinates: [number, number] }
}

export interface LightningFeatureCollection {
  type: 'FeatureCollection'
  features: LightningFeature[]
}

// The one event we parse off /api/lightning/live.
const LIVE_EVENT = 'data_petir'

/**
 * The raw halves of a `data_petir` frame: the strike FeatureCollection JSON
 * string (`data`) and the sensor array JSON string (`sensor`).
 *
 * parseLiveFrame keeps returning just the FeatureCollection so the strike path
 * is unchanged, while the sensor layer (lib/lightningSensors.ts) reads `sensor`
 * off the same packet without a second parse of the socket text.
 */
export interface LiveFramePacket {
  /** The FeatureCollection, already shape-checked. */
  features: LightningFeatureCollection
  /** The `sensor` field exactly as received: normally a JSON string. */
  sensor: unknown
}

/**
 * Parses one raw text frame down to its two JSON halves. Returns null for every
 * frame that carries no usable strike FeatureCollection — other Socket.IO
 * events ("0{...}", "40...", ...), malformed JSON, or a `data` that is not a
 * FeatureCollection. The `sensor` field is NOT validated here: a broken sensor
 * list must not cost the frame its strikes.
 */
export function parseLiveFramePacket(raw: string): LiveFramePacket | null {
  if (typeof raw !== 'string' || raw[0] !== '4' || raw[1] !== '2') return null
  let packet: unknown
  try {
    packet = JSON.parse(raw.slice(2))
  } catch {
    return null
  }
  if (!Array.isArray(packet) || packet[0] !== LIVE_EVENT) return null
  const payload = packet[1]
  if (typeof payload !== 'object' || payload === null) return null
  const data = (payload as { data?: unknown }).data
  if (typeof data !== 'string') return null
  let fc: unknown
  try {
    fc = JSON.parse(data)
  } catch {
    return null
  }
  if (
    typeof fc !== 'object'
    || fc === null
    || (fc as { type?: unknown }).type !== 'FeatureCollection'
    || !Array.isArray((fc as { features?: unknown }).features)
  ) {
    return null
  }
  return {
    features: fc as LightningFeatureCollection,
    sensor: (payload as { sensor?: unknown }).sensor,
  }
}

/**
 * Parses one raw text frame from the live socket. Returns the parsed
 * FeatureCollection, or null for every frame we must ignore.
 */
export function parseLiveFrame(raw: string): LightningFeatureCollection | null {
  return parseLiveFramePacket(raw)?.features ?? null
}

// --- History window ---------------------------------------------------------

/** How far back the map shows strikes: the last 30 minutes of the page clock. */
export const LIGHTNING_HISTORY_MS = 30 * 60_000

/**
 * How far AHEAD of the page clock a strike may be and still be shown. A small
 * allowance for a page clock that runs a little behind the feed. A strike
 * dated further ahead than this is a bad timestamp, not a live strike.
 */
export const LIGHTNING_FUTURE_SKEW_MS = 60_000

/** One colour for every strike: the socket feed has no strike type. */
export const STRIKE_COLOR = '#FFD700'

// --- Strike mapping ---------------------------------------------------------

// [MEDIUM confidence] The socket's `current` is AMPERES: a normal peak current
// for a return stroke (3–100 kA in the frame measured on 2026-12-22). It is
// divided by 1000 here. The same BMKG field is divided by 1000 by the proxy's
// REST code (`current_ka`), so the two kA values are on the same scale.
export const SOCKET_CURRENT_PER_KA = 1000

/** Socket `current` (amperes) to kA. Non-numeric input yields the 0 kA floor. */
export function socketCurrentToKa(current: unknown): number {
  const amps = Number(current)
  return Number.isFinite(amps) ? amps / SOCKET_CURRENT_PER_KA : 0
}

/**
 * The strike instant of one feature, in epoch ms, or null when it has none.
 * `epoch_sec` is read first (it is the feed's own UTC instant, to the ms);
 * `time` ("YYYY-MM-DD HH:MM:SS", the same clock read as UTC) is the fallback.
 */
function featureTimeMs(p: Record<string, unknown>): number | null {
  const epoch = Number(p.epoch_sec)
  if (typeof p.epoch_sec !== 'undefined' && p.epoch_sec !== '' && Number.isFinite(epoch)) {
    return Math.round(epoch * 1000)
  }
  if (typeof p.time === 'string') {
    const t = Date.parse(`${p.time.trim().replace(' ', 'T')}Z`)
    if (Number.isFinite(t)) return t
  }
  return null
}

/**
 * Maps one socket FeatureCollection to strikes, each dated from the feed's own
 * time. A feature without usable coordinates or without a usable time is
 * skipped. The socket has no `polarity` and no `strike_type`, so none are set:
 * nothing is invented. `current` is converted from amperes to kA.
 */
export function strikesFromFeatures(fc: LightningFeatureCollection): LightningStrike[] {
  const out: LightningStrike[] = []
  for (const f of fc.features) {
    const p = f?.properties ?? {}
    const coords = f?.geometry?.coordinates
    const lat = Number(p.lat ?? coords?.[1])
    const lon = Number(p.lon ?? coords?.[0])
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const at = featureTimeMs(p)
    if (at === null) continue
    const id = p.id
    const detectors = parseDetectorList(p.detector_kode, p.detector).detectors
    out.push({
      ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}),
      time_utc: new Date(at).toISOString(),
      lat,
      lon,
      current_ka: socketCurrentToKa(p.current),
      ...(detectors.length > 0 ? { detectors } : {}),
    })
  }
  return out
}

/** The strike instant in epoch ms, or null when `time_utc` is unusable. */
export function strikeTimeMs(s: LightningStrike): number | null {
  const t = s.time_utc ? Date.parse(s.time_utc) : Number.NaN
  return Number.isFinite(t) ? t : null
}

/**
 * The strikes that belong on the map at `nowMs`: those dated within the last
 * LIGHTNING_HISTORY_MS, and not further ahead than LIGHTNING_FUTURE_SKEW_MS.
 * Input order is kept. A strike with no usable time is dropped.
 */
export function recentStrikes(strikes: readonly LightningStrike[], nowMs: number): LightningStrike[] {
  return strikes.filter((s) => {
    const at = strikeTimeMs(s)
    if (at === null) return false
    const age = nowMs - at
    return age >= -LIGHTNING_FUTURE_SKEW_MS && age <= LIGHTNING_HISTORY_MS
  })
}

/** The newest strike time in epoch ms, or null for an empty list. */
export function feedNewestMs(strikes: readonly LightningStrike[]): number | null {
  let newest: number | null = null
  for (const s of strikes) {
    const at = strikeTimeMs(s)
    if (at !== null && (newest === null || at > newest)) newest = at
  }
  return newest
}

/**
 * Identity of a strike across frames: its id when the feed carries one, plus
 * the 3-decimal position and the kA. The id alone is not unique enough, and the
 * position alone would merge two strikes at one spot, so all three are used.
 */
export function socketKey(s: LightningStrike): string {
  const id = s.id === undefined || s.id === null || s.id === '' ? '' : String(s.id)
  const cur = Number.isFinite(s.current_ka) ? s.current_ka : 0
  return `${id}|${coord3(s.lat)},${coord3(s.lon)}|${cur}`
}

/** Rounds a coordinate to the 3 decimals the strike key compares on. */
export function coord3(n: number): number {
  return Math.round(n * 1000) / 1000
}

// --- Hover card -------------------------------------------------------------

/**
 * Display strings for a strike's hover card:
 *
 *   ⚡ Lightning strike
 *   <time>
 *   12.3 kA
 *
 * kA is always shown with one decimal. The socket has no polarity and no
 * strike type, so the card shows neither.
 */
export interface StrikeDisplay {
  time: string
  detail: string
}

export function strikeDisplay(
  s: LightningStrike,
  formatTime: (iso: string) => string = iso => new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }),
): StrikeDisplay {
  const current = Number(s.current_ka)
  return {
    time: s.time_utc ? formatTime(s.time_utc) : '—',
    detail: Number.isFinite(current) ? `${current.toFixed(1)} kA` : '—',
  }
}

// --- Socket client plumbing -------------------------------------------------

// Reconnect backoff: 3 s, 6 s, 12 s, ... capped at 30 s. `failures` is the
// number of consecutive failures already counted, so the first retry waits
// 3 s and the fifth and later wait the 30 s cap. Starting at 3 s keeps a
// flapping socket well inside the API's new-connection limit per address.
export const RECONNECT_MIN_MS = 3000
export const RECONNECT_MAX_MS = 30_000

export function nextReconnectDelayMs(failures: number): number {
  return Math.min(RECONNECT_MIN_MS * 2 ** Math.max(0, failures), RECONNECT_MAX_MS)
}

/**
 * The live socket URL for a proxy base URL: https→wss, http→ws, plus the
 * /api/lightning/live path.
 */
export function liveSocketUrl(httpBase: string): string {
  return `${httpBase.replace(/^http/i, 'ws')}/api/lightning/live`
}
