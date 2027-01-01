import { describe, it, expect } from 'vitest'
import { markingInk } from './radarAnnotations'
import { marksLayout, marksRgba, withoutDarkMarks } from './radarMarks2d'

const NO_SPREAD = { spreadPx: 0, outlinePx: 1, gain: 1 }

/** Two-channel coverage of an edge x edge image with the given (x, y, black, red) values. */
function coverageOf(edge: number, marks: Array<[number, number, number, number]>): Uint8Array {
  const cov = new Uint8Array(edge * edge * 2)
  for (const [x, y, b, r] of marks) {
    cov[(y * edge + x) * 2] = b
    cov[(y * edge + x) * 2 + 1] = r
  }
  return cov
}

const at = (rgba: Uint8ClampedArray, edge: number, x: number, y: number) => {
  const o = (y * edge + x) * 4
  return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]
}

describe('marksLayout', () => {
  it('keeps the true width when it is above the minimum on screen', () => {
    // 2000 device px across: 6 * 2000 / 4084 ≈ 2.9 px, above the 1.25 px minimum.
    const l = marksLayout(2000, 2000, 1)
    expect(l.spreadPx).toBe(0)
    expect(l.outlinePx).toBe(1)
    expect(l.gain).toBe(1)
  })

  it('widens a stroke below the minimum on each side, and gains coverage', () => {
    // 512 device px: true width 6 * 512 / 4084 ≈ 0.75 px, minimum 1.25 px.
    const l = marksLayout(512, 512, 1)
    expect(l.spreadPx).toBeCloseTo((1.25 - (6 * 512) / 4084) / 2, 6)
    expect(l.gain).toBeCloseTo((4084 / 512) / 6, 6)
  })

  it('converts device px to image px when the image is not device size', () => {
    // A 1024 px image for a 512 device px station: every distance is doubled.
    const device = marksLayout(256, 512, 2)
    const image = marksLayout(256, 1024, 2)
    expect(image.outlinePx).toBe(2 * device.outlinePx)
    expect(image.spreadPx).toBeCloseTo(2 * device.spreadPx, 6)
  })
})

describe('marksRgba', () => {
  const black = markingInk(false)
  const dark = markingInk(true)

  it('is transparent where there is no marking', () => {
    const out = marksRgba(new Uint8Array(4 * 4 * 2), 4, black, NO_SPREAD)
    expect(out.length).toBe(4 * 4 * 4)
    expect(Array.from(out).every(v => v === 0)).toBe(true)
  })

  it('draws a black mark in the ink colour with a white outline around it (light basemap)', () => {
    const edge = 7
    const out = marksRgba(coverageOf(edge, [[3, 3, 255, 0]]), edge, black, NO_SPREAD)
    expect(at(out, edge, 3, 3)).toEqual([0, 0, 0, 255])
    // One px away is inside the 1 px outline: white at 85 % opacity, straight alpha.
    expect(at(out, edge, 4, 3)).toEqual([255, 255, 255, 217])
    expect(at(out, edge, 3, 4)).toEqual([255, 255, 255, 217])
    // Two px away is outside it.
    expect(at(out, edge, 5, 3)[3]).toBe(0)
  })

  it('inverts the colours on the dark basemap: white mark, black outline', () => {
    const edge = 7
    const out = marksRgba(coverageOf(edge, [[3, 3, 255, 0]]), edge, dark, NO_SPREAD)
    expect(at(out, edge, 3, 3)).toEqual([255, 255, 255, 255])
    expect(at(out, edge, 4, 3)).toEqual([0, 0, 0, 217])
  })

  it('draws a red mark in red, with the same outline', () => {
    const edge = 7
    const out = marksRgba(coverageOf(edge, [[3, 3, 0, 255]]), edge, black, NO_SPREAD)
    expect(at(out, edge, 3, 3)).toEqual([255, 0, 0, 255])
    expect(at(out, edge, 4, 3)).toEqual([255, 255, 255, 217])
  })

  it('half coverage gives a partly opaque edge: ink (~0.66) over the outline, not a full mark', () => {
    const edge = 5
    const out = marksRgba(coverageOf(edge, [[2, 2, 128, 0]]), edge, black, NO_SPREAD)
    const [r, , , a] = at(out, edge, 2, 2)
    // The outline under the ink shows through the partial ink: opaque, but not pure black.
    expect(a).toBeGreaterThan(160)
    expect(a).toBeLessThan(250)
    expect(r).toBeGreaterThan(0)
  })

  it('spreads a thin stroke to the layout width', () => {
    const edge = 7
    const out = marksRgba(coverageOf(edge, [[3, 3, 255, 0]]), edge, black, { ...NO_SPREAD, spreadPx: 1 })
    // Spread 1 px: the neighbours are part of the ink, opaque black.
    expect(at(out, edge, 4, 3)).toEqual([0, 0, 0, 255])
    expect(at(out, edge, 3, 2)).toEqual([0, 0, 0, 255])
  })

  it('rejects a coverage buffer of the wrong size', () => {
    expect(() => marksRgba(new Uint8Array(10), 4, black, NO_SPREAD)).toThrow(/coverage/)
  })
})

describe('withoutDarkMarks', () => {
  it('makes dark opaque pixels transparent and keeps the rest', () => {
    const rgba = new Uint8ClampedArray([
      10, 10, 10, 255, // dark marking: cleared
      200, 100, 50, 255, // rain colour: kept
      20, 20, 20, 60, // dark but faint: kept (below the alpha test)
    ])
    const out = withoutDarkMarks(rgba)
    expect(Array.from(out.slice(0, 4))).toEqual([10, 10, 10, 0])
    expect(Array.from(out.slice(4, 8))).toEqual([200, 100, 50, 255])
    expect(Array.from(out.slice(8, 12))).toEqual([20, 20, 20, 60])
    // The input is not changed.
    expect(rgba[3]).toBe(255)
  })
})
