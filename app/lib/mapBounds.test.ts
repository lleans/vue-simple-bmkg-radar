// Tests for the geographic pre-filter used before map.project() in the radar
// map's strike and sensor loops, and for the hit test built on it.
//
// Pure node tests: no map. The projection is a plain linear lon/lat → px map
// over the view, which is enough to show that the pre-filter never changes a
// result.
import { describe, expect, it } from 'vitest'
import {
  VIEW_PAD_FRACTION,
  inPaddedBounds,
  nearestWithin,
  viewPadFraction,
  type GeoBounds,
} from './mapBounds'

// A view 10° of longitude by 5° of latitude.
const VIEW: GeoBounds = { west: 110, south: -10, east: 120, north: -5 }
// 10% of the 10° longitude span = 1°; 10% of the 5° latitude span = 0.5°.

describe('VIEW_PAD_FRACTION', () => {
  it('is 10% of the span', () => {
    expect(VIEW_PAD_FRACTION).toBe(0.1)
  })
})

describe('inPaddedBounds', () => {
  it('accepts a point inside the view', () => {
    expect(inPaddedBounds(-7.5, 115, VIEW, VIEW_PAD_FRACTION)).toBe(true)
  })

  it('rejects a point far outside the view', () => {
    expect(inPaddedBounds(20, 40, VIEW, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(-7.5, 200, VIEW, VIEW_PAD_FRACTION)).toBe(false)
  })

  it('accepts a point just outside the edge but inside the pad', () => {
    // 0.5° of latitude pad above the north edge (-5): -4.6 is inside the pad.
    expect(inPaddedBounds(-4.6, 115, VIEW, VIEW_PAD_FRACTION)).toBe(true)
    // 1° of longitude pad east of 120: 120.9 is inside the pad.
    expect(inPaddedBounds(-7.5, 120.9, VIEW, VIEW_PAD_FRACTION)).toBe(true)
  })

  it('rejects a point just beyond the pad', () => {
    expect(inPaddedBounds(-4.4, 115, VIEW, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(-7.5, 121.1, VIEW, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(-10.6, 115, VIEW, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(-7.5, 108.9, VIEW, VIEW_PAD_FRACTION)).toBe(false)
  })

  it('includes the exact edges (inclusive)', () => {
    expect(inPaddedBounds(-5, 115, VIEW, 0)).toBe(true)
    expect(inPaddedBounds(-10, 110, VIEW, 0)).toBe(true)
    expect(inPaddedBounds(-4.9999, 115, VIEW, 0)).toBe(false)
  })

  it('a zero padding is the plain bounds test', () => {
    expect(inPaddedBounds(-4.9, 115, VIEW, 0)).toBe(false)
    expect(inPaddedBounds(-7.5, 120.5, VIEW, 0)).toBe(false)
  })

  it('handles a zero-size bounds: only the exact point is inside', () => {
    const point: GeoBounds = { west: 110, south: -6, east: 110, north: -6 }
    expect(inPaddedBounds(-6, 110, point, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(-6.001, 110, point, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(-6, 110.001, point, VIEW_PAD_FRACTION)).toBe(false)
  })

  it('crosses the antimeridian when the bounds are given west > east', () => {
    // A view from 170°E across to 170°W (-170): span 20°, pad 2°.
    const crossing: GeoBounds = { west: 170, south: -5, east: -170, north: 5 }
    expect(inPaddedBounds(0, 175, crossing, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(0, -175, crossing, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(0, -168.5, crossing, VIEW_PAD_FRACTION)).toBe(true) // 1.5° past -170, in the 2° pad
    expect(inPaddedBounds(0, -167, crossing, VIEW_PAD_FRACTION)).toBe(false) // 3° past -170, beyond it
    expect(inPaddedBounds(0, 0, crossing, VIEW_PAD_FRACTION)).toBe(false)
    expect(inPaddedBounds(0, -160, crossing, VIEW_PAD_FRACTION)).toBe(false)
  })

  it('accepts unwrapped longitudes the map may return (west < -180)', () => {
    // Map.getBounds() can return a world copy outside [-180, 180]. A strike at
    // -175 is inside a view that spans 170..190 once it is shifted by 360.
    const unwrapped: GeoBounds = { west: 170, south: -5, east: 190, north: 5 }
    expect(inPaddedBounds(0, -175, unwrapped, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(0, 175, unwrapped, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(0, 0, unwrapped, VIEW_PAD_FRACTION)).toBe(false)
  })

  it('accepts everything when the view spans 360° of longitude or more', () => {
    const world: GeoBounds = { west: -180, south: -60, east: 180, north: 60 }
    expect(inPaddedBounds(0, 0, world, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(0, 179.9, world, VIEW_PAD_FRACTION)).toBe(true)
  })

  it('fails open on non-finite input, so a strike is never hidden by bad data', () => {
    expect(inPaddedBounds(NaN, 115, VIEW, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(-7, Infinity, VIEW, VIEW_PAD_FRACTION)).toBe(true)
    expect(inPaddedBounds(-7, 115, VIEW, Infinity)).toBe(true)
    expect(inPaddedBounds(-7, 115, { ...VIEW, north: NaN }, VIEW_PAD_FRACTION)).toBe(true)
  })
})

describe('viewPadFraction', () => {
  it('is the 10% fraction on a map large enough that 10% covers the margin', () => {
    // 20 px of margin on an 800 px tall map is 2.5%, below the 10% fraction.
    expect(viewPadFraction(1000, 800, 20)).toBe(VIEW_PAD_FRACTION)
  })

  it('grows on a small map so the pad still covers the pixel margin', () => {
    // 20 px of margin on a 100 px tall map needs 20%.
    expect(viewPadFraction(100, 100, 20)).toBeCloseTo(0.2)
    // The smaller side decides, so a narrow map gets the bigger fraction.
    expect(viewPadFraction(1000, 50, 20)).toBeCloseTo(0.4)
  })

  it('returns Infinity for a zero-size canvas (no pre-filter at all)', () => {
    expect(viewPadFraction(0, 800, 20)).toBe(Infinity)
    expect(viewPadFraction(800, 0, 20)).toBe(Infinity)
  })
})

describe('nearestWithin', () => {
  // Linear map: VIEW's corners go to the canvas corners. Screen y grows
  // downwards, so north is at y = 0.
  const W = 1000
  const H = 500
  const project = (lon: number, lat: number) => ({
    x: ((lon - VIEW.west) / (VIEW.east - VIEW.west)) * W,
    y: ((VIEW.north - lat) / (VIEW.north - VIEW.south)) * H,
  })
  const pad = viewPadFraction(W, H, 8)
  const NO_FILTER: GeoBounds = { west: -1e9, south: -1e9, east: 1e9, north: 1e9 }

  // A deterministic spread of strikes, many well outside the view.
  const strikes = Array.from({ length: 400 }, (_, i) => ({
    lat: -20 + ((i * 37) % 2000) / 100,   // -20 .. 0
    lon: 100 + ((i * 53) % 3000) / 100,   // 100 .. 130
    id: i,
  }))

  it('returns null when nothing is within the radius', () => {
    expect(nearestWithin({ x: 500, y: 250 }, [], project, 8, VIEW, pad)).toBeNull()
    const far = [{ lat: 40, lon: 40, id: 'far' }]
    expect(nearestWithin({ x: 500, y: 250 }, far, project, 8, VIEW, pad)).toBeNull()
  })

  it('picks the same strike as an unfiltered scan for many screen points', () => {
    for (let px = 0; px <= W; px += 37) {
      for (let py = 0; py <= H; py += 29) {
        const pt = { x: px, y: py }
        const filtered = nearestWithin(pt, strikes, project, 8, VIEW, pad)
        const brute = nearestWithin(pt, strikes, project, 8, NO_FILTER, 0)
        expect(filtered).toBe(brute)
      }
    }
  })

  it('still finds a strike just past the view edge when its radius reaches into the canvas', () => {
    // Strike 3 px east of the east edge: its projected x is W + 3 (outside the
    // canvas), so a pointer at x = W - 1 is 4 px from it: a hit.
    const edge = { lat: -7.5, lon: VIEW.east + 3 * (VIEW.east - VIEW.west) / W, id: 'edge' }
    const hit = nearestWithin({ x: W - 1, y: 250 }, [edge], project, 8, VIEW, pad)
    expect(hit).toBe(edge)
  })

  it('keeps the last strike on a tie, as the unfiltered scan does', () => {
    const a = { lat: -7.5, lon: 115, id: 'a' }
    const b = { lat: -7.5, lon: 115, id: 'b' }
    const pt = project(115, -7.5)
    expect(nearestWithin(pt, [a, b], project, 8, VIEW, pad)).toBe(b)
    expect(nearestWithin(pt, [a, b], project, 8, NO_FILTER, 0)).toBe(b)
  })

  it('does not call project for strikes the pre-filter skips', () => {
    let calls = 0
    const counting = (lon: number, lat: number) => { calls++; return project(lon, lat) }
    nearestWithin({ x: 500, y: 250 }, strikes, counting, 8, VIEW, pad)
    // Only the strikes inside the padded view are projected.
    const inside = strikes.filter(s => inPaddedBounds(s.lat, s.lon, VIEW, pad)).length
    expect(calls).toBe(inside)
    expect(calls).toBeLessThan(strikes.length)
  })
})
