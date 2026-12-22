// Real-time lightning strikes from the darma-proxy WebSocket relay
// (`${base}/api/lightning/live`). The strikes come from this socket only: there
// is no REST request and no merge.
//
// On connect the relay sends the latest BMKG frame at once, then one frame per
// BMKG push. Each frame REPLACES the previous one. The strikes drawn are those
// of the newest frame dated within the last 30 minutes (lib/lightningLive.ts),
// so a frame of old strikes draws nothing. A timer re-checks the window every
// LIGHTNING_RECHECK_MS, so a strike ages off the map even with no new frame.
//
// The pure rules (parsing, feed time, the 30 minute window) live in
// lib/lightningLive.ts so vitest covers them without a DOM or a socket.

import {
  LIGHTNING_FUTURE_SKEW_MS,
  feedNewestMs as newestOf,
  liveSocketUrl,
  nextReconnectDelayMs,
  parseLiveFramePacket,
  recentStrikes,
  strikeTimeMs,
  strikesFromFeatures,
  type LightningStrike,
} from '../lib/lightningLive'
import { parseLightningSensors, type LightningSensor } from '../lib/lightningSensors'

export type { LightningStrike, LightningSensor }

/** How often the 30 minute window is re-checked while no frame arrives. */
export const LIGHTNING_RECHECK_MS = 15_000

// Module-level so every useLightning() caller shares one socket and one timer.
let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let recheckTimer: ReturnType<typeof setInterval> | null = null
let watching = false
// The newest frame's strikes, exactly as received (before the window filter).
let lastFrame: LightningStrike[] = []
// Consecutive failed connections, for the reconnect backoff.
let failures = 0

export const useLightning = () => {
  const base = useRuntimeConfig().public.darmaProxyBase as string

  // The strikes the map draws: the newest frame, within the last 30 minutes.
  const strikes = useState<LightningStrike[]>('lightning:strikes', () => [])
  const enabled = useState<boolean>('lightning:enabled', () => false)
  // The time of the newest strike in the feed that is not in the future, or
  // null. Shown when the window is empty, so a stale feed says how stale it is.
  const feedNewestMs = useState<number | null>('lightning:feedNewestMs', () => null)
  // The BMKG lightning SENSORS carried by the same frames (lib/lightningSensors.ts).
  // A separate list: it never feeds the strikes. Replaced whole on every frame,
  // and cleared when the socket drops.
  const sensors = useState<LightningSensor[]>('lightning:sensors', () => [])
  // True while the sensor layer is switched on. Frames are only parsed for
  // their sensor list when it is. The map keeps it in step with the LIGHTNING
  // toggle: there is no separate sensors switch.
  const sensorsLayerOn = useState<boolean>('lightning:sensorsLayerOn', () => false)

  /** Re-applies the 30 minute window to the newest frame. */
  function rebuild() {
    const now = Date.now()
    strikes.value = recentStrikes(lastFrame, now)
    // A strike dated far ahead of the page clock is a bad timestamp, not news.
    feedNewestMs.value = newestOf(
      lastFrame.filter(s => (strikeTimeMs(s) ?? Number.POSITIVE_INFINITY) <= now + LIGHTNING_FUTURE_SKEW_MS),
    )
  }

  function applyLiveFrame(raw: string) {
    const packet = parseLiveFramePacket(raw)
    if (!packet) return
    // A successful message resets the consecutive-failure count.
    failures = 0
    // The sensor list rides in the same frame, on its own path.
    if (sensorsLayerOn.value) sensors.value = parseLightningSensors(packet.sensor)
    // Every frame replaces the last one: it is the feed's whole rolling window.
    lastFrame = strikesFromFeatures(packet.features)
    rebuild()
  }

  function openSocket() {
    if (typeof WebSocket === 'undefined') return // SSR or no WebSocket support.
    const ws = new WebSocket(liveSocketUrl(base))
    socket = ws
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data === 'string') applyLiveFrame(ev.data)
    }
    // The browser always fires onclose after onerror, so the teardown and the
    // reconnect live there.
    ws.onclose = () => {
      socket = null
      // The socket's strikes are stale now: drop them rather than draw a frozen
      // window, and clear the sensors, which would otherwise claim a station is
      // online while the feed is down.
      lastFrame = []
      sensors.value = []
      rebuild()
      if (!enabled.value) return
      // Back off by the failures already in a row, then count this one.
      scheduleReconnect()
      failures++
    }
  }

  function scheduleReconnect() {
    if (!enabled.value || socket || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      openSocket()
    }, nextReconnectDelayMs(failures))
  }

  // Drops the socket and any pending reconnect.
  function clearSocket() {
    if (socket) {
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      socket.close()
      socket = null
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
  }

  function stopAutoRefresh() {
    if (recheckTimer) {
      clearInterval(recheckTimer)
      recheckTimer = null
    }
    clearSocket()
    // A sensor readout from a closed socket is stale too.
    sensors.value = []
  }

  function startAutoRefresh() {
    stopAutoRefresh()
    if (!enabled.value) return
    openSocket()
    // Re-check the 30 minute window on a timer, so strikes age off the map
    // even when no frame arrives.
    recheckTimer = setInterval(rebuild, LIGHTNING_RECHECK_MS)
  }

  // Drops every strike and the sensors, without touching the `enabled`
  // preference. Called when the layer is switched off.
  function reset() {
    lastFrame = []
    strikes.value = []
    feedNewestMs.value = null
    sensors.value = []
  }

  if (!watching) {
    watching = true
    watch(enabled, (on) => {
      if (on) {
        startAutoRefresh()
      } else {
        stopAutoRefresh()
        reset()
      }
    })
  }

  return {
    strikes,
    feedNewestMs,
    sensors,
    sensorsLayerOn,
    enabled,
    startAutoRefresh,
    stopAutoRefresh,
    reset,
  }
}
