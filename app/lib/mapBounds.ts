// Geographic pre-filter for the radar map's screen-space loops.
//
// map.project() runs for every strike and sensor on each repaint and each
// pointer move. Most of them are far off screen. A plain lon/lat box test, done
// before the projection, skips them. The test is a SUPERSET of the screen test:
// it only skips points that cannot project inside the canvas margin, so the
// result is the same as projecting everything.
//
// Pure: no map, no DOM.

export interface GeoBounds { west: number, south: number, east: number, north: number }

// Padding around the view, as a fraction of its span on each side. A strike
// just outside the edge still counts when its halo can reach the screen.
export const VIEW_PAD_FRACTION = 0.1

/**
 * The pad fraction that keeps a screen margin of `marginPx` on both axes.
 *
 * The screen tests pad by a fixed number of CSS px. 10% of the view is at least
 * `marginPx` px only when the smaller canvas side is at least `marginPx / 0.1`
 * px (200 px for a 20 px margin). On smaller canvases the fraction grows so the
 * pad still covers the margin. It never drops below VIEW_PAD_FRACTION. A
 * zero-size canvas returns Infinity: no pre-filter at all.
 */
export function viewPadFraction(canvasW: number, canvasH: number, marginPx: number): number {
  const smaller = Math.min(canvasW, canvasH)
  if (!(smaller > 0)) return Number.POSITIVE_INFINITY
  return Math.max(VIEW_PAD_FRACTION, marginPx / smaller)
}

/**
 * True when (lat, lon) lies inside `bounds` grown by `padFraction` of its span
 * on each side. Edges are inclusive.
 *
 * - Antimeridian: when `west > east` the view crosses 180°, so east is shifted
 *   by 360. The map may also return unwrapped longitudes (e.g. west < -180), so
 *   the strike is tested at its own longitude and one world copy either side.
 * - A view of 360° of longitude or more has no longitude filter.
 * - Fails open: non-finite or inverted input returns true, so a strike is only
 *   ever skipped when it is certainly outside.
 */
export function inPaddedBounds(lat: number, lon: number, bounds: GeoBounds, padFraction: number): boolean {
  const { west, south, east, north } = bounds
  if (![lat, lon, west, south, east, north, padFraction].every(Number.isFinite)) return true
  if (north < south) return true

  const latPad = (north - south) * padFraction
  if (lat < south - latPad || lat > north + latPad) return false

  const eastUnwrapped = east < west ? east + 360 : east
  const lonSpan = eastUnwrapped - west
  if (lonSpan < 0) return true
  if (lonSpan >= 360) return true
  const lonPad = lonSpan * padFraction
  const lo = west - lonPad
  const hi = eastUnwrapped + lonPad
  for (const copy of [0, 360, -360]) {
    const x = lon + copy
    if (x >= lo && x <= hi) return true
  }
  return false
}

/**
 * The nearest item within `radiusPx` of a CSS-px point, or null.
 *
 * Items outside the padded geographic view are skipped before `project` runs.
 * Ties keep the LAST item at the same distance, as nearestSensor() does. A
 * skipped item could never be within the radius, so the result matches an
 * unfiltered scan.
 */
export function nearestWithin<T extends { lat: number, lon: number }>(
  point: { x: number, y: number },
  items: readonly T[],
  project: (lon: number, lat: number) => { x: number, y: number },
  radiusPx: number,
  bounds: GeoBounds,
  padFraction: number,
): T | null {
  let best: T | null = null
  let bestD = radiusPx * radiusPx
  for (const item of items) {
    if (!inPaddedBounds(item.lat, item.lon, bounds, padFraction)) continue
    const p = project(item.lon, item.lat)
    const d = (p.x - point.x) ** 2 + (p.y - point.y) ** 2
    if (d <= bestD) {
      bestD = d
      best = item
    }
  }
  return best
}
