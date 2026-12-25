<script setup lang="ts">
import { ref, shallowRef, computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Map as MaplibreMap, StyleSpecification } from 'maplibre-gl'
// MapLibre builds its worker URL with a DYNAMIC template literal
// (`new URL(\`./${name}\`, import.meta.url)`), so Vite cannot statically
// analyse it and the worker file is left out of the production bundle.
// Without it the basemap silently fails with "Worker failed to load" and the
// map renders empty. Importing it with ?url makes Vite emit it as an asset,
// and setWorkerUrl points MapLibre at the emitted copy.
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useRadarApi, zoomToResolution, type RadarFrame, type RadarStation, type RadarTimeseries, type RadarVcut } from '~/composables/useRadarApi'
import { useLightning, type LightningStrike } from '~/composables/useLightning'
import { useStationCatalog, catalogIndex } from '~/composables/useStationCatalog'
import { strikeColor, strikeDisplay } from '~/lib/lightningLive'
import { inPaddedBounds, nearestWithin, viewPadFraction, type GeoBounds } from '~/lib/mapBounds'
import { createRepaintTicker, strikeOpacity } from '~/lib/lightningAge'
import { LIGHTNING_UNAVAILABLE_NOTE, LIGHTNING_UNAVAILABLE_TITLE } from '~/lib/lightningAvailability'
import {
  SENSOR_HIT_PX,
  nearestSensor,
  sensorColor,
  sensorDisplay,
  sensorMarkers,
  type SensorMarker,
} from '~/lib/lightningSensors'
import {
  MAX_RING_RADIUS_PX,
  RING_COLOR,
  aliveRings,
  metresPerPixel,
  pushRing,
  ringAlpha,
  ringRadiusPx,
  strikeDotRadiusPx,
  type SoundRing,
} from '~/lib/soundPing'
import { pickNewStrikes, playLightningZap, soundAllowed, soundButtonVisible, takeSoundSlot } from '~/lib/lightningSound'
import {
  LIGHTNING_ENABLED_KEY,
  LIGHTNING_SOUND_KEY,
  browserPrefsStorage,
  readLightningPrefs,
  soundAfterLayerToggle,
  writeBoolPref,
} from '~/lib/lightningPrefs'
import {
  isScanAhead,
  nextLiveWindowEnd,
  shouldPollRadar,
  shouldRefetchOnReturn,
  shouldRefreshLightningOnReturn,
} from '~/lib/radarTimeline'
import {
  DETECTOR_DASH,
  DETECTOR_LINE_COLOR,
  DETECTOR_PULSE_COLOR,
  dashOffsetPx,
  detectorTargets,
  pulsePhase,
  pulseRing,
  sensorsVisible,
  type DetectorTarget,
} from '~/lib/lightningDetectors'
import { createDebouncer, frameForVcut, pickVcutTime } from '~/lib/vcutTime'
import { POLL_BATCH_MAX, pollBatch, staleIds } from '~/lib/radarPoll'
import { useRadarArchive } from '~/composables/useRadarArchive'
import { createImageQueue } from '~/lib/imageQueue'
import { archiveStationIds, archiveZoomNotice } from '~/lib/archiveStations'
import { archiveFrameAt, archiveResolution, archiveTicks } from '~/lib/archiveWindow'
import { RADAR_SCALES, radarProductInfo } from '~/composables/radarProducts'
import { mosaicIndexEdge, mosaicPaletteFor, productHasAnnotations } from '~/lib/radarMosaic'
import { useRadarTimeline } from '~/composables/useRadarTimeline'
import { getCachedLocation, lookupUserLocation, inCoverage } from '~/composables/useUserLocation'
import type { UserLocation } from '~/composables/useUserLocation'
import RadarStationPicker from '~/components/RadarStationPicker.vue'
import { geoDistanceKm, STATION_RADIUS_KM } from '~/lib/geo'
import { createBitmapScaler, useRadarCanvasOverlay, BITMAP_DEFAULT_EDGE, type RadarOverlayStation } from '~/composables/useRadarCanvasOverlay'
import { HoverCardRoot, HoverCardContent, HoverCardPortal, HoverCardTrigger } from 'reka-ui'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '~/components/ui/dialog'

const {
  stations,
  stationsError,
  stationsLoading,
  productsByStation,
  productsLoading,
  loadingStations,
  failedNow,
  clearStationFailures,
  forceFetchProduct,
  fetchStations,
  product,
  setProduct,
  fetchProducts,
  resolution,
  base,
  fetchedAtByStation,
  backoffUntilMs,
} = useRadarApi()

// --- Lightning layer -------------------------------------------------------
const {
  strikes: lightningStrikes,
  socketStrikes: lightningSocketStrikes,
  sensors: lightningSensors,
  sensorsLayerOn: lightningSensorsLayerOn,
  enabled: lightningEnabled,
  lastRestAt: lightningLastRestAt,
  unavailable: lightningUnavailable,
  fetchLightning,
  startAutoRefresh: startLightningRefresh,
  stopAutoRefresh: stopLightningRefresh,
} = useLightning()

// --- Lightning sound cue ---------------------------------------------------
// A short synthesized zap when NEW socket strikes arrive (see
// lib/lightningSound.ts). Off until the user turns the speaker on, and then
// remembered across visits (see the persisted-preferences block below).
const lightningSoundOn = ref(false)
// Strike keys already sounded, and the play timestamps inside the last second
// (the rate limit). Plain module refs, not reactive: nothing renders them.
let soundedKeys: string[] = []
let soundPlays: number[] = []
const tabHidden = ref(false)
// The rings of the sound-travel ping that follows each new strike: they grow
// out of the strike dot at the speed of sound, scaled by SOUND_TIME_SCALE (see
// lib/soundPing.ts). Drawn inside drawLightning(), so no separate timer.
const soundRings = ref<SoundRing[]>([])
// prefers-reduced-motion: no ping ring at all, as asked.
const reducedMotion = ref(false)

// --- Persisted preferences -------------------------------------------------
// Both choices — the lightning layer and the sound cue — survive a reload
// (lib/lightningPrefs.ts). They are READ only in onMounted, never during setup:
// the server rendered the defaults (layer off, sound off), so reading the saved
// values earlier would make the first client render differ from the HTML and
// Vue would report a hydration mismatch. Until mount, both stay off.
// `prefsReady` keeps the pre-mount defaults from overwriting what is saved.
const prefsReady = ref(false)

/**
 * The Lightning button. Turning the layer ON turns the sound ON as well (the
 * rule lives in lightningPrefs.soundAfterLayerToggle): a visitor who switches
 * the layer on hears the cue by default and can still mute it with the
 * speaker. Turning the layer off leaves the sound choice untouched — the
 * speaker button only hides with the layer (soundButtonVisible).
 *
 * The restored values on page load do NOT go through here, so a saved
 * sound=off with layer=on stays off until the user presses the speaker.
 */
function toggleLightningLayer() {
  const next = !lightningEnabled.value
  lightningEnabled.value = next
  lightningSoundOn.value = soundAfterLayerToggle(lightningSoundOn.value, next)
}

// Every change of either choice is written straight through, so the two keys
// always match what is on screen. A blocked or full localStorage is a silent
// no-op (writeBoolPref swallows it) — the toggle still works for this visit.
watch(lightningEnabled, (on) => {
  if (!prefsReady.value) return
  writeBoolPref(browserPrefsStorage(), LIGHTNING_ENABLED_KEY, on)
})
watch(lightningSoundOn, (on) => {
  if (!prefsReady.value) return
  writeBoolPref(browserPrefsStorage(), LIGHTNING_SOUND_KEY, on)
})

function syncTabHidden() {
  tabHidden.value = typeof document !== 'undefined' && document.hidden
}

// The existing visibilitychange listener also refreshes the data when the tab
// comes back (refreshOnReturn, defined with the timeline below).
function onTabVisibilityChange() {
  syncTabHidden()
  if (!tabHidden.value) void refreshOnReturn()
}

// prefers-reduced-motion: the sound-travel ping is decoration, so it is off
// entirely (no ring) when the user asks for reduced motion. Watched live, not
// read once at startup.
let reducedMotionMq: MediaQueryList | null = null
function onReducedMotionChange(e: MediaQueryListEvent) {
  reducedMotion.value = e.matches
}
function setupReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion.value = reducedMotionMq.matches
  reducedMotionMq.addEventListener('change', onReducedMotionChange)
}

// Only the SOCKET window can introduce a new strike, so a REST poll (which
// re-delivers the same 3 minutes) never triggers the sound or the ping.
// The seen-history is advanced BEFORE the mute gate: a strike that arrives
// while the tab is hidden or the toggle is off is still marked as seen, so
// turning the sound on (or coming back to the tab) does not replay a backlog
// of strikes that were already on screen.
//
// ONE watcher does both the zap and the sound-travel ring, because both need
// the SAME `fresh` list: two watchers would see the second one run after
// `soundedKeys` was already advanced, and it would find nothing fresh.
watch(lightningSocketStrikes, (list) => {
  const { fresh, seenKeys } = pickNewStrikes(soundedKeys, list)
  soundedKeys = seenKeys
  if (fresh.length === 0) return
  // The ring does NOT depend on the speaker toggle, only on reduced motion.
  if (!reducedMotion.value && lightningEnabled.value) {
    let rings = soundRings.value
    const now = Date.now()
    for (const s of fresh) {
      rings = pushRing(rings, {
        lat: s.lat,
        lon: s.lon,
        startRadiusPx: strikeDotRadiusPx(s.current_ka),
        startedMs: now,
      })
    }
    if (rings !== soundRings.value) soundRings.value = rings
  }
  if (!soundAllowed({ soundOn: lightningSoundOn.value, layerOn: lightningEnabled.value, hidden: tabHidden.value })) return
  const slot = takeSoundSlot(soundPlays, Date.now())
  soundPlays = slot.plays
  if (slot.allowed) playLightningZap()
})

// Switching the layer off forgets the history, so turning it back on sounds
// for the strikes that reappear (they are genuinely newly drawn again).
watch(lightningEnabled, (on) => {
  if (!on) {
    soundedKeys = []
    soundPlays = []
    soundRings.value = []
    hoveredDetectors.value = []
  }
})


// --- Lightning sensor layer -------------------------------------------------
// The BMKG sensors (station status plus the catalog's positions) follow the
// LIGHTNING toggle: there is no separate switch, so they are drawn and
// hoverable exactly while that layer is on. useLightning only parses the
// frame's sensor field while sensorsLayerOn is true.
// The catalog (contract v1) is fetched ONCE per layer-on, for marker positions
// only. A failed or 502 fetch is normal: the sensors then keep the
// Latitude/Longitude they came with. See composables/useStationCatalog.ts.
const {
  stations: catalogStations,
  fetchOnce: fetchCatalogOnce,
  reset: resetCatalog,
} = useStationCatalog()
const catalogById = computed(() => catalogIndex(catalogStations.value))
// The sensor layer's visibility rule, straight from lib/lightningDetectors.ts
// so the unit-tested function is the one the map actually obeys: on exactly
// while the lightning layer is on, with no separate switch of its own.
const sensorsShown = computed(() => sensorsVisible(lightningSensorsLayerOn.value))
// Socket sensor + the position its marker is drawn at (catalog when matched).
const sensorMarkerList = computed<SensorMarker[]>(() =>
  sensorMarkers(lightningSensors.value, catalogById.value),
)
// The sensor whose card is shown on hover. Same approach as hoveredStrike:
// formatted by sensorDisplay(), drawn from a teleported card.
interface SelectedSensor { title: string, online: boolean, rows: { label: string, value: string }[], lng: number, lat: number }
const hoveredSensor = ref<SelectedSensor | null>(null)

function updateSensorHover(pt: { x: number, y: number }) {
  if (!map || !sensorsShown.value) {
    if (hoveredSensor.value) hoveredSensor.value = null
    return
  }
  const hit = nearestSensor(pt, sensorMarkerList.value, (lon, lat) => map!.project([lon, lat]))
  if (!hit) {
    if (hoveredSensor.value) hoveredSensor.value = null
    return
  }
  const display = sensorDisplay(hit.sensor)
  const cur = hoveredSensor.value
  // Re-place the card when the pointer moves to another sensor, and refresh
  // its text when the same sensor's values change on a new push.
  if (
    !cur
    || cur.title !== display.title
    || cur.lng !== hit.lon
    || cur.lat !== hit.lat
    || JSON.stringify(cur.rows) !== JSON.stringify(display.rows)
  ) {
    hoveredSensor.value = {
      title: display.title,
      online: display.online,
      rows: display.rows,
      lng: hit.lon,
      lat: hit.lat,
    }
  }
}

// Viewport position of the hovered sensor, so the teleported card is
// `fixed`-positioned outside the map's overflow-hidden container. Same
// overlayPos dependency as lightningScreen, so it tracks a pan.
const sensorScreen = computed(() => {
  void overlayPos.value
  if (!map || !sensorsShown.value || !hoveredSensor.value) return null
  const rect = mapContainer.value?.getBoundingClientRect()
  if (!rect) return null
  const p = map.project([hoveredSensor.value.lng, hoveredSensor.value.lat])
  return { x: rect.left + p.x, y: rect.top + p.y }
})
// One switch: the sensors are on exactly while the lightning layer is on.
watch(lightningEnabled, (on) => {
  lightningSensorsLayerOn.value = on
  if (on) {
    void fetchCatalogOnce()
  } else {
    // Off: no sensor list is kept, no card is shown, and the once-only catalog
    // fetch is re-armed for the next switch-on.
    lightningSensors.value = []
    hoveredSensor.value = null
    resetCatalog()
  }
}, { immediate: true })

// Strikes are drawn on their own canvas stacked ABOVE the radar frames. They
// used to be MapLibre layers, but the radar frames are a separate canvas over
// the map, so map-layer strikes always ended up underneath them.
const lightningCanvas = ref<HTMLCanvasElement | null>(null)
// Hover tolerance in CSS px around a strike's centre.
const LIGHTNING_HIT_PX = 8
// The strike whose details are shown on hover. Rendered as a design-system card
// (Teleported out of the map's overflow-hidden container so it never clips).
// `detail` is the "12.3 kA · + polarity" line, pre-formatted in the mapping
// layer together with the type line, which is empty when the feed did not say.
interface SelectedStrike { time: string; currentKa: number; detail: string; polarity: string; type: string; lng: number; lat: number }
const hoveredStrike = ref<SelectedStrike | null>(null)
// The strike under the pointer INCLUDING its detector list, and when the hover
// started (drives the dash offset and the pulse phase, so both animations run
// from the moment the line appears). Not rendered: the canvas reads it.
const hoveredDetectors = shallowRef<DetectorTarget[]>([])
let hoverStartedMs = 0
// A short pulse travels along the line. It is decoration only; the phase is
// derived from hoverStartedMs in the draw pass, so no timer is involved.

// All formatting lives in strikeDisplay() so the template only shows text it
// was given. Polarity and strike_type only come from the REST feed: a socket
// strike covered by no REST strike has neither, so the card then shows just
// the current and hides the type line.
function toSelectedStrike(s: LightningStrike): SelectedStrike {
  const display = strikeDisplay(s)
  return {
    time: display.time,
    currentKa: Number(s.current_ka),
    detail: display.detail,
    polarity: display.polarity,
    type: display.type,
    lng: s.lon,
    lat: s.lat,
  }
}

// Repaint the strike canvas for the current projection. Called on every map
// move (via refreshProjections), on data/enable changes and on resize.
function drawLightning() {
  const el = lightningCanvas.value
  if (!el || !map) return
  const ctx = el.getContext('2d')
  if (!ctx) return
  const css = map.getCanvas()
  const w = css.clientWidth
  const h = css.clientHeight
  const dpr = window.devicePixelRatio || 1
  if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
    el.width = Math.round(w * dpr)
    el.height = Math.round(h * dpr)
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  drawSoundRings(ctx, w, h)
  // Detector lines sit UNDER the dots, so the strike and sensor marks stay
  // crisp on top of them.
  drawDetectorLines(ctx)
  // Sensors sit UNDER the strike dots: a strike is the transient event, a
  // sensor is the stationary station that detected it. They follow the
  // lightning layer (there is no separate toggle).
  // The view box is read once per draw and shared by the sensor and strike
  // loops. It is a cheap lon/lat pre-filter, so off-screen points skip project().
  const geo = viewBounds(map)
  drawSensors(ctx, w, h, geo)
  if (!lightningEnabled.value) return
  // Same 20 px screen margin as the projected check below.
  const strikePad = viewPadFraction(w, h, 20)
  // One clock reading for the whole pass, so every strike is aged against the
  // same instant and the fade cannot step between two strikes drawn in the
  // same frame.
  const nowMs = Date.now()
  for (const s of lightningStrikes.value) {
    if (!inPaddedBounds(s.lat, s.lon, geo, strikePad)) continue
    const p = map.project([s.lon, s.lat])
    if (p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) continue
    // CG strikes bright yellow, IC (in-cloud) a paler tone, unknown gold.
    // Radius grows with |kA|. The colour comes from the mapping layer.
    const k = Math.min(50, Math.abs(Number(s.current_ka) || 0)) / 50
    const color = strikeColor(s)
    // Age fade: both alphas are scaled by the strike's opacity, so a brand new
    // strike is drawn at the full 0.18 / 0.9 and the oldest on screen at 0.2 of
    // that (lib/lightningAge.ts). Colours and radii are untouched.
    const opacity = strikeOpacity(s, nowMs)
    ctx.globalAlpha = 0.18 * opacity
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(p.x, p.y, 7 + 5 * k, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 0.9 * opacity
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.5 + 2.5 * k, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.lineWidth = 0.75
    ctx.strokeStyle = 'rgba(0,0,0,0.45)'
    ctx.stroke()
  }
}

// Sensor markers: a small RING per station, never the filled strike dot, so
// the two layers cannot be mistaken for one another. Red when the sensor is
// online, dark red when it is not. Drawn only while the lightning layer is on (no
// separate sensors switch) AND the socket is live (the sensor list is emptied
// when it drops, so an empty list is already the "not live" case).
function drawSensors(ctx: CanvasRenderingContext2D, w: number, h: number, geo: GeoBounds) {
  if (!map || !sensorsShown.value) return
  // Same 12 px screen margin as the projected check below.
  const pad = viewPadFraction(w, h, 12)
  for (const m of sensorMarkerList.value) {
    if (!inPaddedBounds(m.lat, m.lon, geo, pad)) continue
    const p = map.project([m.lon, m.lat])
    if (p.x < -12 || p.y < -12 || p.x > w + 12 || p.y > h + 12) continue
    ctx.beginPath()
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2)
    ctx.globalAlpha = 0.95
    ctx.strokeStyle = sensorColor(m.sensor)
    ctx.lineWidth = 1.5
    ctx.stroke()
    // A faint halo so a small ring stays findable on a bright radar frame.
    ctx.globalAlpha = 0.15
    ctx.beginPath()
    ctx.arc(p.x, p.y, 7, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
}

// The detector lines for the HOVERED strike: a thin red line from the strike
// to each sensor that detected it, with a slow marching dash, plus a pulsing
// ring on each of those sensors. Everything is derived from hoverStartedMs in
// this one pass, so there is no animation timer: the map's render loop and a
// triggerRepaint request while a line is visible do the redrawing.
function drawDetectorLines(ctx: CanvasRenderingContext2D) {
  const m = map
  if (!m || !lightningEnabled.value || hoveredDetectors.value.length === 0) return
  const strike = hoveredStrike.value
  const targets = hoveredDetectors.value
  if (!strike) return
  const elapsed = Date.now() - hoverStartedMs
  const origin = m.project([strike.lng, strike.lat])
  const points = targets.map(t => m.project([t.lon, t.lat]))

  // 1. The line itself: a thin dashed red line. A soft dark under-line keeps
  //    it visible over a bright radar frame.
  for (const p of points) {
    ctx.beginPath()
    ctx.moveTo(origin.x, origin.y)
    ctx.lineTo(p.x, p.y)
    ctx.globalAlpha = 0.25
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'
    ctx.lineWidth = 3
    ctx.setLineDash([])
    ctx.stroke()
    ctx.globalAlpha = 0.85
    ctx.strokeStyle = DETECTOR_LINE_COLOR
    ctx.lineWidth = 1.25
    ctx.setLineDash([...DETECTOR_DASH])
    // Negative offset marches the dashes towards the sensor. With reduced
    // motion the dashes stand still (the line is still drawn, just not moving).
    ctx.lineDashOffset = reducedMotion.value ? 0 : -dashOffsetPx(elapsed)
    ctx.stroke()
  }
  ctx.setLineDash([])
  ctx.lineDashOffset = 0

  // 2. A pulse on each detecting sensor: the same grow-and-fade ring as the
  //    strike ping, in teal, repeating for as long as the line is shown. Under
  //    prefers-reduced-motion the sensors keep their normal static ring and
  //    nothing pulses.
  if (!reducedMotion.value) {
    const ring = pulseRing(pulsePhase(elapsed))
    for (const p of points) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, ring.radius, 0, Math.PI * 2)
      ctx.globalAlpha = ring.alpha
      ctx.strokeStyle = DETECTOR_PULSE_COLOR
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    // One more frame while the lines are on screen: the dash and the pulse
    // move on their own, with no timer.
    m.triggerRepaint()
  }
}

// The sound-travel rings. Radius and alpha come from lib/soundPing.ts; this
// only projects and strokes. Finished rings are dropped here, in the same draw
// pass, so nothing needs its own timer.
function drawSoundRings(ctx: CanvasRenderingContext2D, w: number, h: number) {
  if (!map || soundRings.value.length === 0) return
  if (!lightningEnabled.value || reducedMotion.value) {
    if (soundRings.value.length > 0) soundRings.value = []
    return
  }
  const now = Date.now()
  // Map scale at the map centre: metres-per-pixel, for the wave's speed.
  const mpp = metresPerPixel(map.getZoom(), map.getCenter().lat)
  const alive = aliveRings(soundRings.value, now, mpp)
  if (alive.length !== soundRings.value.length) soundRings.value = alive
  for (const r of alive) {
    const p = map.project([r.lon, r.lat])
    if (p.x < -MAX_RING_RADIUS_PX || p.y < -MAX_RING_RADIUS_PX || p.x > w + MAX_RING_RADIUS_PX || p.y > h + MAX_RING_RADIUS_PX) continue
    const elapsed = now - r.startedMs
    const radius = ringRadiusPx(elapsed, mpp, r.startRadiusPx)
    ctx.globalAlpha = ringAlpha(elapsed)
    ctx.strokeStyle = RING_COLOR
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  // Rings are only young for a few seconds, so request another frame while
  // any are alive. The map's own render loop repaints on every move anyway.
  if (alive.length > 0) map.triggerRepaint()
}

// The map view as a plain lon/lat box, for the geographic pre-filter.
function viewBounds(m: MaplibreMap): GeoBounds {
  const b = m.getBounds()
  return { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }
}

// Nearest visible strike within the hit radius of a CSS-px point, or null.
// The geographic pre-filter skips strikes that cannot be within LIGHTNING_HIT_PX
// of the point, so a hit test does not project every strike.
function nearestLightningStrike(pt: { x: number, y: number }): LightningStrike | null {
  if (!map || !lightningEnabled.value) return null
  const css = map.getCanvas()
  return nearestWithin(
    pt,
    lightningStrikes.value,
    (lon, lat) => map!.project([lon, lat]),
    LIGHTNING_HIT_PX,
    viewBounds(map),
    viewPadFraction(css.clientWidth, css.clientHeight, LIGHTNING_HIT_PX),
  )
}

// Nearest sensor within SENSOR_HIT_PX (10 px), or null. Pure helper does the
// maths; this only supplies the projection.
function nearestSensorAt(pt: { x: number, y: number }): SensorMarker | null {
  if (!map || !sensorsShown.value) return null
  return nearestSensor(pt, sensorMarkerList.value, (lon, lat) => map!.project([lon, lat]), SENSOR_HIT_PX)
}

// `hit` is the strike under the pointer, computed ONCE by the caller
// (handleMapMove) and shared with the cursor. It is null while a VCUT or point
// tool is active.
function updateLightningHover(pt: { x: number, y: number }, hit: LightningStrike | null) {
  if (!map) return
  // The strike hit test keeps PRIORITY: when a strike and a sensor are both
  // under the pointer, the strike card wins and no sensor card is shown.
  if (!hit) {
    if (hoveredStrike.value) hoveredStrike.value = null
    if (hoveredDetectors.value.length > 0) hoveredDetectors.value = []
  } else {
    const next = toSelectedStrike(hit)
    const cur = hoveredStrike.value
    const sameStrike = !!cur && cur.lng === next.lng && cur.lat === next.lat && cur.time === next.time
    if (!sameStrike) {
      hoveredStrike.value = next
      // The detector lines follow the HOVERED strike only, so they are
      // recomputed here, once per hover (not per frame), and the animation
      // restarts from zero for the new one.
      hoveredDetectors.value = detectorTargets(hit, sensorMarkerList.value, catalogById.value)
      hoverStartedMs = Date.now()
      if (hoveredDetectors.value.length > 0) map?.triggerRepaint()
    }
  }
  if (hit) {
    if (hoveredSensor.value) hoveredSensor.value = null
    return
  }
  updateSensorHover(pt)
}

watch([lightningStrikes, lightningEnabled], () => {
  drawLightning()
  if (!lightningEnabled.value) hoveredStrike.value = null
}, { deep: false })

// The age fade only moves if the canvas is repainted as time passes, and
// nothing else repaints the strike layer between socket frames (~5 s) or during
// a REST-only spell (~5 min). So one 1 s interval (LIGHTNING_REPAINT_MS in
// lib/lightningAge.ts) redraws while the layer is on — a repaint only, no fetch
// and no merge — and is stopped when the layer goes off or the component
// unmounts (see onUnmounted).
const fadeTicker = createRepaintTicker(() => drawLightning())
watch(lightningEnabled, (on) => {
  if (on) fadeTicker.start()
  else fadeTicker.stop()
}, { immediate: true })

// Repaint when the sensor layer's data or toggle changes, and drop the card
// when the layer goes away.
watch([sensorMarkerList, lightningSensorsLayerOn], () => {
  drawLightning()
  if (!sensorsShown.value) hoveredSensor.value = null
}, { deep: false })
const archive = useRadarArchive()
const mode = ref<'live' | 'archive'>('live')

// Basemap follows the app theme.
const colorMode = useColorMode()

const mapContainer = ref<HTMLDivElement | null>(null)
const mapReady = ref(false)
const vcutMode = ref(false)
const vcutStart = ref<[number, number] | null>(null)
const vcutEnd = ref<[number, number] | null>(null)
// Manually chosen anchor radar for the cut line. `null` = auto-pick the
// nearest station, mirroring the Rain Perception panel's Radar selector.
const vcutStationId = ref<string | null>(null)
const vcutLoading = ref(false)
const vcutError = ref('')
const vcutResult = ref<RadarVcut | null>(null)
// Set when the user dismisses the VCUT dialog (Escape, backdrop, × or Dismiss).
// Keeps a fetch that is still in flight from reopening the dialog on arrival;
// requestVcut() clears it so a freshly drawn cut always shows.
const vcutDismissed = ref(false)
// A request that never answers must not leave the spinner on: it is aborted
// after this long. The proxy answers in a few seconds (typically under 4 s).
const VCUT_TIMEOUT_MS = 30_000
// Each request gets a sequence number. Only the newest may set the result, so a
// radar picked mid-load (or a playhead re-run) cannot land a stale result. The
// older requests are NOT aborted: during playback a re-run fires about every
// 1.5 s, and aborting the previous one would starve every request.
let vcutRequestSeq = 0
const vcutDialogOpen = computed(() =>
  (vcutLoading.value || !!vcutResult.value || !!vcutError.value) && !vcutDismissed.value,
)

// Stations whose 250 km radar coverage intersects the VCUT line midpoint
const vcutIntersectingStations = computed(() => {
  if (!vcutStart.value || !vcutEnd.value) return []
  const midpoint = { lat: (vcutStart.value[1] + vcutEnd.value[1]) / 2, lon: (vcutStart.value[0] + vcutEnd.value[0]) / 2 }
  return stations.value
    .map(s => ({ ...s, distKm: geoDistanceKm(midpoint.lon, midpoint.lat, s.lon, s.lat) }))
    .filter(s => s.distKm <= STATION_RADIUS_KM)
    .sort((a, b) => a.distKm - b.distKm)
})
const timeseriesOpen = ref(false)
const timeseriesLoading = ref(false)
const timeseriesError = ref('')
const timeseriesErrorDetail = ref('')
const timeseriesResult = ref<RadarTimeseries | null>(null)
const timeseriesCoords = ref<{ lat: number, lon: number } | null>(null)

// Midpoint of the VCUT line (finished result first, then the in-progress
// start/end points). Anchors the VCUT panel's station picker grouping.
const vcutAnchor = computed<{ lat: number, lon: number } | null>(() => {
  if (vcutResult.value) {
    const r = vcutResult.value
    return { lat: (r.start_lat + r.stop_lat) / 2, lon: (r.start_lon + r.stop_lon) / 2 }
  }
  if (vcutStart.value && vcutEnd.value) {
    return { lat: (vcutStart.value[1] + vcutEnd.value[1]) / 2, lon: (vcutStart.value[0] + vcutEnd.value[0]) / 2 }
  }
  return null
})

// The radar the cut is drawn from, shown in the dialog from the start: the one
// the user picked, else the nearest to the line (the same auto-pick requestVcut uses).
const vcutPickedStationId = computed<string | null>(() => {
  if (vcutStationId.value) return vcutStationId.value
  if (vcutStart.value && vcutEnd.value) return vcutStationFor(vcutStart.value, vcutEnd.value)?.id ?? null
  return null
})

// Point the main station picker groups "In range" stations around: the rain
// point wins while its panel is open, otherwise the VCUT line midpoint.
const activeAnchor = computed<{ lat: number, lon: number } | null>(() => {
  if (timeseriesOpen.value && timeseriesCoords.value) return timeseriesCoords.value
  return vcutAnchor.value
})
const timeseriesStationId = ref<string | null>(null)
const timeseriesDateOption = ref<'today' | 'yesterday'>('today')
const pointMode = ref(false)
const isSafari = ref(false)

function startPointMode() {
  pointMode.value = true
  vcutMode.value = false
  hoveredStrike.value = null
  if (map) map.getCanvas().style.cursor = 'crosshair'
}

function cancelPointMode() {
  pointMode.value = false
  if (map) map.getCanvas().style.cursor = ''
}

function togglePointMode() {
  if (pointMode.value) {
    cancelPointMode()
  } else if (timeseriesOpen.value) {
    closeTimeseries()
  } else {
    startPointMode()
  }
}

function closeTimeseries() {
  timeseriesOpen.value = false
  timeseriesError.value = ''
  timeseriesErrorDetail.value = ''
}
let map: MaplibreMap | null = null

// 'all' shows every station's frame; 'selected' shows only the picked
// station's frame, dimming the rest. Picking happens through the
// dropdown, not by clicking the badges on the map.
const viewMode = ref<'all' | 'selected'>('all')
const selectedStationId = ref<string | null>(null)
// Station whose dot is under the pointer. Drives the image fade and its name tag.
const hoveredId = ref<string | null>(null)
// Every computed here reads its reactive inputs (overlayPos, the point ref)
// BEFORE the `!map` check. `map` is a plain `let`, so it is not reactive: if
// the computed first runs before initMap() (it does, during render), an early
// return would track nothing and stay cached as null forever. Reading the refs
// first keeps the dependencies registered; overlayPos only changes when the
// projection changes, so this does not recompute per frame.
const vcutStartScreen = computed(() => {
  void overlayPos.value
  const start = vcutStart.value
  if (!map || !start) return null
  const p = map.project(start)
  return { x: p.x, y: p.y }
})
const vcutEndScreen = computed(() => {
  void overlayPos.value
  const end = vcutEnd.value
  if (!map || !end) return null
  const p = map.project(end)
  return { x: p.x, y: p.y }
})

const timeseriesScreen = computed(() => {
  void overlayPos.value
  const coords = timeseriesCoords.value
  if (!map || !coords) return null
  const p = map.project([coords.lon, coords.lat])
  return { x: p.x, y: p.y }
})

// Viewport (not container-relative) position of the selected lightning strike,
// so the Teleported info card can be `fixed`-positioned outside the map's
// overflow-hidden container. Recomputes on every map move via overlayPos.
const lightningScreen = computed(() => {
  void overlayPos.value
  if (!map || !lightningEnabled.value || !hoveredStrike.value) return null
  const rect = mapContainer.value?.getBoundingClientRect()
  if (!rect) return null
  const p = map.project([hoveredStrike.value.lng, hoveredStrike.value.lat])
  return { x: rect.left + p.x, y: rect.top + p.y }
})

// Stations whose 250km radar coverage intersects the sampled point
const intersectingStations = computed(() => {
  if (!timeseriesCoords.value) return []
  const { lat, lon } = timeseriesCoords.value
  return stations.value
    .map(s => ({ ...s, distKm: geoDistanceKm(lon, lat, s.lon, s.lat) }))
    .filter(s => s.distKm <= STATION_RADIUS_KM)
    .sort((a, b) => a.distKm - b.distKm)
})

const DEFAULT_VIEW = { center: [118, -2.5] as [number, number], zoom: 4 }
// Zoom for a located visitor: a region with nearby radars, not the country.
const LOCAL_ZOOM = 7

function pickStation(id: string | null) {
  selectedStationId.value = id
  viewMode.value = id ? 'selected' : 'all'
  // Only stations in view are loaded, so bring the picked one into view.
  const s = id ? stations.value.find(x => x.id === id) : null
  if (s && map) {
    map.flyTo({ center: [s.lon, s.lat], zoom: map.getZoom(), essential: true })
  }
}

interface RadarEnvelope<T> {
  ok: boolean
  data: T
  error?: string
  message?: string
}

// `ok:false` envelopes normally arrive with HTTP 200, so ofetch resolves
// instead of throwing. Rethrow them in the shape ofetch uses for non-2xx
// replies (parsed body on `data`) so both error paths are read the same way.
function envelopeError(res: RadarEnvelope<unknown>, fallback: string): Error {
  return Object.assign(new Error(res.message ?? res.error ?? fallback), { data: res })
}

function formatUtcMinute(date: Date): string {
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}`
}

// "lat, lon" label such as "-7.100°, +112.200°", as the Rain Perception panel writes its point.
function formatCoord(lat: number, lon: number): string {
  return `${lat >= 0 ? '+' : ''}${lat.toFixed(3)}°, ${lon >= 0 ? '+' : ''}${lon.toFixed(3)}°`
}

function vcutStationFor(start: [number, number], end: [number, number]) {
  const midpoint: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  let nearest: RadarStation | null = null
  let distance = Infinity
  for (const station of stations.value) {
    const d = (station.lon - midpoint[0]) ** 2 * Math.cos(midpoint[1] * Math.PI / 180) ** 2 + (station.lat - midpoint[1]) ** 2
    if (d < distance) { distance = d; nearest = station }
  }
  return nearest
}

function startVcut() {
  vcutMode.value = true
  // VCUT and Rain Point are mutually exclusive: entering one leaves the other.
  // (startPointMode already clears vcutMode; mirror it here.)
  pointMode.value = false
  hoveredStrike.value = null
  vcutStart.value = null
  vcutEnd.value = null
  vcutError.value = ''
  vcutResult.value = null
  closeTimeseries()
  timeseriesResult.value = null
}

function cancelVcut() {
  vcutMode.value = false
  vcutStart.value = null
  vcutEnd.value = null
  if (map) map.getCanvas().style.cursor = ''
}

// Dismissing the result must also clear the drawn line and its endpoint
// markers, not just hide the panel.
function closeVcutResult() {
  vcutResult.value = null
  vcutError.value = ''
  vcutStart.value = null
  vcutEnd.value = null
}

// Every way of closing the VCUT dialog (Escape, backdrop, ×, Dismiss) lands
// here, so the drawn line and endpoints are always cleared with it.
function dismissVcut() {
  vcutDismissed.value = true
  closeVcutResult()
}

function onVcutDialogOpenChange(open: boolean) {
  if (!open) dismissVcut()
}

// "Try again" re-uses the drawn line, which stays set until the dialog closes.
function retryVcut() {
  if (vcutStart.value && vcutEnd.value) void requestVcut(vcutStart.value, vcutEnd.value)
}

// Playhead moves re-run an already-drawn cut, for the frame the playhead
// settles on. Debounced (VCUT_DEBOUNCE_MS) so dragging the seekbar or the
// 1.5 s animation does not fire one request per frame. The drawn line, and any
// manually picked anchor radar, are kept: same start and end points. The
// watchers live next to the timeline below, which owns frameIdx.
const vcutRerun = createDebouncer(() => {
  if (!vcutStart.value || !vcutEnd.value) return
  void requestVcut(vcutStart.value, vcutEnd.value)
})

// The frame the seekbar shows, for the radar of the cut. In archive mode that is
// the radar's own frame at the tick; a radar that is not loaded has none and
// falls back. In live mode framesRef is the synthesized 5-minute window that
// every station is sampled against, so the playhead applies to any radar and
// warmVisible() already loads that frame for each station.
function vcutFrameFor(stationId: string): RadarFrame | null {
  if (mode.value === 'archive') return targetFrameFor(stationId, frameIdx.value)
  return frameForVcut(framesRef.value, frameIdx.value, true)
}

async function requestVcut(start: [number, number], end: [number, number]) {
  vcutDismissed.value = false
  // A manually chosen anchor radar wins over the auto-pick nearest the line.
  const station = vcutStationId.value
    ? stations.value.find(s => s.id === vcutStationId.value) ?? null
    : vcutStationFor(start, end)
  if (!station) { vcutError.value = 'Radar station list is not ready.'; vcutMode.value = false; return }
  // The cut follows the seekbar: the time of the frame the playhead is on for
  // this radar. Only when no frame is selected does it fall back to the
  // radar's latest scan time (and then to now minus 5 minutes), as before.
  const picked = pickVcutTime({
    frameTimeUtc: vcutFrameFor(station.id)?.time_utc,
    fallbackUtc: productsByStation.value[station.id]?.latest?.time_utc,
    nowMs: Date.now(),
  })
  vcutResult.value = null
  vcutMode.value = false
  if (!picked.ok) {
    // Older than the proxy's 48 hour limit: say so instead of sending a
    // request that can only fail, and keep the panel (and its line) open.
    vcutLoading.value = false
    vcutError.value = picked.error
    return
  }
  const date = new Date(picked.ms)
  // Only the newest request may set the result (see vcutRequestSeq).
  const seq = ++vcutRequestSeq
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), VCUT_TIMEOUT_MS)
  vcutLoading.value = true
  vcutError.value = ''
  try {
    const params = new URLSearchParams({
      start_lat: String(start[1]), start_lon: String(start[0]),
      stop_lat: String(end[1]), stop_lon: String(end[0]),
      datetime: formatUtcMinute(date),
      resolution: resolution.value,
    })
    const res = await $fetch<RadarEnvelope<RadarVcut>>(`${base}/api/vcut/${station.id}?${params}`, { signal: controller.signal, retry: false })
    // Dismissed or superseded while in flight: drop the result.
    if (vcutDismissed.value || seq !== vcutRequestSeq) return
    if (!res.ok) throw envelopeError(res, 'Could not generate vertical cut.')
    if (!res.data?.image_url || /\/nodata\.png(?:$|\?)/i.test(res.data.image_url)) {
      throw new Error('No vertical-cut data is available for that time. Try a different line or a more recent observation.')
    }
    vcutResult.value = res.data
  } catch (e) {
    // Surface a short, user-readable message; the raw URL/status stays in
    // the console for debugging.
    console.warn('[radar] vcut failed', e)
    if (vcutDismissed.value || seq !== vcutRequestSeq) return
    vcutError.value = friendlyVcutError(e)
  } finally {
    clearTimeout(timer)
    if (seq === vcutRequestSeq) vcutLoading.value = false
  }
}

interface UpstreamErrorParts {
  // Best human-readable explanation: the proxy envelope's message, then the
  // cleaned fetch message, then the proxy's machine code.
  message: string
  // Machine-readable code from the proxy envelope (e.g. "upstream_unavailable").
  code: string
  // HTTP status of the proxy response, when ofetch reported one.
  status: number | null
  // True when the response itself carried something to show. A bare network
  // failure has none, so the UI can skip the "exact error" pill.
  hasDetail: boolean
}

// Nuxt's $fetch (ofetch) throws an error carrying the parsed response body and
// status for non-2xx replies. Pull the proxy's upstream message and code out of
// it so the UI can explain WHY the request failed instead of only echoing
// ofetch's "[GET] <url>: 502 Bad Gateway" wrapper.
function upstreamErrorParts(e: unknown): UpstreamErrorParts {
  const err = e as any
  const data = err?.data
  const dataMessage = typeof data?.message === 'string' ? data.message.trim() : ''
  const code = typeof data?.error === 'string' ? data.error.trim() : ''
  const statusRaw = err?.statusCode ?? err?.status
  const status = typeof statusRaw === 'number' && Number.isFinite(statusRaw) ? statusRaw : null
  const raw = (e instanceof Error ? e.message : String(e ?? '')) || ''
  const cleaned = raw
    .replace(/^\[[A-Z]+\]\s*"[^"]*"\s*/i, '')
    .replace(/^:\s*/, '')
    .replace(/\s*<no response>\s*$/i, '')
    .trim()
  return {
    message: dataMessage || cleaned || code,
    code,
    status,
    hasDetail: !!dataMessage || !!code || status !== null,
  }
}

// "HTTP 502 (upstream_unavailable): Upstream status 500: upstream status 500"
// Empty when the error carries no response detail (e.g. a network failure).
function formatUpstreamDetail(e: unknown): string {
  const { message, code, status, hasDetail } = upstreamErrorParts(e)
  if (!hasDetail) return ''
  const prefix = [status !== null ? `HTTP ${status}` : '', code ? `(${code})` : '']
    .filter(Boolean)
    .join(' ')
  if (prefix && message && message !== code) return `${prefix}: ${message}`
  return prefix || message
}

function friendlyVcutError(e: unknown): string {
  // Our own timeout (see VCUT_TIMEOUT_MS) aborts the request.
  if ((e as { name?: string })?.name === 'AbortError') {
    return 'The radar proxy took too long to answer. Try again.'
  }
  // Surface a short, user-readable reason, keeping the proxy's own upstream
  // message (and its code/status) instead of ofetch's "[GET] <url>: 502" text.
  const { message, code } = upstreamErrorParts(e)
  if (/Failed to fetch|NetworkError/i.test(`${code} ${message}`)) {
    return 'Could not reach the radar proxy. Check your connection and try again.'
  }
  const text = formatUpstreamDetail(e) || message
  if (!text) return 'Could not generate vertical cut. Please try again.'
  return text.length > 200 ? text.slice(0, 200) + '…' : text
}

function getUtcDateCompact(offsetDays = 0): string {
  const d = new Date(Date.now() - offsetDays * 86_400_000)
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
}

function friendlyTimeseriesError(e: unknown): string {
  const { message, code, status } = upstreamErrorParts(e)
  const haystack = `${code} ${message}`
  if (/Failed to fetch|NetworkError/i.test(haystack)) {
    return 'Could not reach the radar proxy. Check your connection and try again.'
  }
  // Any proxy error whose message/code names the upstream (unavailable,
  // timeout, parse error, ...) means BMKG itself is the problem.
  if (/upstream/i.test(haystack)) {
    return 'BMKG upstream data is currently unavailable for this station (or has no point observation for this date).'
  }
  if (status !== null && status >= 500) {
    return 'The radar proxy could not load this point right now. Please try again shortly.'
  }
  return message || 'Could not load point timeseries.'
}

function formatTimeseriesTime(p: RadarTimeseriesPoint): string {
  if (p.time_utc) {
    try {
      const d = new Date(p.time_utc)
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
    } catch {
      // fallback to label
    }
  }
  return p.label || '--:--'
}

async function requestTimeseries(lngLat?: { lat: number, lng: number }) {
  if (lngLat) {
    timeseriesCoords.value = { lat: lngLat.lat, lon: lngLat.lng }
  }
  if (!timeseriesCoords.value) return

  // Default to the nearest radar covering the point, but only when the user
  // has not picked a station. A manual choice is kept even if the point is
  // outside that station's coverage ring — BMKG still returns data for it.
  if (!timeseriesStationId.value) {
    const inter = intersectingStations.value
    if (inter.length > 0) {
      timeseriesStationId.value = inter[0]?.id ?? null
    } else {
      const nearest = vcutStationFor(
        [timeseriesCoords.value.lon, timeseriesCoords.value.lat],
        [timeseriesCoords.value.lon, timeseriesCoords.value.lat],
      )
      timeseriesStationId.value = nearest?.id ?? stations.value[0]?.id ?? null
    }
  }

  if (!timeseriesStationId.value) {
    timeseriesError.value = 'Radar station list is still loading.'
    timeseriesErrorDetail.value = ''
    timeseriesOpen.value = true
    return
  }

  timeseriesOpen.value = true
  timeseriesLoading.value = true
  timeseriesError.value = ''
  timeseriesErrorDetail.value = ''
  timeseriesResult.value = null

  const date = getUtcDateCompact(timeseriesDateOption.value === 'yesterday' ? 1 : 0)
  const params = new URLSearchParams({
    lat: timeseriesCoords.value.lat.toFixed(4),
    lon: timeseriesCoords.value.lon.toFixed(4),
    date,
  })

  try {
    const res = await $fetch<RadarEnvelope<RadarTimeseries>>(
      `${base}/api/timeseries/${timeseriesStationId.value}?${params}`,
      { retry: false },
    )
    if (!res.ok) throw envelopeError(res, 'Could not load point timeseries.')
    timeseriesResult.value = res.data
  } catch (e) {
    console.warn('[radar] timeseries failed', e)
    timeseriesError.value = friendlyTimeseriesError(e)
    timeseriesErrorDetail.value = formatUpstreamDetail(e)
  } finally {
    timeseriesLoading.value = false
  }
}

function setTimeseriesDate(option: 'today' | 'yesterday') {
  if (timeseriesDateOption.value === option) return
  timeseriesDateOption.value = option
  void requestTimeseries()
}

function setTimeseriesStation(id: string) {
  if (timeseriesStationId.value === id) return
  timeseriesStationId.value = id
  void requestTimeseries()
}

function setVcutStation(id: string) {
  if (vcutStationId.value === id) return
  vcutStationId.value = id
  // If we have a line already drawn, re-request with the new anchor.
  if (vcutStart.value && vcutEnd.value && !vcutMode.value) {
    void requestVcut(vcutStart.value, vcutEnd.value)
  }
}

function handleMapClick(e: maplibregl.MapMouseEvent) {
  if (vcutMode.value) {
    const point: [number, number] = [e.lngLat.lng, e.lngLat.lat]
    if (!vcutStart.value) {
      vcutStart.value = point
      map?.getCanvas().style.setProperty('cursor', 'crosshair')
    } else {
      vcutEnd.value = point
      map?.getCanvas().style.setProperty('cursor', '')
      void requestVcut(vcutStart.value, point)
    }
    return
  }
  if (pointMode.value) {
    cancelPointMode()
    void requestTimeseries(e.lngLat)
    return
  }
  if (e.originalEvent.altKey) void requestTimeseries(e.lngLat)
}

function handleMapMove(e: maplibregl.MapMouseEvent) {
  const pickingTool = vcutMode.value || pointMode.value
  // ONE strike hit test per pointer move. The cursor and the hover card both use
  // this result, so the strikes are not projected twice.
  const hit = pickingTool ? null : nearestLightningStrike(e.point)
  if (map) {
    const onStrike = !!hit
    // A sensor ring is hoverable too, so the pointer cursor covers both (the
    // strike keeps priority when both are under the pointer).
    const onSensor = !onStrike && !pickingTool && !!nearestSensorAt(e.point)
    map.getCanvas().style.cursor = pickingTool ? 'crosshair' : (onStrike || onSensor) ? 'pointer' : ''
  }
  updateLightningHover(e.point, hit)
}

// Client-side image cache with request de-duplication.
//
// Why this exists: without it the timeline advancing and Vue's re-render
// would each fire a fresh network request for the SAME frame URL, which
// hammered the bucket with duplicate requests and broke it.
//
// Guarantees:
//  - A URL is fetched at most once. Re-requesting an in-flight URL returns
//    the same <img> element and never re-issues the network request.
//  - A URL that already failed is not retried (backed off into a small map).
//  - LRU eviction keeps decoded bitmaps bounded.

interface CacheEntry {
  img: HTMLImageElement
  // Downscaled canvas holding the same pixels. This is what gets drawn; the
  // 64 MB source decode is released as soon as it exists.
  bitmap: CanvasImageSource | null
  done: boolean
  failed: boolean
  lastUsed: number
}

// Draws each frame once into a ~1024px canvas and drops the full-size
// decode. See useRadarCanvasOverlay.ts for the measurements behind this.
const bitmapScaler = createBitmapScaler()

const imageCache = new Map<string, CacheEntry>()
// Bumped whenever an image finishes loading (or fails) so Vue re-renders the
// overlays with the now-cached <img>. Without this the template would keep
// seeing `undefined` and never show the radar.
const imageEpoch = ref(0)
function bumpEpoch() {
  imageEpoch.value++
}
// Number of image requests in flight (raw network, not the in-memory cache).
// The chip in the legend reads this together with `productsLoading` from the
// API composable so the user always sees a real loading state.
const imagesInFlight = ref(0)
function incInflight() { imagesInFlight.value++ }
function decInflight() { imagesInFlight.value = Math.max(0, imagesInFlight.value - 1) }
// Entries kept after use. One product is at most ~50 stations x 11 frames
// = 550 URLs, so 600 means each frame is requested once per session.
const MAX_CACHED = 600
// Frames pre-loaded ahead of the playhead (also protected from eviction).
const WARM_AHEAD = 2
// Cache of URLs that failed, so we don't retry a broken frame every tick.
const FAILED_URLS = new Map<string, number>()
const proxyFallbacks = new Map<string, string>()
const failedImageStations = ref<Record<string, true>>({})
// A failed frame is retried only after this long (frames can appear later).
const FAIL_RETRY_MS = 5 * 60 * 1000

function noteImageFailure(url: string) {
  FAILED_URLS.set(url, Date.now())
  // Frame URLs include the station code in the filename (e.g. SBY-...).
  const filename = url.split('/').pop()?.split('-')[0]
  const stationId = filename?.match(/^[A-Z0-9]{2,5}$/)?.[0]
  if (stationId) failedImageStations.value = { ...failedImageStations.value, [stationId]: true }
}

function clearImageFailure(url: string) {
  FAILED_URLS.delete(url)
  const filename = url.split('/').pop()?.split('-')[0]
  const stationId = filename?.match(/^[A-Z0-9]{2,5}$/)?.[0]
  if (stationId && failedImageStations.value[stationId]) {
    failedImageStations.value = { ...failedImageStations.value }
    delete failedImageStations.value[stationId]
  }
}

function touch(url: string) {
  const e = imageCache.get(url)
  if (e) e.lastUsed = Date.now()
}

// Bounded-concurrency loader. Creating ~150 Image objects at once (50
// stations x 3 warm frames) slammed the bucket with parallel requests and
// tripped its limits. We cap how many can be in flight at once; the rest
// queue and start as earlier ones settle.
//
// One entry per URL, created on first request and mutated in place. A
// repeat request for a URL that is queued or in flight returns that same
// entry, so the network sees exactly one request per URL.
const MAX_INFLIGHT = 6
const queue = createImageQueue()
// Archive frame urls: the only queued loads that may be given up.
const archiveUrls = new Set<string>()
let inFlight = 0

// Radar frames come from darma-bucket-proxy.lleans.dev, where Cloudflare
// Hotlink Protection answers 403 (error 1011) to any request carrying a
// Referer outside *.lleans.dev. Browsers send one by default (localhost in
// dev), so every radar image request must go out with `no-referrer`.
// This is deliberately per-request, not a page-wide <meta name="referrer">,
// because the OSM tile servers expect a Referer.
//
// Proxied frames (wsrv.nl) are requested in CORS mode: the WebGL mosaic reads
// their pixels back, and wsrv answers with access-control-allow-origin: *.
// Upstream frames (url_original, and full-resolution `url`, which is the
// bucket itself) are requested without CORS, because the bucket allows only
// localhost:3000 and a CORS request would fail in production. Each URL keeps
// one mode for its whole life, so a cached response is never reused across
// modes.
function isCorsProxiedFrame(url: string): boolean {
  try {
    return new URL(url).hostname === 'wsrv.nl'
  } catch {
    return false
  }
}

function startLoad(url: string, entry: CacheEntry) {
  const img = new Image()
  img.decoding = 'async'
  img.referrerPolicy = 'no-referrer'
  if (isCorsProxiedFrame(url)) img.crossOrigin = 'anonymous'
  entry.img = img
  inFlight++
  // Only a URL that actually starts going over the wire is counted, and its
  // matching decrement lives in the same settled done() below.
  incInflight()

  // `done()` must run exactly once per load. Clearing `img.src` below to
  // release the decoded bitmap fires `onerror` again, so a settled guard is
  // required here — without it the queue counters drift and `pumpQueue`
  // spins, which showed up as periodic CPU spikes.
  let settled = false
  let attempt = 1
  const MAX_IMAGE_ATTEMPTS = 3
  const done = () => {
    if (settled) return
    settled = true
    inFlight--
    decInflight()
    evictIfNeeded()
    bumpEpoch()
    pumpQueue()
  }
  const attachHandlers = () => {
    img.onload = () => {
    // Draw down to ~1024px immediately, then release the 4084x4084 decode
    // (64 MB) so it is not held for the life of the tab. Frames whose
    // bitmap already exists (cached) skip this entirely.
    entry.bitmap = bitmapScaler.scale(url, img)
    entry.done = true
    if (entry.bitmap) clearImageFailure(url)
    // Detach the <img> so the browser can reclaim the full-size decode.
    // Using removeAttribute (rather than `src = ''`) avoids kicking off a
    // spurious request against the page URL.
    img.removeAttribute('src')
    img.onload = null
    img.onerror = null
    done()
  }
    img.onerror = () => {
      if (attempt < MAX_IMAGE_ATTEMPTS && imageCache.get(url) === entry) {
        // Retry after a short backoff. CORS/proxy deploy blips can cause
        // transient image errors; do not mark the station failed until all
        // three attempts actually fail.
        const delay = 350 * 2 ** (attempt - 1)
        attempt++
        setTimeout(() => {
          if (settled || imageCache.get(url) !== entry) return
          img.src = url
        }, delay)
        return
      }
      const fallback = proxyFallbacks.get(url)
      if (fallback) {
        proxyFallbacks.delete(url)
        imageCache.delete(url)
        done()
        loadImage(fallback)
        return
      }
      entry.failed = true
      entry.done = true
      noteImageFailure(url)
      bitmapScaler.dispose(url)
      done()
    }
  }
  attachHandlers()
  img.src = url
}

// Kick the queue: start any queued URL whose entry still exists.
function pumpQueue() {
  while (inFlight < MAX_INFLIGHT) {
    const url = queue.shift()
    if (!url) break
    const entry = imageCache.get(url)
    if (!entry || entry.done || entry.failed) continue
    startLoad(url, entry)
  }
}

/**
 * Returns the cached entry for `url`, creating and queueing it on first
 * request. Never issues a duplicate network request for the same URL.
 */
function loadImage(url: string): CacheEntry | null {
  // Don't retry known-bad URLs until the retry window elapses.
  const failAt = FAILED_URLS.get(url)
  if (failAt !== undefined) {
    if (Date.now() - failAt < FAIL_RETRY_MS) return null
    FAILED_URLS.delete(url)
  }

  const existing = imageCache.get(url)
  if (existing) {
    existing.lastUsed = Date.now()
    return existing
  }
  // Queued, not yet requested. The in-flight counter is incremented in
  // startLoad(), next to its matching decrement, so the two can never drift
  // when an entry is evicted or dropped while still queued.
  const entry: CacheEntry = {
    img: new Image(),
    bitmap: null,
    done: false,
    failed: false,
    lastUsed: Date.now(),
  }
  imageCache.set(url, entry)
  queue.push(url)
  pumpQueue()
  return entry
}

// URLs on screen or about to be: the playhead frame plus WARM_AHEAD, for every
// station in view. These are never evicted. The old LRU only counted loadImage()
// calls, so the frame being displayed looked "old", got evicted, its <img>
// vanished from the map and the frame was requested again.
function protectedUrls(): Set<string> {
  const keep = new Set<string>()
  for (const id of visibleIds.value) {
    if (mode.value === 'archive') {
      for (let off = 0; off <= WARM_AHEAD; off++) {
        const url = targetFrameFor(id, frameIdx.value + off)?.url
        if (url) keep.add(url)
      }
      continue
    }
    const p = productsByStation.value[id]
    const n = p?.last_hour.length ?? 0
    for (let off = 0; n > 0 && off <= WARM_AHEAD; off++) {
      const url = p!.last_hour[(frameIdx.value + off) % n]?.url
      if (url) keep.add(url)
    }
  }
  return keep
}

function evictIfNeeded() {
  if (imageCache.size <= MAX_CACHED) return
  const keep = protectedUrls()
  const victims = [...imageCache.entries()]
    .filter(([url, e]) => e.done && !keep.has(url))
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  const excess = imageCache.size - MAX_CACHED
  for (let i = 0; i < excess && i < victims.length; i++) {
    const victim = victims[i]
    if (victim) {
      imageCache.delete(victim[0])
      bitmapScaler.dispose(victim[0])
    }
  }
}

// Drop any cached element for a URL so a fresh fetch happens next time
// (used after the 5-minute refresh so new frames replace old ones).
function invalidateUrl(url: string) {
  imageCache.delete(url)
}

function cacheStats() {
  let inFlight = 0
  let done = 0
  for (const e of imageCache.values()) {
    if (!e.done) inFlight++
    else done++
  }
  return { total: imageCache.size, inFlight, done, failed: FAILED_URLS.size }
}

// STATION_RADIUS_KM (imported from ~/lib/geo) is the real-world footprint of a
// station frame: a 4084 px square centred on the radar, edge to edge = 2 x this
// radius. The handoff doc says "~240 km", but BMKG's own app puts the tips of
// the long rays in SBY's 03:18Z frame (1,967 px from the image centre) 241-243
// km from the radar, which gives 0.123 km/px, i.e. ~250 km to the image edge.
// Keep tiny circles visible when zoomed far out.
const MIN_FRAME_PX = 44
// Kilometres per degree of longitude at the equator (WGS84 / EPSG:3857 sphere).
const KM_PER_DEG_LON_EQUATOR = 111.32

// Diameter of the radar footprint in screen px, measured with MapLibre's own
// projection (so it follows whatever zoom / tile size / projection the map
// uses) between the points one radius west and east of the station.
function frameSizePx(mapRef: MaplibreMap, lon: number, lat: number): number {
  const dLon = STATION_RADIUS_KM / (KM_PER_DEG_LON_EQUATOR * Math.cos((lat * Math.PI) / 180))
  const west = mapRef.project([lon - dLon, lat])
  const east = mapRef.project([lon + dLon, lat])
  return Math.max(MIN_FRAME_PX, Math.abs(east.x - west.x))
}

const overlayPos = ref<Record<string, { x: number; y: number; size: number }>>({})
const viewportSize = ref({ w: 0, h: 0 })

// Station positions for the current camera, as plain data. They are written
// from MapLibre's 'render' event, which fires after the basemap is drawn in
// that frame, so the radar and the station badges move with the basemap in
// the same frame. Not reactive: a pan does not re-render any Vue component.
const framePos = new Map<string, { x: number; y: number; size: number }>()
let framePosCamera = ''
let framePosStations: unknown = null
// Last width/height written per badge, so a pan only writes transforms.
const badgeSize = new Map<string, number>()

function cameraKey(): string {
  if (!map) return ''
  const c = map.getCenter()
  const cv = map.getCanvas()
  return `${map.getZoom()},${c.lng},${c.lat},${map.getBearing()},${map.getPitch()},${cv.clientWidth}x${cv.clientHeight}`
}

// Project every station for the current camera. Returns false, doing no work,
// when neither the camera nor the station list changed since the last call.
function projectStations(): boolean {
  if (!map) return false
  const key = cameraKey()
  if (key === framePosCamera && stations.value === framePosStations) return false
  framePosCamera = key
  framePosStations = stations.value
  framePos.clear()
  for (const s of stations.value) {
    // MapLibre's own projection: exactly where the basemap draws this coordinate.
    const p = map.project([s.lon, s.lat])
    framePos.set(s.id, { x: p.x, y: p.y, size: frameSizePx(map, s.lon, s.lat) })
  }
  return true
}

// Move the station badges by writing their styles directly, not through Vue.
const badgeLayer = ref<HTMLElement | null>(null)
function applyBadgePositions() {
  const root = badgeLayer.value
  if (!root) return
  for (const el of root.querySelectorAll<HTMLElement>('[data-station-badge]')) {
    const id = el.dataset.stationBadge
    const p = id ? framePos.get(id) : undefined
    if (!id || !p) continue
    const size = p.size || frameSize.value
    el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`
    if (badgeSize.get(id) !== size) {
      badgeSize.set(id, size)
      el.style.width = `${size}px`
      el.style.height = `${size}px`
    }
  }
}

// Vue-driven overlay markers (VCUT points, rain point, lightning card) read
// overlayPos. Only write it when one of them is on screen, or when the map
// has settled; a plain pan does not touch Vue.
function markersOnScreen(): boolean {
  return !!(vcutStart.value || vcutEnd.value || timeseriesCoords.value || hoveredStrike.value || hoveredSensor.value)
}

// settled = true on load, resize, and after a move ends: always writes Vue state.
function refreshProjections(settled = false): boolean {
  if (!map) return false
  const canvas = map.getCanvas()
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (w !== viewportSize.value.w || h !== viewportSize.value.h) viewportSize.value = { w, h }
  const moved = projectStations()
  if (!moved && !settled) return false
  if (settled || markersOnScreen()) overlayPos.value = Object.fromEntries(framePos)
  applyBadgePositions()
  return moved
}

// Runs after every rendered frame: when the camera moved, reposition the
// badges and repaint the radar in this same frame, then the lightning layer.
function onRender() {
  if (!map) return
  if (refreshProjections()) {
    overlay.paintNow()
    drawLightning()
    return
  }
  // A still camera can still need a repaint: the sound-travel rings and the
  // detector lines animate on their own (each asks for one more frame), and
  // this is the hook that draws them, so no separate timer is involved.
  if (soundRings.value.length > 0 || hoveredDetectors.value.length > 0) drawLightning()
}

// Only stations near the viewport are fetched, rendered and cached; the rest
// are never requested. Opening on the visitor's region therefore loads a
// handful of radars instead of all 50.
const VIEW_MARGIN_PX = 120 // pre-load a little past the edge so short pans feel instant
const visibleIds = shallowRef<Set<string>>(new Set())
// False until the start view is decided, so the default country view can't
// trigger a whole-country load before we know where the visitor is.
let viewReady = false

function sameSet(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false
  for (const x of a) if (!b.has(x)) return false
  return true
}

function updateVisible() {
  if (!viewReady) return
  const { w, h } = viewportSize.value
  if (!w || !h) return
  const next = new Set<string>()
  for (const s of stations.value) {
    const p = framePos.get(s.id)
    if (!p) continue
    // Check intersection of the station radar footprint (radius = size / 2)
    // with the active viewport (expanded by VIEW_MARGIN_PX).
    // This guarantees that when zoomed in on an area covered by the radar,
    // the radar imagery continues to load and render even if the center dot
    // is outside the visible screen.
    const radius = p.size / 2
    if (p.x + radius < -VIEW_MARGIN_PX || p.x - radius > w + VIEW_MARGIN_PX ||
        p.y + radius < -VIEW_MARGIN_PX || p.y - radius > h + VIEW_MARGIN_PX) {
      continue
    }
    next.add(s.id)
  }
  if (!sameSet(visibleIds.value, next)) visibleIds.value = next
}

const visibleStations = computed(() => stations.value.filter(s => visibleIds.value.has(s.id)))
// New badges appear when the visible set changes: place them right away.
watch(visibleStations, () => nextTick(applyBadgePositions))

// Recompute which stations are in view. This also decides what gets fetched,
// so it is debounced: a pan fires `move` continuously and re-testing every
// frame would thrash the fetch queue.
let visibleTimer: ReturnType<typeof setTimeout> | null = null
function scheduleVisibleUpdate(delay = 100) {
  if (visibleTimer) clearTimeout(visibleTimer)
  visibleTimer = setTimeout(() => {
    visibleTimer = null
    refreshProjections(true)
    updateVisible()
  }, delay)
}

// Fetch the stations in view that don't have the current product yet, then
// force-refresh the ones whose data is older than STALE_ON_ENTER_MS (a station
// that scrolled away is no longer polled, so it may come back out of date).
async function loadVisible() {
  const ids = [...visibleIds.value]
  if (!ids.length) return
  await fetchProducts(ids, 6)
  const stale = staleIds(ids, fetchedAtByStation.value, Date.now())
  if (stale.length) await fetchProducts(stale, 6, true)
}
watch(visibleIds, loadVisible)
watch(product, loadVisible)

let resizeObserver: ResizeObserver | null = null
function setupResizeObserver() {
  if (typeof ResizeObserver === 'undefined' || !mapContainer.value) return
  resizeObserver = new ResizeObserver((entries) => {
    // Fire a map resize + projection refresh on any layout change
    map?.resize()
    refreshProjections(true)
    scheduleVisibleUpdate()
  })
  resizeObserver.observe(mapContainer.value)
}

const LIVE_WINDOW_MS = 60 * 60 * 1000
const LIVE_STEP_MS = 5 * 60 * 1000

function frameTime(frame: RadarFrame): number | null {
  const t = Date.parse(frame.time_utc)
  return Number.isFinite(t) ? t : null
}

// Live feeds do NOT share frame cadence: SMG can report every 10 min, JAK
// every 8 min, and SBY can vary 5–7 min. Build one common one-hour, 5-min
// playback clock; each station selects its newest actual frame at or before
// each clock tick. This merges the uneven upstream scans instead of using the
// same array index across stations (the source of mismatched/blank moments).
const liveWindowEnd = ref(0)
const liveWindowCaptured = ref(false)
// STEPS is a forecast: its frames are meant to be dated in the future.
const isForecastProduct = () => product.value === 'STEPS'
// The scan times of every cached station product.
function productScanTimes(): number[] {
  const times: number[] = []
  for (const p of Object.values(productsByStation.value)) {
    for (const f of p?.last_hour ?? []) {
      const t = frameTime(f)
      if (t) times.push(t)
    }
  }
  return times
}
watch(productsByStation, () => {
  // Capture the live window once, when the first viewport feed arrives. Do not
  // move the timeline as the user pans into a station with a slightly newer
  // scan; stations align to this one-hour clock and hold their last available
  // frame between their own scans. The window ends at the newest scan, which
  // moves forward only, unless it ended up in the future (see nextLiveWindowEnd).
  const ahead = !isForecastProduct() && isScanAhead(liveWindowEnd.value, Date.now())
  if (liveWindowCaptured.value && !ahead) return
  const end = nextLiveWindowEnd(0, productScanTimes(), Date.now(), isForecastProduct())
  if (end) {
    liveWindowEnd.value = end
    liveWindowCaptured.value = true
  }
}, { immediate: true })
watch(mode, (next) => {
  if (next === 'live') liveWindowCaptured.value = false
})

const liveFramesRef = computed<RadarFrame[]>(() => {
  if (!liveWindowEnd.value) return []
  const frames: RadarFrame[] = []
  for (let t = liveWindowEnd.value - LIVE_WINDOW_MS; t <= liveWindowEnd.value; t += LIVE_STEP_MS) {
    frames.push({ url: '', time_utc: new Date(t).toISOString(), forecast_offset_minutes: null })
  }
  return frames
})

// In archive mode the clock is the same kind of 5-minute grid, over the window
// picked via RadarTimeRangeBar. It does not depend on which stations are loaded,
// so panning keeps the seek bar on the same moment.
const archiveTickFrames = computed<RadarFrame[]>(() => {
  const w = archive.window.value
  if (!w) return []
  return archiveTicks(w.startMs, w.endMs).map(t => ({ url: '', time_utc: new Date(t).toISOString(), forecast_offset_minutes: null }))
})
const framesRef = computed<RadarFrame[]>(() =>
  mode.value === 'archive' ? archiveTickFrames.value : liveFramesRef.value,
)

const { idx: frameIdx, playing, currentFrame, play, pause, seek, speed, setSpeed, hold } =
  useRadarTimeline(framesRef)

// --- Refresh on tab return and the periodic poll ---------------------------
// Both paths re-read the visible stations' products from the server (bypassing
// the product cache) and move the live one-hour window forward to the newest
// scan. A newer scan found by either one moves the timeline, and that starts the
// replay (shouldReplay in lib/radarTimeline.ts). Without the poll, an idle page
// never saw a newer frame.
//
// - Tab return: at most once a minute (shouldRefetchOnReturn). The lightning
//   REST list is refetched on return too when it is more than 5 minutes old.
// - Poll: every RADAR_POLL_MS while the page is visible and the map exists
//   (shouldPollRadar). A tick is skipped while the previous refresh is still in
//   flight, so ticks never stack.
const RADAR_POLL_MS = 60_000

// Live mode only: the window follows the newest scan. Other modes keep their window.
function advanceLiveWindowToNewest() {
  if (mode.value !== 'live') return
  liveWindowEnd.value = nextLiveWindowEnd(liveWindowEnd.value, productScanTimes(), Date.now(), isForecastProduct())
}

// Only the stations in view, and at most POLL_BATCH_MAX of them per refresh,
// oldest data first (the selected station always comes along). Zoomed out about
// 45 stations are on screen: refreshing all of them every minute would cost
// about 65,000 Worker requests a day per open tab, so they take turns and each
// one is refreshed at least every 5 minutes. Zoomed in, there are usually no more
// than POLL_BATCH_MAX stations in view, so every one is refreshed each minute.
// A station that scrolled away is refreshed when it comes back into view if its
// data is old (loadVisible). Six at a time, so the proxy sees a steady trickle.
async function refreshVisibleProducts() {
  const ids = pollBatch(visibleIds.value, fetchedAtByStation.value, POLL_BATCH_MAX, selectedStationId.value)
  if (ids.length) await fetchProducts(ids, 6, true)
  advanceLiveWindowToNewest()
}

/** True while the API's 429 back-off is running: no radar requests go out. */
function radarPaused(): boolean {
  return Date.now() < backoffUntilMs.value
}

// Seconds left in the 429 pause, for the status indicator. Ticks once a second
// only while paused; 0 otherwise.
const pausedSeconds = ref(0)
let pausedTimer: ReturnType<typeof setInterval> | null = null
function updatePausedSeconds() {
  const left = Math.ceil((backoffUntilMs.value - Date.now()) / 1000)
  pausedSeconds.value = left > 0 ? left : 0
  if (pausedSeconds.value === 0 && pausedTimer) {
    clearInterval(pausedTimer)
    pausedTimer = null
  }
}
watch(backoffUntilMs, () => {
  updatePausedSeconds()
  if (pausedSeconds.value > 0 && !pausedTimer) pausedTimer = setInterval(updatePausedSeconds, 1000)
})
onUnmounted(() => {
  if (pausedTimer) clearInterval(pausedTimer)
})

let lastReturnRefetchMs: number | null = null
async function refreshOnReturn() {
  const now = Date.now()
  if (!radarPaused() && shouldRefetchOnReturn(lastReturnRefetchMs, now)) {
    lastReturnRefetchMs = now
    await refreshVisibleProducts()
  }
  if (lightningEnabled.value && shouldRefreshLightningOnReturn(lightningLastRestAt.value, now)) {
    void fetchLightning()
  }
}

let radarPollTimer: ReturnType<typeof setInterval> | null = null
let radarPollInFlight = false
async function pollRadar() {
  if (!map || !shouldPollRadar(document.hidden, radarPollInFlight, radarPaused())) return
  radarPollInFlight = true
  try {
    await refreshVisibleProducts()
  } finally {
    radarPollInFlight = false
  }
}

// The VCUT follows the seekbar: when the playhead moves and a cut is already
// drawn, the cut is re-requested for the new frame after it settles (see
// vcutRerun, debounced by VCUT_DEBOUNCE_MS). No line drawn, no re-run.
watch(frameIdx, () => {
  if (!vcutStart.value || !vcutEnd.value) return
  vcutRerun.schedule()
})

// A line drawn in one mode/archive window does not belong to the next one, so
// a pending re-run is dropped rather than fired against the new frame list.
watch([mode, () => archive.window.value], () => {
  vcutRerun.cancel()
})

// Zoomed out the archive stops following the view, so say why. Closing the note
// lasts until the next time the map is zoomed out.
const mapZoom = ref(DEFAULT_VIEW.zoom)
const zoomNotice = computed(() => mode.value !== 'archive'
  ? null
  : archiveZoomNotice({
      zoom: mapZoom.value,
      minZoom: LOCAL_ZOOM,
      selected: selectedStationId.value,
      shown: archive.stationIds.value.length,
    }))
const zoomNoticeClosed = ref(false)
watch(() => zoomNotice.value === null, (gone) => {
  if (gone) zoomNoticeClosed.value = false
})

// The archive follows the view: zoomed in it shows the stations nearest the
// middle of the map, zoomed out it keeps the ones it has (lib/archiveStations).
function showArchive() {
  if (mode.value !== 'archive' || !map) return
  const zoom = map.getZoom()
  mapZoom.value = zoom
  const centre = map.getCenter()
  const ids = archiveStationIds({
    stations: stations.value,
    visibleIds: visibleIds.value,
    center: { lat: centre.lat, lon: centre.lng },
    zoom,
    minZoom: LOCAL_ZOOM,
    selected: selectedStationId.value,
    previous: archive.stationIds.value,
  })
  // Zoomed out, the image size stays: a new one would fetch everything again.
  const size = zoom >= LOCAL_ZOOM ? resolution.value : archive.size.value ?? resolution.value
  void archive.setStations(ids, size)
}
// Waits for the map to settle: every new station costs a request.
const ARCHIVE_SETTLE_MS = 600
const archiveSettle = createDebouncer(showArchive, ARCHIVE_SETTLE_MS)

// Mode change re-keys the timeline so the playhead jumps to the first
// frame of the new source.
watch(mode, (next) => {
  if (next === 'archive') {
    showArchive()
  } else {
    archiveSettle.cancel()
    archive.clear()
  }
  seek(0)
})
watch([product, selectedStationId], showArchive)
watch([visibleIds, () => archiveResolution(resolution.value)], () => {
  if (mode.value === 'archive') archiveSettle.schedule()
})

// Any interaction with the map (drag, zoom, wheel, touch, keys) freezes the
// animation on its current frame until the user stops.
let userMoved = false
function onMapInteract() {
  userMoved = true
  hold()
}

// The wheel should scroll the page while the pointer sits on a station dot,
// but zoom the map everywhere else. MapLibre only lets us toggle the whole
// handler, so we flip it on enter/leave of a dot.
// `hoverTick` is a no-op dependency used to trigger an overlay repaint when
// only the hover state changes (the dimmed frame of the hovered station).
const hoverTick = ref(0)
function setDotHover(id: string | null) {
  hoveredId.value = id
  hoverTick.value++
  // The wheel must zoom the MAP everywhere, including over a station dot or
  // its label. MapLibre binds its wheel handler to the canvas container,
  // which the overlays sit above, so a wheel there never reaches it.
  // onOverlayWheel forwards the event to that container; toggling
  // scroll-zoom off instead made the whole page scroll.
  map?.scrollZoom.enable()
}

// The station dot and its hover label are rendered ABOVE the MapLibre
// container (they are siblings of it, not children), so a wheel over them
// never reaches MapLibre's scroll-zoom handler. The event bubbles to the
// page instead and scrolls the whole viewport.
//
// Forward the wheel to the map canvas so the map zooms, and stop the page
// from scrolling.
function onOverlayWheel(e: WheelEvent) {
  e.preventDefault()
  e.stopPropagation()
  // MapLibre binds its wheel handler to the canvas CONTAINER (not the canvas
  // element), so the event has to be dispatched there. Dispatching on the
  // canvas would not reach it, because events do not propagate downward.
  const target = map?.getCanvasContainer() ?? map?.getCanvas()
  if (!target) return
  target.dispatchEvent(new WheelEvent('wheel', {
    deltaY: e.deltaY,
    deltaX: e.deltaX,
    clientX: e.clientX,
    clientY: e.clientY,
    bubbles: true,
    cancelable: true,
  }))
}

// Speed cycle: 0.5x -> 1x -> 2x -> 0.5x ...
const SPEEDS = [0.5, 1, 2]
function cycleSpeed() {
  const i = SPEEDS.indexOf(speed.value)
  setSpeed(SPEEDS[(i + 1) % SPEEDS.length] ?? 1)
}
const speedLabel = computed(() => `${speed.value}x`)

// Pre-load the playhead frame and the next WARM_AHEAD for the animated
// stations in view. Re-run only when the visible set or the per-station
// product data changes; the playhead itself moves through frames that are
// already rendered, so no re-warming is needed on every frame change.
const stationFrameCache = computed(() => {
  const result = new Map<string, RadarFrame[]>()
  for (const [id, productData] of Object.entries(productsByStation.value)) {
    if (!productData?.last_hour.length) continue
    // De-dupe/sort once when API data changes, not on every playback tick.
    const unique = new Map<number, RadarFrame>()
    for (const f of productData.last_hour) {
      const t = frameTime(f)
      if (f.url && t !== null) unique.set(t, f)
    }
    result.set(id, [...unique.values()].sort((a, b) => frameTime(a)! - frameTime(b)!))
  }
  return result
})

function stationFrames(stationId: string): RadarFrame[] {
  if (mode.value === 'archive') return archive.framesByStation.value[stationId] ?? []
  return stationFrameCache.value.get(stationId) ?? []
}

function stationFrameAt(stationId: string, targetTime: number): RadarFrame | null {
  const frames = stationFrames(stationId)
  if (!frames.length) return null
  // Newest observation at or before this shared tick.
  let chosen: RadarFrame | null = null
  for (const f of frames) {
    if (frameTime(f)! <= targetTime) chosen = f
    else break
  }
  // Before the station's earliest scan there is nothing to show yet, so hold
  // its earliest frame rather than an empty circle.
  //
  // Deliberately NO staleness cutoff: measured feeds scan every ~10 min, so a
  // station 16-19 min behind the freshest scan is simply the slowest scanner
  // on screen, not missing data. Rejecting those produced blank outlines on
  // perfectly healthy stations.
  return chosen ?? frames[0] ?? null
}

function liveTickTime(index: number): number {
  return liveWindowEnd.value - LIVE_WINDOW_MS + index * LIVE_STEP_MS
}

// The clock time of a seek bar step.
function tickTime(index: number): number {
  return mode.value === 'archive' ? Date.parse(framesRef.value[index]?.time_utc ?? '') : liveTickTime(index)
}

function targetFrameFor(stationId: string, index: number): RadarFrame | null {
  if (mode.value !== 'archive') return stationFrameAt(stationId, liveTickTime(index))
  if (!framesRef.value[index]) return null
  return archiveFrameAt(stationFrames(stationId), tickTime(index))
}

function warmVisible() {
  // Playhead frames of every station first, then the ones after them.
  const wanted: string[] = []
  for (let off = 0; off <= WARM_AHEAD; off++) {
    for (const id of visibleIds.value) {
      if (isStaleLive(id)) continue
      const f = targetFrameFor(id, frameIdx.value + off)
      if (!f?.url) continue
      if (f.url_original) proxyFallbacks.set(f.url, f.url_original)
      if (mode.value === 'archive') archiveUrls.add(f.url)
      wanted.push(f.url)
      loadImage(f.url)
    }
  }
  // A queued entry that is dropped has to leave the cache too, or loadImage()
  // would treat it as on its way and never request it again.
  for (const url of queue.prioritize(wanted, u => !archiveUrls.has(u))) imageCache.delete(url)
}
watch([visibleIds, productsByStation, frameIdx, mode, () => archive.framesByStation.value], warmVisible)

// Every visible station participates in the shared playback clock. Each one
// holds its latest upstream observation at-or-before that 5-minute tick; feeds
// with 5/8/10-minute or irregular cadence therefore stay in sync without
// dropping stations or blanking between scans.
function frameFor(stationId: string): string | null {
  const target = targetFrameFor(stationId, frameIdx.value)
  if (!target?.url) return null
  if (isStaleLive(stationId)) return null
  const ready = (url: string) => {
    const entry = imageCache.get(url)
    return !!entry && entry.done && !entry.failed && !!entry.bitmap
  }
  if (ready(target.url)) return target.url

  // Never blank the radar while its next frame is downloading (or after an
  // individual frame 404s). Hold the most recent decoded image at/before the
  // target timestamp; station feeds have uneven 5/8/10-minute scan cadences.
  const targetTime = tickTime(frameIdx.value)
  const frames = stationFrames(stationId)
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i]!
    const t = frameTime(f)
    if (t !== null && t <= targetTime && ready(f.url)) return f.url
  }
  // First load: return the target so the request can start; the station gets
  // its dashed outline until a drawable bitmap is ready.
  return target.url
}

// The template renders straight from the deduped cache rather than binding
// :src directly, so a re-render for the same frame never issues a request.
// With the canvas overlay this now only decides whether a station has a
// drawable frame at all (the pixels are drawn by the overlay layer).
const imgSrc = (stationId: string): string | undefined => {
  // Track cache completion so this recomputes when an image lands.
  void imageEpoch.value
  const url = frameFor(stationId)
  if (!url) return undefined
  const entry = imageCache.get(url)
  // Only render once the bytes are in hand, so we never emit a <img>
  // that would fire its own network request.
  if (!entry || entry.failed || !entry.done || !entry.bitmap) return undefined
  return url
}

function stationFrameReady(stationId: string): boolean {
  void imageEpoch.value
  const url = frameFor(stationId)
  if (!url) return false
  const entry = imageCache.get(url)
  return !!entry && entry.done && !entry.failed && !!entry.bitmap
}

// Per-station render flags, computed once per tick instead of re-running the
// frame lookup for every station in the template on each render.
const stationStatus = computed(() => {
  // `idle`: a station the archive did not load, which is neither.
  const out: Record<string, { ready: boolean, noData: boolean, idle: boolean }> = {}
  for (const s of visibleStations.value) {
    const idle = mode.value === 'archive' && !archive.stationIds.value.includes(s.id)
    out[s.id] = { ready: stationFrameReady(s.id), noData: !idle && stationHasNoData(s.id), idle }
  }
  return out
})

// A station has NO DATA when its feed offers no real observation for the
// current tick — the upstream returns a 1x1 "nodata" placeholder, or the
// feed is stale (hours/days old). This is different from "still loading":
// a station whose image is on its way is LOADING, not empty.
// The feed's newest observation is more than the playback window behind the
// current live tick. Such frames are not drawn: showing them next to a "No data"
// label would contradict it.
function isStaleLive(stationId: string): boolean {
  if (mode.value !== 'live') return false
  const frames = stationFrames(stationId)
  if (!frames.length) return true
  const newest = frameTime(frames[frames.length - 1]!)
  if (!newest) return true
  return liveTickTime(frameIdx.value) - newest > LIVE_WINDOW_MS
}

function stationHasNoData(stationId: string): boolean {
  // An archive list still on its way (or failed) says nothing yet.
  if (mode.value === 'archive' && !archive.framesByStation.value[stationId]) return false
  const target = targetFrameFor(stationId, frameIdx.value)
  if (!target?.url) return true
  if (/\/nodata\.png(?:$|\?)/i.test(target.url_original ?? target.url)) return true
  // An archive frame stands on its own: a live feed that failed to load says
  // nothing about it.
  if (mode.value !== 'live') return false
  return isStaleLive(stationId)
}

// Canvas overlay: one <canvas> for all station frames, instead of one
// <img> per station. This is what keeps the decoded-bitmap memory bounded.
const overlayCanvas = ref<HTMLCanvasElement | null>(null)

// Which stations are drawn, and how. Their screen positions are read from
// framePos when the overlay paints, so a pan never re-runs this computed.
const overlayBase = computed(() =>
  visibleStations.value.map(s => ({
    id: s.id,
    dimmed: viewMode.value === 'selected' && s.id !== selectedStationId.value,
  })),
)
const overlayStationsNow = (): RadarOverlayStation[] =>
  overlayBase.value.map(({ id, dimmed }) => {
    const p = framePos.get(id) ?? { x: -9999, y: -9999, size: 0 }
    const size = (dimmed ? p.size * 0.55 : p.size) || frameSize.value
    return { id, x: p.x, y: p.y, size, opacity: dimmed ? 0.35 : 0.9, dimmed }
  })

const overlay = useRadarCanvasOverlay(
  overlayCanvas,
  () => overlayStationsNow(),
  id => imgSrc(id) ?? null,
  (url) => imageCache.get(url)?.bitmap ?? null,
  {
    // Palette of the product's colour ramp. All 14 products are drawn through
    // the mosaic; HWIND and SSA split non-echo annotations at frame upload.
    palette: () => {
      const info = radarProductInfo(product.value)
      return mosaicPaletteFor(RADAR_SCALES[info.scale].colors)
    },
    hasAnnotations: () => productHasAnnotations(radarProductInfo(product.value).code),
    edge: () => mosaicIndexEdge(bitmapScaler.edge()),
  },
)

// Let the projection refresh drive the repaint, so panning/zooming moves the
// radar with the basemap in the same frame. Desktop uses the unthrottled path
// so the radar does not trail a 60fps pan. Phones cannot keep up with that
// and were the worst place to see jank; the 30fps throttled path is cheap
// enough to run a full pan and the basemap and radar still move together.

// Resolution: the backing bitmap should match how large the frames are
// actually DRAWN, so key it to on-screen size — not to how many stations
// there are. A station-count rule inverts exactly when you zoom in: at close
// zoom there may be 6 stations but each frame is tens of thousands of pixels
// wide, and a 1024px bitmap would be upscaled ~50x and look like mush.
//
// budget() keeps total decoded pixels bounded: the largest frame gets what it
// needs, and the remainder share what is left.
function targetEdgeFor(stations: { size: number }[]): number {
  if (!stations.length) return BITMAP_DEFAULT_EDGE
  const dpr = Math.min(2, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)
  const biggest = stations.reduce((m, s) => Math.max(m, s.size * dpr), 0)
  // Total backing pixels we are willing to hold across the visible frames.
  const budget = 6 * 1024 * 1024
  const share = budget / stations.length
  const cap = Math.sqrt(share)
  // Phones draw the frames much smaller than desktop and cannot absorb 4 MB
  // per station of texture upload; cap the floor lower there.
  const floor = (typeof window !== 'undefined' && window.innerWidth < 640)
    ? 640
    : BITMAP_DEFAULT_EDGE
  // Never upscale past the 4084px source, and never drop below the floor.
  return Math.min(biggest, 4084, Math.max(floor, cap))
}

watch([visibleIds, viewportSize], () => {
  const wanted = targetEdgeFor(overlayStationsNow())
  if (bitmapScaler.setTargetEdge(wanted)) {
    // Resolution changed: drop the cached frames so they are re-scaled at
    // the new size on the next load, then repaint.
    for (const url of [...imageCache.keys()]) {
      imageCache.delete(url)
      bitmapScaler.dispose(url)
    }
    FAILED_URLS.clear()
    warmVisible()
  }
}, { deep: false })

watch(resolution, () => {
  productsByStation.value = {}
  fetchedAtByStation.value = {}
  for (const url of [...imageCache.keys()]) {
    imageCache.delete(url)
    bitmapScaler.dispose(url)
  }
  FAILED_URLS.clear()
  proxyFallbacks.clear()
  if (visibleIds.value.size) fetchProducts([...visibleIds.value])
})

// Repaint when anything the overlay draws from changes.
watch([frameIdx, visibleIds, productsByStation, imageEpoch, viewMode, selectedStationId, hoverTick], () => {
  overlay.schedule()
})

const isMobile = ref(false)
function syncIsMobile() {
  if (typeof window === 'undefined') return
  isMobile.value = window.innerWidth < 640
}
const frameSize = computed(() => (isMobile.value ? 96 : 160))

// Basemap: OpenFreeMap — keyless vector tiles (OpenMapTiles schema derived
// from OpenStreetMap data). Vector rather than raster so the map can be
// RECOLOURED per theme: roads, land and water are separate features, so the
// dark style paints them dark instead of dimming a light raster.
//
// These are real style URLs with their own glyphs/sprite/attribution, so we
// fetch them wholesale rather than hand-rolling a style.
const BASEMAP_STYLES = {
  light: 'https://tiles.openfreemap.org/styles/positron',
  dark: 'https://tiles.openfreemap.org/styles/dark',
} as const

type BasemapThemeName = keyof typeof BASEMAP_STYLES

function basemapThemeName(): BasemapThemeName {
  const pref = colorMode.value
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  return typeof window !== 'undefined'
    && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

// Style URLs are versioned by path, so MapLibre would treat a theme swap as a
// new style and tear down the canvas. Cache each theme's parsed style once
// and swap via setStyle, which preserves the map instance and our overlay.
const styleCache = new Map<BasemapThemeName, Promise<StyleSpecification>>()

function loadStyle(name: BasemapThemeName) {
  let cached = styleCache.get(name)
  if (!cached) {
    cached = fetch(BASEMAP_STYLES[name]).then((r) => r.json())
    styleCache.set(name, cached)
  }
  return cached
}

let styleToken = 0

function applyBasemapTheme() {
  if (!map) return
  const token = ++styleToken
  void loadStyle(basemapThemeName()).then((spec) => {
    // A newer theme was applied while this style was in flight.
    if (!map || token !== styleToken) return
    // No `diff: true`: MapLibre's diff mode silently no-ops when it cannot
    // reconcile two styles (observed as the sprite disappearing and the map
    // staying on the previous theme). A full setStyle is correct and cheap
    // here - the map instance and our overlay canvas both survive it.
    map.setStyle(spec)
    map.setPitch(0)
    map.setBearing(0)
  })
}

// Re-apply when the preference changes.
watch(() => colorMode.value, () => applyBasemapTheme())

// 'system' resolves against the OS setting, which can change while the tab is
// open.
if (typeof window !== 'undefined') {
  const schemeMq = window.matchMedia('(prefers-color-scheme: dark)')
  const onSchemeChange = () => applyBasemapTheme()
  schemeMq.addEventListener('change', onSchemeChange)
  onUnmounted(() => schemeMq.removeEventListener('change', onSchemeChange))
}

// The vector tileset ends at zoom 14. MapLibre renders deeper zooms by
// stretching the deepest tile it has, which is what produced the blocky
// close-up. Cap the map at the real maxzoom instead of overzooming; when the
// style is swapped the map may already sit above this, so clamp it back.
const BASEMAP_MAX_ZOOM = 14

function initMap(center: [number, number], zoom: number) {
  if (!mapContainer.value || map) return
  // Point MapLibre at the worker Vite emitted, otherwise the basemap tiles
  // never load (the worker 404s and the map renders empty).
  maplibregl.setWorkerUrl(maplibreWorkerUrl)
  map = new maplibregl.Map({
    container: mapContainer.value,
    // Vector tiles (OpenFreeMap, keyless). The worker must not be
    // pre-bundled by Vite: MapLibre builds it with
    // `new URL('maplibre-gl-worker.mjs', import.meta.url)`, which does not
    // resolve from the pre-bundled deps cache — hence the optimizeDeps.exclude
    // in nuxt.config.ts.
    style: BASEMAP_STYLES[basemapThemeName()],
    center,
    zoom,
    minZoom: 0,
    maxZoom: BASEMAP_MAX_ZOOM,
    // Stay flat: a weather overlay has no business being tilted in 3D.
    pitch: 0,
    bearing: 0,
    maxPitch: 0,
    attributionControl: false,
  })
  // The style itself declares attribution (OpenStreetMap / OpenMapTiles /
  // OpenFreeMap), and MapLibre renders it automatically — so no manual
  // AttributionControl here, or the credit would appear twice.
  // Map zooms on the wheel as usual. It is switched off dynamically while the
  // pointer is over a station dot (see setDotHover) so the wheel scrolls the
  // page instead of zooming the map from that spot.
  map.scrollZoom.enable()
  resolution.value = zoomToResolution(zoom)

  // Lock to 2D. MapLibre maps right-drag to pitch/tilt, which makes the map
  // rotate into 3D; a weather overlay should stay flat. Also clear anything
  // already applied via setStyle/presets.
  map.touchPitch.disable()
  map.dragRotate.disable()
  map.touchZoomRotate.disableRotation()
  map.setPitch(0)
  map.setBearing(0)
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right')
  // No +/- buttons: the wheel zooms, pinch works, and the UI is cleaner.
  // Keep double-click zoom, which is the remaining pointer affordance.
  map.on('mouseout', () => {
    hoveredStrike.value = null
    hoveredSensor.value = null
    hoveredDetectors.value = []
  })
  map.on('load', () => {
    drawLightning()
    if (lightningEnabled.value) startLightningRefresh()
    mapReady.value = true
    applyBasemapTheme()
    // Force a resize in case the container was 0-height at construction
    // time (MapLibre sets h:0 initially, then resizes to its container).
    requestAnimationFrame(() => map?.resize())
    refreshProjections(true)
  })
  // Positions and the radar repaint follow every rendered frame, so they stay
  // in the same frame as the basemap (no rAF hop, no Vue update per frame).
  map.on('render', onRender)
  map.on('zoom', () => {
    mapZoom.value = map!.getZoom()
    resolution.value = zoomToResolution(mapZoom.value)
  })
  // Re-evaluate which stations are in view once a move settles.
  // Track the visible set *during* the pan as well as at the end. Without the
  // `move` case a station kept rendering after it scrolled off-screen and only
  // corrected itself on release, which read as the radar lagging behind.
  map.on('move', () => scheduleVisibleUpdate())
  map.on('moveend', () => {
    scheduleVisibleUpdate(0)
    // The nearest stations change with the centre even when the visible set does not.
    if (mode.value === 'archive') archiveSettle.schedule()
  })
  map.on('resize', () => { refreshProjections(true); scheduleVisibleUpdate(0); drawLightning() })
  // Animated moves (zoom buttons, flyTo) fire `move` continuously.
  map.on('move', () => hold())
  map.on('click', handleMapClick)
  map.on('mousemove', handleMapMove)
  const container = map.getContainer()
  for (const ev of ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const) {
    container.addEventListener(ev, onMapInteract, { passive: true, capture: true })
  }
}

onMounted(async () => {
  if (typeof navigator !== 'undefined') {
    isSafari.value = /^((?!chrome|android).)*safari/i.test(navigator.userAgent)
  }
  setupReducedMotion()
  syncTabHidden()
  document.addEventListener('visibilitychange', onTabVisibilityChange)
  radarPollTimer = setInterval(() => { void pollRadar() }, RADAR_POLL_MS)
  syncIsMobile()
  window.addEventListener('resize', syncIsMobile, { passive: true })
  setupResizeObserver()

  // Restore the saved lightning layer and sound choices. Client-only, after
  // mount, so SSR and the first client render agree (see the block above).
  // The layer restore goes through useState, so useLightning starts its REST
  // poll and socket the moment it is switched on, exactly like a toggle.
  const savedPrefs = readLightningPrefs(browserPrefsStorage())
  lightningEnabled.value = savedPrefs.enabled
  lightningSoundOn.value = savedPrefs.sound
  prefsReady.value = true

  // Stations and visitor IP location run in parallel.
  // Using visitor region directly avoids opening to the entire country,
  // which would trigger all 50 radar stations at once and suffocate the worker API.
  const cached = getCachedLocation()
  const locPromise = cached
    ? Promise.resolve(cached)
    : lookupUserLocation(2500)

  const [, located] = await Promise.all([
    fetchStations(),
    locPromise,
  ])

  const known = located && inCoverage(located) ? located : null
  initMap(
    known ? [known.lon, known.lat] : DEFAULT_VIEW.center,
    known ? LOCAL_ZOOM : DEFAULT_VIEW.zoom,
  )

  // Nothing was fetched before this point, so the first load is only what is in view.
  viewReady = true
  refreshProjections(true)
  updateVisible()
})

onUnmounted(() => {
  cancelAnimationFrame(raf)
  if (visibleTimer) clearTimeout(visibleTimer)
  if (reducedMotionMq) {
    reducedMotionMq.removeEventListener('change', onReducedMotionChange)
    reducedMotionMq = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  archiveSettle.cancel()
  vcutRerun.cancel()
  document.removeEventListener('visibilitychange', onTabVisibilityChange)
  if (radarPollTimer) clearInterval(radarPollTimer)
  radarPollTimer = null
  fadeTicker.stop()
  stopLightningRefresh()
  map?.remove()
  map = null
  imageCache.clear()
  bitmapScaler.clear()
})

function handleSeek(e: Event) {
  const v = parseInt((e.target as HTMLInputElement).value, 10)
  // Scrubbing freezes the pass; a replay that is due waits until it stops.
  hold()
  if (!Number.isNaN(v)) seek(v)
}


const totalFrames = computed(() => framesRef.value.length)
// Clamped so the counter can never read e.g. "12 / 11" if the playhead is
// briefly ahead of the (still loading) frame list.
const playheadLabel = computed(() => Math.min(frameIdx.value + 1, totalFrames.value))
const isForecast = computed(() => !!radarProductInfo(product.value).forecast)
// Aggregate in-flight network activity so the chip stays alive for both
// station nowcast and radar image loads (and any future fetches).
// NOTE: `archive.loading` is a Ref, so it must be unwrapped with .value —
// treating the ref object itself as truthy pinned the chip to "1" forever.
// How many stations in view actually have data, and a name lookup for the
// failure list in the status indicator.
const succeededStationCount = computed(
  () => visibleIds.value.size - Object.keys(failedNow).filter(id => visibleIds.value.has(id)).length,
)
const stationNames = computed(() => {
  const out: Record<string, string> = {}
  for (const st of stations.value) out[st.id] = st.name
  return out
})

// Manual retry: clear the failure list AND the longer-lived backoff, then
// re-request everything in view. Without clearing failedStations the requests
// would be skipped for the backoff window and nothing would happen.
function retryFailedStations() {
  clearStationFailures()
  // Clear failed image URL backoff and cache entries, then queue the active
  // visible frames again. This makes the single retry button recover image
  // loads too, not just the station JSON.
  FAILED_URLS.clear()
  for (const id of visibleIds.value) forceFetchProduct(id)
  for (const id of visibleIds.value) {
    for (let off = 0; off <= WARM_AHEAD; off++) {
      const f = targetFrameFor(id, frameIdx.value + off)
      if (!f?.url) continue
      imageCache.delete(f.url)
      bitmapScaler.dispose(f.url)
      loadImage(f.url)
    }
  }
}

const inFlightTotal = computed(
  () => (productsLoading.value ?? 0) + imagesInFlight.value + (archive.loading.value ? 1 : 0),
)
const currentTimeLabel = computed(() => {
  const f = currentFrame.value
  if (!f?.time_utc) return '--:--'
  const d = new Date(f.time_utc)
  // Use the user's local timezone rather than hardcoding WITA.
  // Falls back to Asia/Makassar (WITA) if Intl is unavailable.
  let tz: string | undefined
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    tz = 'Asia/Makassar'
  }
  return d.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: tz,
  })
})

// Abbreviated timezone label, e.g. "WITA", "WIB", "PST"
const tzAbbrev = computed(() => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(new Date())
    const part = parts.find(p => p.type === 'timeZoneName')
    return part?.value ?? 'local'
  } catch {
    return 'WITA'
  }
})
</script>

<template>
  <div class="relative h-full w-full overflow-hidden">
    <!-- Map fills the card. The wrapper is positioned so MapLibre's
         own `.maplibregl-map { position: relative }` stylesheet (which
         is loaded after Tailwind) doesn't shrink the map to 0 height
         when there's no explicit container size. -->
    <div
      ref="mapContainer"
      class="map-container-pin absolute inset-0"
    />

    <!-- Top edge fade — keeps UI pills readable over bright map tiles -->
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-[2] h-24"
      style="background: linear-gradient(to bottom, oklab(0 0 0 / 0.4), transparent);"
    />
    <!-- Bottom edge fade — keeps scrubber readable -->
    <div
      class="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-36"
      style="background: linear-gradient(to top, oklab(0 0 0 / 0.55), transparent);"
    />

    <div class="pointer-events-none absolute inset-0 z-[4]">
      <svg class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        <line v-if="vcutStartScreen && vcutEndScreen" :x1="vcutStartScreen.x" :y1="vcutStartScreen.y" :x2="vcutEndScreen.x" :y2="vcutEndScreen.y" stroke="#f43f5e" stroke-width="3" stroke-dasharray="8 6" vector-effect="non-scaling-stroke" />
      </svg>
      <span v-if="vcutStartScreen" class="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-rose-500 shadow-lg" :style="{ left: `${vcutStartScreen.x}px`, top: `${vcutStartScreen.y}px` }" />
      <span v-if="vcutEndScreen" class="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-rose-500 shadow-lg" :style="{ left: `${vcutEndScreen.x}px`, top: `${vcutEndScreen.y}px` }" />

      <!-- Rain Point sample marker -->
      <div
        v-if="timeseriesOpen && timeseriesScreen"
        class="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-75"
        :style="{ left: `${timeseriesScreen.x}px`, top: `${timeseriesScreen.y}px` }"
      >
        <span class="absolute -inset-2 animate-ping rounded-full bg-primary/30" />
        <span class="relative flex size-5 items-center justify-center rounded-full border-2 border-background bg-primary text-primary-foreground shadow-xl ring-2 ring-primary/40">
          <span class="size-1.5 rounded-full bg-background" />
        </span>
      </div>
    </div>

    <!-- Lightning strike details: a design-system tooltip Teleported to <body> so
         it is never clipped by the map's overflow-hidden container, positioned
         at the strike (tracks pan via lightningScreen). Appears on hover. -->
    <Teleport to="body">
      <Transition name="pill">
        <div
          v-if="hoveredStrike && lightningScreen"
          class="pointer-events-none fixed z-[60] w-max max-w-64 -translate-x-1/2 -translate-y-full select-none"
          :style="{ left: `${lightningScreen.x}px`, top: `${lightningScreen.y - 10}px` }"
          role="tooltip"
          aria-label="Lightning strike details"
        >
          <div class="rounded-xl border border-border/60 bg-popover px-3 py-2 text-popover-foreground shadow-xl">
            <div class="flex items-center gap-1.5 text-xs font-semibold tracking-tight">
              <span aria-hidden="true">⚡</span><span>Lightning strike</span>
            </div>
            <div class="mt-1 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
              <div>{{ hoveredStrike.time }}</div>
              <div>{{ hoveredStrike.detail }}</div>
              <div v-if="hoveredStrike.type">{{ hoveredStrike.type }}</div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <!-- Lightning sensor details: same card, same Teleport-to-body approach and
         pointer behaviour as the strike card above, positioned at the sensor
         ring. The header line is the only teal accent, so it reads as a
         different card from the strike one. -->
    <Teleport to="body">
      <Transition name="pill">
        <div
          v-if="hoveredSensor && sensorScreen"
          class="pointer-events-none fixed z-[60] w-max max-w-64 -translate-x-1/2 -translate-y-full select-none"
          :style="{ left: `${sensorScreen.x}px`, top: `${sensorScreen.y - 10}px` }"
          role="tooltip"
          aria-label="Lightning sensor details"
        >
          <div class="rounded-xl border border-border/60 bg-popover px-3 py-2 text-popover-foreground shadow-xl">
            <div class="flex items-center gap-1.5 text-xs font-semibold tracking-tight text-[#3B82F6]">
              <span aria-hidden="true">◎</span><span>{{ hoveredSensor.title }}</span>
            </div>
            <div class="mt-1 space-y-0.5 text-[11px] leading-relaxed text-muted-foreground">
              <div v-for="row in hoveredSensor.rows" :key="row.label" class="flex items-baseline justify-between gap-3">
                <span>{{ row.label }}</span>
                <span class="tabular-nums text-foreground/85">{{ row.value }}</span>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

    <Transition name="pill">
      <div
        v-if="stationsLoading"
        class="absolute inset-x-0 top-0 z-10 flex justify-center pt-4"
      >
        <div class="rounded-full border border-border/60 bg-card/80 px-3 py-1 text-xs text-foreground/80 backdrop-blur-md">
          Loading stations…
        </div>
      </div>
    </Transition>
    <Transition name="pill">
      <div
        v-if="stationsError"
        class="absolute inset-x-0 top-0 z-10 flex justify-center pt-4"
      >
        <div class="rounded-full border border-destructive/40 bg-card/90 px-3 py-1 text-xs text-destructive backdrop-blur-md">
          {{ stationsError }}
        </div>
      </div>
    </Transition>

    <!-- Top notices, stacked in one column so they cannot overlap. The column
         ignores the pointer; only the close button takes clicks. -->
    <div class="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2 sm:inset-x-4 sm:top-4">
      <Transition name="pill">
        <div
          v-if="zoomNotice && !zoomNoticeClosed && !vcutMode && !pointMode && !stationsLoading && !stationsError"
          class="flex justify-center"
        >
          <div role="status" class="flex max-w-xl items-start gap-2 rounded-2xl border border-border/60 bg-card/90 px-3 py-2 text-xs shadow-lg backdrop-blur-md">
            <span>{{ zoomNotice }}</span>
            <button type="button" aria-label="Close this note" class="pointer-events-auto shrink-0 rounded-full px-1.5 text-muted-foreground hover:bg-foreground/10" @click="zoomNoticeClosed = true">×</button>
          </div>
        </div>
      </Transition>
      <!-- The lightning feed is down: the layer is on but BMKG sends nothing.
           Plain text, so it reads on touch screens without a hover. -->
      <Transition name="pill">
        <div
          v-if="lightningUnavailable && !vcutMode && !pointMode && !stationsLoading && !stationsError"
          class="flex justify-center"
        >
          <div role="status" class="flex max-w-xl flex-col gap-0.5 rounded-2xl border border-border/60 bg-card/90 px-3 py-2 text-xs shadow-lg backdrop-blur-md">
            <p class="font-medium">{{ LIGHTNING_UNAVAILABLE_TITLE }}</p>
            <p class="text-[11px] text-muted-foreground">{{ LIGHTNING_UNAVAILABLE_NOTE }}</p>
          </div>
        </div>
      </Transition>
    </div>

    <!-- Product + station pickers. They live inside the card (bottom-left,
         above the scrubber), so they scroll away with the map instead of
         following the viewport. -->
    <div class="absolute bottom-[10.5rem] left-3 z-10 flex items-center gap-2 sm:left-4" :class="mode === 'archive' ? 'sm:bottom-[8.25rem]' : 'sm:bottom-[5.25rem]'">
      <RadarProductPicker :model-value="product" @update:model-value="setProduct" />
      <RadarStationPicker :stations="stations" :anchor="activeAnchor" :model-value="selectedStationId" @update:model-value="pickStation" />
    </div>

    <!-- Status chip + colour key, bottom-right above the scrubber. The chip
         sits on the legend's left in the same row; both disappear entirely
         when there is nothing to report. -->
    <div class="pointer-events-none absolute bottom-[13rem] right-3 z-10 flex items-end gap-2 sm:right-4" :class="mode === 'archive' ? 'sm:bottom-[8.25rem]' : 'sm:bottom-[5.25rem]'">
      <RadarStatusIndicator
        :loading="productsLoading > 0 || imagesInFlight > 0"
        :count="inFlightTotal"
        :failed="Object.keys(failedNow)"
        :succeeded="succeededStationCount"
        :names="stationNames"
        :in-flight-stations="loadingStations"
        :paused-seconds="pausedSeconds"
        @retry="retryFailedStations"
      />
      <!-- The legend is opaque to the pointer so the map's "grab" cursor does
           not show over it — it reads as UI, not a draggable surface. Drags
           must start somewhere else on the map. -->
      <RadarLegend :code="product" interactive class="pointer-events-auto w-40 sm:w-52" />
    </div>

    <!-- Combined action + player row: keep animation controls visible beside VCUT/nowcast. -->
    <div class="absolute inset-x-3 bottom-[3.25rem] z-10 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-2.5 rounded-2xl border border-border/60 bg-card/95 px-3 pt-2.5 pb-3.5 pe-9 shadow-xl sm:inset-x-4 sm:bottom-4 sm:gap-3 sm:bg-card/80 sm:px-4 sm:py-2.5 sm:pe-16 sm:shadow-2xl sm:backdrop-blur-xl">
      <HoverCardRoot :open-delay="200" :close-delay="120">
        <HoverCardTrigger as-child>
          <button type="button" aria-label="Map tools: vertical cut and point nowcast" :aria-pressed="vcutMode" class="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-[11px]" :class="vcutMode ? 'border-primary bg-primary text-primary-foreground' : 'border-border/60 text-foreground/75 hover:bg-foreground/10'" @click="vcutMode ? cancelVcut() : startVcut()">
            <svg viewBox="0 0 16 16" class="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 13L14 3M3 3h.01M13 13h.01" stroke-linecap="round" /></svg>
            <span>VCUT</span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" :side-offset="8" align="start" :collision-padding="12" class="z-40 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border/60 bg-popover/95 p-3 text-popover-foreground shadow-2xl backdrop-blur-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2">
          <p class="text-xs font-medium">VCUT — vertical cross-section</p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">Click this, then tap two points on the map. The radar makes a vertical slice between them (dBZ vs. height) for the latest frame.</p>
        </HoverCardContent>
      </HoverCardRoot>

      <!-- Rain Point / Perception button -->
      <HoverCardRoot :open-delay="200" :close-delay="120">
        <HoverCardTrigger as-child>
          <button
            type="button"
            aria-label="Rain Perception: point radar timeseries"
            :aria-pressed="pointMode || timeseriesOpen"
            class="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-[11px]"
            :class="(pointMode || timeseriesOpen) ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border/60 text-foreground/75 hover:bg-foreground/10'"
            @click="togglePointMode"
          >
            <svg viewBox="0 0 16 16" class="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.5">
              <circle cx="8" cy="8" r="5" stroke-dasharray="2 2" />
              <circle cx="8" cy="8" r="2" fill="currentColor" />
            </svg>
            <span>Rain Point</span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" :side-offset="8" align="start" :collision-padding="12" class="z-40 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border/60 bg-popover/95 p-3 text-popover-foreground shadow-2xl backdrop-blur-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2">
          <p class="text-xs font-medium">Rain Point — perception timeseries</p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">Tap this, then tap a point on the map. You'll see how rainfall intensity at that spot changes over time.</p>
          <p class="mt-2 text-xs font-medium">Tip</p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">Or hold <kbd class="rounded border border-border/60 bg-background/40 px-1 py-px font-mono text-[10px]">Alt</kbd><span class="hidden sm:inline"> / </span><kbd class="rounded border border-border/60 bg-background/40 px-1 py-px font-mono text-[10px] sm:hidden">⌥</kbd><span class="hidden sm:inline">Option</span> + click anywhere on the map for a quick view.</p>
        </HoverCardContent>
      </HoverCardRoot>

      <!-- Lightning toggle, with the same hover card as Rain Point -->
      <HoverCardRoot :open-delay="200" :close-delay="120">
        <HoverCardTrigger as-child>
          <button
            type="button"
            aria-label="Toggle lightning strikes"
            :aria-pressed="lightningEnabled"
            class="flex h-7 shrink-0 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors sm:h-8 sm:gap-1.5 sm:px-2.5 sm:text-[11px]"
            :class="lightningEnabled ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border/60 text-foreground/75 hover:bg-foreground/10'"
            @click="toggleLightningLayer()"
          >
            <svg viewBox="0 0 16 16" class="h-3.5 w-3.5 shrink-0" fill="currentColor" aria-hidden="true"><path d="M9.5 1 3 9h4l-1 6 7-9H9l.5-5z" /></svg>
            <span>Lightning</span>
            <span v-if="lightningEnabled && lightningStrikes.length > 0" class="rounded-full bg-background/25 px-1.5 text-[9px] tabular-nums">{{ lightningStrikes.length }}</span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" :side-offset="8" align="start" :collision-padding="12" class="z-40 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border/60 bg-popover/95 p-3 text-popover-foreground shadow-2xl backdrop-blur-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2">
          <p class="text-xs font-medium">Lightning — live strikes</p>
          <p v-if="lightningUnavailable" class="mt-1 text-[11px] leading-relaxed text-muted-foreground">{{ LIGHTNING_UNAVAILABLE_TITLE }}. {{ LIGHTNING_UNAVAILABLE_NOTE }}</p>
          <p v-else class="mt-1 text-[11px] leading-relaxed text-muted-foreground">Dots are strikes from the last 3 minutes. Hover one for its time, kA and polarity.</p>
          <p class="mt-2 text-xs font-medium">Sensors</p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">Rings are BMKG sensors: blue when online, dark blue when offline. Hover one for its status.</p>
        </HoverCardContent>
      </HoverCardRoot>

      <!-- Sound cue toggle, next to the lightning one. The synthesized zap
           only plays once the user turns it on — except that switching the
           lightning layer on switches the sound on too (toggleLightningLayer).
           Hidden with the layer it belongs to (the rule lives in
           soundButtonVisible). -->
      <HoverCardRoot v-if="soundButtonVisible(lightningEnabled)" :open-delay="200" :close-delay="120">
        <HoverCardTrigger as-child>
          <button
            type="button"
            aria-label="Toggle lightning sound"
            :aria-pressed="lightningSoundOn"
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border transition-colors sm:h-8 sm:w-8"
            :class="lightningSoundOn ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border/60 text-foreground/75 hover:bg-foreground/10'"
            @click="lightningSoundOn = !lightningSoundOn"
          >
            <svg v-if="lightningSoundOn" viewBox="0 0 16 16" class="h-3.5 w-3.5 shrink-0" fill="currentColor" aria-hidden="true"><path d="M8 2.5 4.5 5.5H2v5h2.5L8 13.5v-11z" /><path d="M10.6 5.2a.75.75 0 0 1 1.05.1 4.5 4.5 0 0 1 0 5.4.75.75 0 1 1-1.15-.96 3 3 0 0 0 0-3.48.75.75 0 0 1 .1-1.06z" /><path d="M12.7 3.2a.75.75 0 0 1 1.06.05 7.5 7.5 0 0 1 0 9.5.75.75 0 1 1-1.1-1.02 6 6 0 0 0 0-7.46.75.75 0 0 1 .04-1.07z" /></svg>
            <svg v-else viewBox="0 0 16 16" class="h-3.5 w-3.5 shrink-0" fill="currentColor" aria-hidden="true"><path d="M8 2.5 4.5 5.5H2v5h2.5L8 13.5v-11z" /><path d="M11 6l3 3m0-3-3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none" /></svg>
          </button>
        </HoverCardTrigger>
        <HoverCardContent side="top" :side-offset="8" align="start" :collision-padding="12" class="z-40 w-72 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border/60 bg-popover/95 p-3 text-popover-foreground shadow-2xl backdrop-blur-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2">
          <p class="text-xs font-medium">Lightning sound</p>
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">A short zap on new strikes, up to 3 a second. Silent in background tabs.</p>
        </HoverCardContent>
      </HoverCardRoot>

      <RadarTimeRangeBar v-model:mode="mode" />
      <button class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-foreground/90 text-background transition-transform hover:scale-105 sm:h-8 sm:w-8" :aria-label="playing ? 'Pause' : 'Play'" @click="playing ? pause() : play()">
        <svg v-if="playing" viewBox="0 0 16 16" class="h-3 w-3 fill-current sm:h-3.5 sm:w-3.5"><rect x="3" y="2.5" width="3" height="11" rx="0.5" /><rect x="10" y="2.5" width="3" height="11" rx="0.5" /></svg>
        <svg v-else viewBox="0 0 16 16" class="h-3 w-3 fill-current sm:h-3.5 sm:w-3.5"><path d="M4 2.5L13 8L4 13.5V2.5Z" /></svg>
      </button>
      <span class="hidden w-12 shrink-0 text-center font-mono text-[11px] tabular-nums text-foreground/70 sm:inline">{{ currentTimeLabel }} {{ tzAbbrev }}</span>
      <input
        type="range"
        name="radar-frame"
        aria-label="Radar frame"
        min="0"
        :max="Math.max(0, totalFrames - 1)"
        :value="frameIdx"
        :class="['radar-scrubber-pill order-last min-w-0 grow basis-full', mode === 'archive' ? '' : 'sm:order-none sm:basis-0', isSafari ? 'thumb-pill' : '']"
        @pointerenter="hold()"
        @pointermove="hold()"
        @input="handleSeek"
      >
      <span class="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-foreground/60 sm:inline">{{ playheadLabel }} / {{ totalFrames }}</span>
      <span v-if="isForecast" class="shrink-0 rounded-full bg-foreground/10 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-foreground/70">Forecast</span>
      <button type="button" class="shrink-0 rounded-full border border-border/60 px-2 py-1 text-[11px] font-medium tabular-nums text-foreground/75 transition-colors hover:bg-foreground/10 hover:text-foreground" aria-label="Animation speed" @click="cycleSpeed">{{ speedLabel }}</button>
    </div>

    <!-- Vertical cut: ONE modal for the whole flow (loading / error / result).
         Every dismiss path (Escape, backdrop, ×, Dismiss) runs
         dismissVcut(), which also clears the drawn line and endpoints. -->
    <Dialog :open="vcutDialogOpen" @update:open="onVcutDialogOpenChange">
      <!-- No auto-focus on open: the radar picker is the first focusable control
           here, and focusing it would open its list every time a cut finishes. -->
      <DialogContent class="max-w-3xl" @open-auto-focus="(e: Event) => e.preventDefault()">
        <DialogHeader class="pr-6">
          <DialogTitle class="text-base leading-snug">
            Vertical cross-section
            <template v-if="vcutResult"> · {{ vcutResult.station }} · {{ new Date(vcutResult.datetime_utc).toLocaleString() }}</template>
          </DialogTitle>
          <DialogDescription>Reflectivity in dBZ along the drawn line.</DialogDescription>
          <p v-if="vcutStart && vcutEnd" class="font-mono text-[11px] text-muted-foreground">
            Start {{ formatCoord(vcutStart[1], vcutStart[0]) }} → End {{ formatCoord(vcutEnd[1], vcutEnd[0]) }}
          </p>
          <!-- Radar selector, shown from the start like the Rain Perception
               panel: loading, error and result all show it, and picking a
               radar re-runs the cut for that radar. -->
          <div v-if="stations.length" class="mt-1 flex items-center gap-1.5">
            <span class="text-[11px] text-muted-foreground">Radar:</span>
            <RadarStationPicker
              :stations="stations"
              :anchor="vcutAnchor"
              :model-value="vcutPickedStationId"
              @update:model-value="(id: string | null) => { if (id) setVcutStation(id) }"
            />
          </div>
        </DialogHeader>

        <div v-if="vcutLoading" class="flex items-center justify-center gap-3 py-10 text-sm" role="status" aria-live="polite">
          <span class="inline-block size-4 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" aria-hidden="true" />
          <span>Generating vertical cut…</span>
        </div>
        <div v-else-if="vcutError" class="flex items-start gap-3 text-sm" role="alert">
          <svg viewBox="0 0 20 20" class="mt-0.5 size-4 shrink-0 fill-destructive" aria-hidden="true">
            <path d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16zm-.75-11.5a.75.75 0 0 1 1.5 0v4.25a.75.75 0 0 1-1.5 0V6.5zm.75 7.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
          </svg>
          <div class="min-w-0 flex-1">
            <p class="font-medium text-foreground">Couldn't generate the vertical cut</p>
            <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{{ vcutError }}</p>
            <div class="mt-3 flex items-center gap-2">
              <button type="button" class="rounded-full border border-border/60 bg-foreground/5 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-foreground/10" @click="retryVcut">Try again</button>
              <button type="button" class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-foreground/5" @click="dismissVcut">Dismiss</button>
            </div>
          </div>
        </div>
        <!-- Inner scroll container keeps the header and × visible on tall images. -->
        <div v-else-if="vcutResult" class="max-h-[55vh] overflow-y-auto rounded-lg bg-background/40 p-2 sm:p-3">
          <img :src="vcutResult.image_url" alt="Vertical radar cross-section in dBZ" referrerpolicy="no-referrer" class="block w-full rounded-lg object-contain" @error="(e: Event) => { if (vcutResult!.image_url_original) { (e.target as HTMLImageElement).src = vcutResult!.image_url_original } }" />
        </div>
      </DialogContent>
    </Dialog>

    <!-- Rain Perception: ONE modal. Every dismiss path (Escape, backdrop, ×)
         runs closeTimeseries(); the single × is DialogContent's own. -->
    <Dialog :open="timeseriesOpen" @update:open="(o: boolean) => { if (!o) closeTimeseries() }">
      <DialogContent>
        <DialogHeader class="pr-6">
          <DialogTitle class="flex items-center gap-2 text-sm leading-snug tracking-tight">
            <span class="inline-block size-2 shrink-0 rounded-full bg-primary" />
            Rain Perception · Point Timeseries
          </DialogTitle>
          <DialogDescription class="text-[11px]">
            <span v-if="timeseriesCoords">
              <span class="font-mono">
                {{ timeseriesCoords.lat >= 0 ? '+' : '' }}{{ timeseriesCoords.lat.toFixed(3) }}°,
                {{ timeseriesCoords.lon >= 0 ? '+' : '' }}{{ timeseriesCoords.lon.toFixed(3) }}°
              </span>
              <span v-if="timeseriesStationId" class="text-foreground/75"> · Anchor: {{ timeseriesStationId }}</span>
            </span>
            <template v-else>Alt-click anywhere on the map to sample that point.</template>
          </DialogDescription>
        </DialogHeader>

        <!-- Timeseries API Controls: Station & Date Picker -->
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex items-center gap-1.5">
            <span class="text-[11px] text-muted-foreground">Date:</span>
            <div class="inline-flex rounded-full border border-border/60 bg-foreground/5 p-0.5">
              <button
                type="button"
                class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                :class="timeseriesDateOption === 'today' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="setTimeseriesDate('today')"
              >
                Today
              </button>
              <button
                type="button"
                class="rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors"
                :class="timeseriesDateOption === 'yesterday' ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
                @click="setTimeseriesDate('yesterday')"
              >
                Yesterday
              </button>
            </div>
          </div>

          <div v-if="stations.length" class="flex items-center gap-1.5">
            <span class="text-[11px] text-muted-foreground">Radar:</span>
            <RadarStationPicker
              :stations="stations"
              :anchor="timeseriesCoords"
              :model-value="timeseriesStationId"
              @update:model-value="(id: string | null) => setTimeseriesStation(id ?? timeseriesStationId ?? '')"
            />
          </div>
        </div>

        <div v-if="timeseriesLoading" class="flex flex-col items-center justify-center py-8 text-xs text-muted-foreground">
          <span class="inline-block size-5 animate-spin rounded-full border-2 border-primary/20 border-t-primary" />
          <span class="mt-2.5">Fetching point reflectivity from BMKG…</span>
        </div>

        <div v-else-if="timeseriesError" class="my-4 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-xs leading-relaxed text-destructive">
          <p class="font-medium">Point observation unavailable</p>
          <p class="mt-1 text-[11px] text-muted-foreground">{{ timeseriesError }}</p>
          <p
            v-if="timeseriesErrorDetail"
            class="mt-2 rounded bg-destructive/10 px-2 py-1 font-mono text-[10px] break-all text-destructive"
          >
            {{ timeseriesErrorDetail }}
          </p>
          <div class="mt-2.5 flex items-center gap-2">
            <button
              v-if="timeseriesDateOption === 'today'"
              type="button"
              class="rounded-full border border-border/60 bg-foreground/5 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-foreground/10"
              @click="setTimeseriesDate('yesterday')"
            >
              Check Yesterday
            </button>
            <button
              type="button"
              class="rounded-full px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-foreground/5"
              @click="requestTimeseries()"
            >
              Retry
            </button>
          </div>
        </div>

        <div v-else-if="timeseriesResult" class="mt-3">
          <div class="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{{ timeseriesResult.station }} · Date: {{ timeseriesResult.date_utc }} · Units: {{ timeseriesResult.units }}</span>
            <span v-if="timeseriesResult.series.length" class="font-mono font-medium text-foreground">
              Peak: {{ Math.max(...timeseriesResult.series.map(x => x.value)) }} {{ timeseriesResult.units }}
            </span>
          </div>

          <div v-if="timeseriesResult.series.length" class="mt-2">
            <div class="flex h-36 items-end gap-1 border-b border-l border-border/60 px-2 pb-1">
              <div
                v-for="(p, i) in timeseriesResult.series"
                :key="`${p.time_utc || p.label || i}-${i}`"
                class="group relative flex h-full min-w-0 flex-1 flex-col justify-end"
                :title="`${formatTimeseriesTime(p)}: ${p.value} ${timeseriesResult.units}`"
              >
                <div
                  class="w-full rounded-t-sm opacity-85 transition-opacity group-hover:opacity-100"
                  :style="{
                    height: `${Math.max(2, Math.min(100, (p.value / Math.max(1, ...timeseriesResult.series.map(x => x.value))) * 100))}%`,
                    backgroundColor: p.color || 'var(--primary)',
                  }"
                />
                <span
                  v-if="i % Math.max(1, Math.ceil(timeseriesResult.series.length / 8)) === 0"
                  class="absolute -bottom-4 left-1/2 -translate-x-1/2 whitespace-nowrap text-[9px] text-muted-foreground"
                >
                  {{ formatTimeseriesTime(p) }}
                </span>
              </div>
            </div>

            <div class="mt-6 max-h-24 overflow-y-auto">
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="(p, i) in timeseriesResult.series"
                  :key="`chip-${i}`"
                  class="inline-flex items-center gap-1 rounded-full bg-foreground/5 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground"
                >
                  <span class="size-1.5 rounded-full" :style="{ backgroundColor: p.color || 'var(--primary)' }" />
                  <span>{{ formatTimeseriesTime(p) }}</span>
                  <span class="font-semibold text-foreground">{{ p.value }}</span>
                </span>
              </div>
            </div>
          </div>
          <p v-else class="py-5 text-center text-xs text-muted-foreground">
            No point readings recorded for this date.
          </p>
        </div>
      </DialogContent>
    </Dialog>

    <Transition name="pill">
      <div v-if="vcutMode" class="pointer-events-none absolute inset-x-3 top-3 z-20 flex justify-center sm:inset-x-4 sm:top-4">
        <div class="rounded-full border border-border/60 bg-card/90 px-3 py-1.5 text-center text-xs shadow-lg backdrop-blur-md">
          {{ vcutStart ? 'Tap the second point to finish the vertical cut' : 'Tap the first point of the vertical cut' }}
          <button type="button" class="pointer-events-auto ml-2 rounded-full px-1 text-muted-foreground hover:bg-foreground/10" @click="cancelVcut">Cancel</button>
        </div>
      </div>
    </Transition>

    <Transition name="pill">
      <div v-if="pointMode" class="pointer-events-none absolute inset-x-3 top-3 z-20 flex justify-center sm:inset-x-4 sm:top-4">
        <div class="rounded-full border border-border/60 bg-card/90 px-3 py-1.5 text-center text-xs shadow-lg backdrop-blur-md">
          <span>Click any point on the map to sample rain perception</span>
          <button type="button" class="pointer-events-auto ml-2 rounded-full px-1.5 text-muted-foreground hover:bg-foreground/10" @click="cancelPointMode">Cancel</button>
        </div>
      </div>
    </Transition>

    <!-- Station radar frames are drawn here, on one canvas, rather than as
         one <img> per station. A 4084x4084 frame decoded into an <img> costs
         64 MB of resident bitmap; drawn into this canvas it costs ~1 MB. -->
    <canvas
      ref="overlayCanvas"
      class="pointer-events-none absolute inset-0 z-[1] h-full w-full"
      aria-hidden="true"
    />
    <!-- Lightning strikes: above the radar frames (z-[1]) and the edge fades
         (z-[2]), below the UI controls (z-10). -->
    <canvas
      ref="lightningCanvas"
      class="pointer-events-none absolute inset-0 z-[3] h-full w-full"
      aria-hidden="true"
    />

    <!-- Station overlays: positioned by overlayPos, sized 160px.
         Click a station to enter "selected" view; click again to clear. -->
    <!-- Station badges — visual only; selection happens via the dropdown
         above, not by clicking the badges. pointer-events:none keeps
         the map panning through them. -->
    <div ref="badgeLayer" class="pointer-events-none absolute inset-0 z-[1]">
      <div
        v-for="s in viewMode === 'selected' && selectedStationId
          ? visibleStations.filter(ss => ss.id === selectedStationId)
          : visibleStations"
        :key="s.id"
        class="absolute sm:will-change-transform"
        :data-station-badge="s.id"
      >
        <div class="relative h-full w-full">
          <!-- Coverage outline: the extent of the radar's footprint. It shows while
               the frame is still being fetched, and also while the station is
               hovered on the map or selected in the station picker. -->
          <div
            v-if="(!stationStatus[s.id]?.ready && !stationStatus[s.id]?.noData && !stationStatus[s.id]?.idle) || hoveredId === s.id || selectedStationId === s.id"
            class="absolute inset-0 rounded-full border border-dashed border-foreground/30"
          />
          <!-- Hit area for hover. It is taller than the dot so the pointer can
               travel up onto the name tag below without dropping the hover. -->
          <div
            class="pointer-events-auto absolute left-1/2 top-1/2 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full"
            @mouseenter="setDotHover(s.id)"
            @mouseleave="setDotHover(null)"
            @wheel="onOverlayWheel"
          >
            <span
              class="h-1.5 w-1.5 rounded-full sm:h-2 sm:w-2"
              :class="stationStatus[s.id]?.noData
                ? 'bg-yellow-400'
                : 'bg-foreground shadow-[0_0_3px_1px_oklab(1_0_0/0.4)] sm:shadow-[0_0_6px_2px_oklab(1_0_0/0.55)]'"
            />
          </div>
          <!-- Name tag above the dot while hovered. The wrapper keeps the
               pointer-events so the hover survives moving onto the label;
               the visible pill itself stays non-interactive. It fades in
               from below. -->
          <Transition name="tag">
            <div
              v-if="hoveredId === s.id"
              class="pointer-events-auto absolute left-1/2 top-1/2 z-10 -translate-x-1/2 select-none"
              style="margin-top: -34px;"
              @mouseenter="setDotHover(s.id)"
              @mouseleave="setDotHover(null)"
              @wheel="onOverlayWheel"
            >
              <div class="pointer-events-none flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border/60 bg-card/90 px-2.5 py-1 text-[11px] font-medium text-foreground shadow-lg backdrop-blur-md">
                <span class="font-mono">{{ s.id }}</span>
                <span class="text-foreground/60">· {{ s.name }}</span>
                <span
                  v-if="stationStatus[s.id]?.noData"
                  class="rounded-full bg-amber-400/15 px-1.5 py-px text-[10px] font-medium text-amber-500"
                >No data</span>
              </div>
            </div>
          </Transition>
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* Force the map's outer container to be absolutely positioned so the
   `.maplibregl-map { position: relative }` rule from maplibre-gl.css
   (loaded after Tailwind) doesn't strip our layout. Specificity bump
   via `.map-container-pin.map-container-pin` is the most reliable way
   to override without `!important`. */
.map-container-pin.map-container-pin {
  position: absolute !important;
  inset: 0;
  width: 100%;
  height: 100%;
}
.map-container-pin .maplibregl-map {
  width: 100%;
  height: 100%;
}

.pill-enter-active,
.pill-leave-active {
  transition: opacity 200ms ease, transform 200ms ease;
}
.pill-enter-from,
.pill-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

/* Station name tag: rises from below while fading in, sinks away on leave. */
.tag-enter-active {
  transition: opacity 220ms cubic-bezier(0.16, 1, 0.3, 1), transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
}
.tag-leave-active {
  transition: opacity 120ms cubic-bezier(0.4, 0, 1, 1), transform 120ms cubic-bezier(0.4, 0, 1, 1);
}
.tag-enter-from,
.tag-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
