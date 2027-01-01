import { describe, expect, it } from 'vitest'
import {
  buildLabelAtlas,
  findStormNumbers,
  labelInk,
  placeStormNumbers,
  type LabelDisc,
  type StormNumber,
} from './radarStormNumbers'

const W = 60
const H = 60

/** An opaque green background with the given rectangles painted in (r,g,b,a). */
function canvas(rects: Array<{ x: number, y: number, w: number, h: number, c?: [number, number, number, number] }>): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4)
  for (let p = 0; p < W * H; p++) {
    px[p * 4] = 0
    px[p * 4 + 1] = 160
    px[p * 4 + 2] = 0
    px[p * 4 + 3] = 255
  }
  for (const r of rects) {
    const c = r.c ?? [255, 0, 0, 255]
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const o = (y * W + x) * 4
        px[o] = c[0]
        px[o + 1] = c[1]
        px[o + 2] = c[2]
        px[o + 3] = c[3]
      }
    }
  }
  return px
}

describe('findStormNumbers', () => {
  it('finds nothing without exact red', () => {
    expect(findStormNumbers(canvas([]), W, H)).toEqual([])
  })

  it('ignores near-red rain colours (#fb0103) and transparent red', () => {
    const img = canvas([
      { x: 10, y: 10, w: 3, h: 8, c: [251, 1, 3, 255] },
      { x: 30, y: 10, w: 3, h: 8, c: [255, 0, 0, 0] },
    ])
    expect(findStormNumbers(img, W, H)).toEqual([])
  })

  it('finds one number with its centre as a fraction of the image', () => {
    const [n] = findStormNumbers(canvas([{ x: 20, y: 30, w: 3, h: 8 }]), W, H)
    expect(n).toBeDefined()
    expect(n!.glyphW).toBe(3)
    expect(n!.glyphH).toBe(8)
    expect(n!.edge).toBe(H)
    expect(n!.cx).toBeCloseTo((20 + 1.5) / W, 6)
    expect(n!.cy).toBeCloseTo((30 + 4) / H, 6)
    expect(n!.w).toBe(3 + 2)
    expect(n!.h).toBe(8 + 2)
    expect(n!.coverage.length).toBe(n!.w * n!.h)
  })

  it('joins the digits of one number when they are a few px apart', () => {
    const found = findStormNumbers(canvas([
      { x: 10, y: 20, w: 3, h: 8 },
      { x: 16, y: 20, w: 3, h: 8 }, // gap of 3 px
    ]), W, H)
    expect(found).toHaveLength(1)
    expect(found[0]!.glyphW).toBe(9)
  })

  it('keeps cells apart when their numbers are further apart', () => {
    const found = findStormNumbers(canvas([
      { x: 40, y: 40, w: 3, h: 8 },
      { x: 5, y: 5, w: 3, h: 8 },
    ]), W, H)
    expect(found).toHaveLength(2)
    // List order is reading order: the top one first.
    expect(found.map(n => n.order)).toEqual([0, 1])
    expect(found[0]!.cy).toBeLessThan(found[1]!.cy)
  })

  it('rejects specks below the minimum core size', () => {
    expect(findStormNumbers(canvas([{ x: 10, y: 10, w: 2, h: 2 }]), W, H)).toEqual([])
  })

  it('rejects groups taller than the maximum glyph height', () => {
    const tall = canvas([{ x: 1, y: 0, w: 3, h: 50 }])
    expect(findStormNumbers(tall, W, H)).toEqual([])
  })

  it('keeps the antialiased red-ish fringe as partial ink, one byte per cell', () => {
    // A 3x8 core with one antialiased neighbour on its right (red-ish, green 100).
    const img = canvas([
      { x: 20, y: 30, w: 3, h: 8 },
      { x: 23, y: 33, w: 1, h: 1, c: [255, 100, 0, 255] },
    ])
    const [n] = findStormNumbers(img, W, H)!
    expect(n!.coverage.length).toBe(n!.w * n!.h)
    // Crop origin is (19, 29) with a margin of 1: the first core pixel is at crop (1, 1).
    expect(n!.coverage[1 * n!.w + 1]).toBe(255)
    expect(n!.coverage[0]).toBe(0)
    // The red-ish neighbour at image (23, 33) is crop (23-19, 33-29) = (4, 4).
    expect(n!.coverage[4 * n!.w + 4]).toBe(155)
  })

  it('does not count yellow or orange edges as ink', () => {
    const img = canvas([
      { x: 20, y: 30, w: 3, h: 8 },
      { x: 23, y: 33, w: 1, h: 1, c: [255, 200, 0, 255] },
    ])
    const [n] = findStormNumbers(img, W, H)!
    expect(n!.coverage[5 * n!.w + 5]).toBe(0)
  })
})

describe('labelInk', () => {
  it('is 0 below the ink edge, 1 above it, and smooth between', () => {
    expect(labelInk(0)).toBe(0)
    expect(labelInk(0.1 * 255)).toBe(0)
    expect(labelInk(255)).toBe(1)
    expect(labelInk(0.45 * 255)).toBeCloseTo(1, 6)
    const mid = labelInk(0.325 * 255)
    expect(mid).toBeGreaterThan(0)
    expect(mid).toBeLessThan(1)
  })
})

function numberAt(cx: number, cy: number, edge: number, w: number, h: number, glyphH: number): StormNumber {
  return {
    cx, cy, edge, glyphW: glyphH / 2, glyphH, w, h, order: 0,
    coverage: new Uint8Array(w * h),
  }
}

describe('placeStormNumbers', () => {
  const disc = (numbers: StormNumber[], extra: Partial<LabelDisc> = {}): LabelDisc => ({
    cx: 200, cy: 200, radius: 100, numbers, ...extra,
  })

  it('centres a number on its place in the disc', () => {
    const n = numberAt(0.5, 0.5, 4084, 8, 12, 8)
    const [p] = placeStormNumbers([disc([n])], { minHeightPx: 0, padPx: 0 })
    expect(p!.x + p!.w / 2).toBeCloseTo(200)
    expect(p!.y + p!.h / 2).toBeCloseTo(200)
  })

  it('draws the glyph at least minHeightPx tall, and at its true size when that is larger', () => {
    // Glyph 8 src px in a 4084 image on a 200 px disc: true ~0.4 px, so the minimum wins.
    const small = placeStormNumbers([disc([numberAt(0.5, 0.5, 4084, 8, 12, 8)])], { minHeightPx: 12, padPx: 0 })[0]!
    expect(small.h).toBeCloseTo(12, 6)
    // A 4084 px glyph of 800 px on a 200 px disc: true size wins.
    const big = placeStormNumbers([disc([numberAt(0.5, 0.5, 100, 8, 12, 8)])], { minHeightPx: 12, padPx: 0 })[0]!
    expect(big.h).toBeCloseTo(8 * (200 / 100), 6)
  })

  it('makes the plate the digits plus the padding on each side', () => {
    const p = placeStormNumbers([disc([numberAt(0.5, 0.5, 4084, 8, 12, 8)])], { minHeightPx: 14, padPx: 3 })[0]!
    expect(p.h).toBeCloseTo(14 + 6, 6)
    // The helper's glyph is 4 px wide (half its 8 px height).
    expect(p.w).toBeCloseTo(4 * (14 / 8) + 6, 6)
    // The digit crop is centred on the plate.
    expect(p.cw).toBeCloseTo(8 * (14 / 8), 6)
    expect(p.x + p.w / 2).toBeCloseTo(200)
  })

  it('keeps the plates apart: a number is skipped when its plate would touch another', () => {
    const a = numberAt(0.5, 0.5, 4084, 8, 12, 8)
    const b = numberAt(0.5, 0.5 + 16 / 2000, 4084, 8, 12, 8)
    // Two digit heights apart at 2000 px diameter: the 14 px plates with 3 px pad overlap.
    const placed = placeStormNumbers([disc([a, b], { radius: 1000 })], { minHeightPx: 14, padPx: 3 })
    expect(placed.map(p => p.number)).toEqual([a])
  })

  it('skips a number that would overlap one already placed, in list order', () => {
    const a = numberAt(0.5, 0.5, 4084, 8, 12, 8)
    const b = numberAt(0.5, 0.5, 4084, 8, 12, 8)
    const placed = placeStormNumbers([disc([a, b])], { minHeightPx: 12, padPx: 0 })
    expect(placed.map(p => p.number)).toEqual([a])
  })

  it('places numbers that do not collide when zoomed in', () => {
    const a = numberAt(0.2, 0.5, 4084, 8, 12, 8)
    const b = numberAt(0.8, 0.5, 4084, 8, 12, 8)
    // At this size the two are 120 px apart: both fit.
    const placed = placeStormNumbers([disc([a, b], { radius: 500 })], { minHeightPx: 12, padPx: 0 })
    expect(placed).toHaveLength(2)
  })

  it('skips a number whose centre is outside its disc', () => {
    const outside = numberAt(0.0, 0.0, 4084, 8, 12, 8)
    expect(placeStormNumbers([disc([outside])], { minHeightPx: 12, padPx: 0 })).toEqual([])
  })

  it('skips discs with no radius', () => {
    expect(placeStormNumbers([disc([numberAt(0.5, 0.5, 4084, 8, 12, 8)], { radius: 0 })], { minHeightPx: 12, padPx: 0 })).toEqual([])
  })
})

describe('buildLabelAtlas', () => {
  it('packs every crop at its rectangle, without overlap, and copies its bytes', () => {
    const a = numberAt(0, 0, 60, 7, 12, 8)
    const b = numberAt(0, 0, 60, 9, 14, 8)
    a.coverage.fill(7)
    b.coverage.fill(9)
    const atlas = buildLabelAtlas([a, b])
    const ra = atlas.rects.get(a)!
    const rb = atlas.rects.get(b)!
    expect(ra.x + ra.w <= rb.x || rb.x + rb.w <= ra.x || ra.y + ra.h <= rb.y || rb.y + rb.h <= ra.y).toBe(true)
    expect(atlas.width).toBe(512)
    expect(atlas.height & (atlas.height - 1)).toBe(0)
    const at = (x: number, y: number) => atlas.data[y * atlas.width + x]
    expect(at(ra.x, ra.y)).toBe(7)
    expect(at(rb.x, rb.y)).toBe(9)
    expect(at(rb.x + rb.w - 1, rb.y + rb.h - 1)).toBe(9)
  })
})
