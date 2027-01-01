import { describe, it, expect } from 'vitest'
import {
  markingCoverage,
  markingCoverageByColour,
  markingInk,
  paletteIndicesWithoutDark,
  COVERAGE_MIN,
  MARK_MIN_WIDTH_CSS,
  MARK_OUTLINE_CSS,
  MARK_SOURCE_WIDTH_PX,
  SOURCE_EDGE_PX,
  markGeometry,
  INK_BLACK_ON_DARK,
  INK_BLACK_ON_LIGHT,
  HALO_ON_DARK,
  HALO_ON_LIGHT,
} from './radarAnnotations'
import { createColourIndexer } from './radarMosaic'

/** One RGBA pixel as the 4 bytes of a buffer. */
const px = (r: number, g: number, b: number, a = 255) => [r, g, b, a]

function buf(...pixels: number[][]): Uint8ClampedArray {
  return new Uint8ClampedArray(pixels.flat())
}

/** A rain colour blended with `alpha` of black, opaque: what a black antialiased barb looks like. */
function blackOver(rgb: number[], alpha: number): number[] {
  return px(...(rgb.map(v => Math.round(v * (1 - alpha))) as [number, number, number]))
}

describe('markingCoverage', () => {
  it('is zero everywhere when the two images are identical', () => {
    const img = buf(px(10, 200, 30), px(0, 0, 0, 0), px(255, 0, 0))
    const cov = markingCoverage(img, img.slice())
    expect(Array.from(cov)).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('finds a fully opaque black marking over rain', () => {
    const rain = buf(px(0, 200, 0))
    const ann = buf(px(0, 0, 0))
    const cov = markingCoverage(rain, ann)
    expect(cov[0]).toBe(255)
    expect(cov[1]).toBe(0)
  })

  it('recovers a half-covered black line as coverage 0.5, not a grey echo', () => {
    const rain = buf(px(0, 200, 0))
    const ann = buf(blackOver([0, 200, 0], 0.5))
    const cov = markingCoverage(rain, ann)
    expect(cov[0]! / 255).toBeCloseTo(0.5, 1)
    expect(cov[1]).toBe(0)
  })

  it('finds red markings on the G channel', () => {
    const rain = buf(px(0, 0, 200))
    const ann = buf(px(255, 0, 0))
    const cov = markingCoverage(rain, ann)
    expect(cov[0]).toBe(0)
    expect(cov[1]).toBe(255)
  })

  it('treats fully transparent pixels as equal whatever their colour', () => {
    const rain = buf(px(0, 0, 0, 0))
    const ann = buf(px(123, 45, 67, 0))
    expect(Array.from(markingCoverage(rain, ann))).toEqual([0, 0])
  })

  it('drops coverage below the threshold', () => {
    const rain = buf(px(0, 200, 0))
    const faint = Math.round(255 * (COVERAGE_MIN / 2))
    const ann = buf(blackOver([0, 200, 0], faint / 255))
    expect(markingCoverage(rain, ann)[0]).toBe(0)
  })

  it('works on a mix of pixels and keeps the layout of one pair of bytes per pixel', () => {
    const rain = buf(px(0, 200, 0), px(0, 200, 0), px(0, 0, 200))
    const ann = buf(px(0, 0, 0), px(0, 200, 0), px(255, 0, 0))
    const cov = markingCoverage(rain, ann)
    expect(cov.length).toBe(6)
    expect(Array.from(cov)).toEqual([255, 0, 0, 0, 0, 255])
  })

  it('rejects images of different sizes', () => {
    expect(() => markingCoverage(buf(px(0, 0, 0)), buf(px(0, 0, 0), px(0, 0, 0)))).toThrow()
  })
})

describe('markingCoverageByColour', () => {
  it('marks opaque dark pixels only', () => {
    const img = buf(px(0, 0, 0), px(60, 10, 10), px(200, 200, 200), px(0, 0, 0, 40))
    expect(Array.from(markingCoverageByColour(img))).toEqual([255, 0, 255, 0, 0, 0, 0, 0])
  })
})

describe('paletteIndicesWithoutDark', () => {
  it('leaves dark marking pixels as no echo and indexes the rest', () => {
    const indexer = createColourIndexer(['#ff0000', '#00ff00'])
    const img = buf(px(0, 0, 0), px(250, 5, 5), px(0, 0, 0, 0))
    expect(Array.from(paletteIndicesWithoutDark(img, indexer))).toEqual([0, 1, 0])
  })
})

describe('markingInk', () => {
  it('draws black markings white on the dark basemap and black on the light one', () => {
    expect(markingInk(true).black).toBe(INK_BLACK_ON_DARK)
    expect(markingInk(false).black).toBe(INK_BLACK_ON_LIGHT)
  })

  it('puts the outline in the contrast colour of the basemap', () => {
    expect(markingInk(true).halo).toBe(HALO_ON_DARK)
    expect(markingInk(false).halo).toBe(HALO_ON_LIGHT)
  })

  it('keeps the red numbers red on both basemaps', () => {
    expect(markingInk(true).red).toEqual([1, 0, 0])
    expect(markingInk(false).red).toEqual([1, 0, 0])
  })
})

describe('markGeometry', () => {
  it('spreads a stroke thinner than the minimum on screen, so it stays visible at zoom 6', () => {
    // Frame 100 device px across: the 6 px stroke is 0.147 px, under the 1.25 px minimum.
    const g = markGeometry(50, 100, 1)
    expect(g.spreadPx).toBeCloseTo((MARK_MIN_WIDTH_CSS - (MARK_SOURCE_WIDTH_PX * 100) / SOURCE_EDGE_PX) / 2, 6)
    expect(g.spreadPx).toBeGreaterThan(0.5)
    expect(g.haloPx).toBeCloseTo(MARK_MIN_WIDTH_CSS / 2 + MARK_OUTLINE_CSS, 6)
  })

  it('does not spread when the true width is already the minimum or more (close zoom)', () => {
    const g = markGeometry(800, 1024, 1)
    expect(g.spreadPx).toBe(0)
    const trueWidth = (MARK_SOURCE_WIDTH_PX * 1600) / SOURCE_EDGE_PX
    expect(g.haloPx).toBeCloseTo(trueWidth / 2 + MARK_OUTLINE_CSS, 6)
  })

  it('scales the minimum and the outline with the device pixel ratio', () => {
    const one = markGeometry(50, 100, 1)
    const two = markGeometry(50, 100, 2)
    expect(two.spreadPx).toBeGreaterThan(one.spreadPx)
    expect(two.haloPx).toBeCloseTo(MARK_MIN_WIDTH_CSS + MARK_OUTLINE_CSS * 2, 6)
  })

  it('boosts coverage only when a texel is smaller than the stroke in source pixels', () => {
    // 4084 / 100 = 40.8 source px per texel, stroke 6 px: gain 6.8.
    expect(markGeometry(50, 100, 1).gain).toBeCloseTo((SOURCE_EDGE_PX / 100) / MARK_SOURCE_WIDTH_PX, 6)
    // 4084 / 1024 = 4 source px per texel, under the stroke: no boost.
    expect(markGeometry(800, 1024, 1).gain).toBe(1)
  })

  it('samples with the cubic B-spline only when texels are bigger than a device px', () => {
    expect(markGeometry(50, 100, 1).cubic).toBe(false) // diameter 100 over edge 100: one px per texel
    expect(markGeometry(800, 1024, 1).cubic).toBe(true) // diameter 1600 over edge 1024: magnified
    expect(markGeometry(300, 1024, 1).cubic).toBe(false) // diameter 600 over edge 1024: minified
  })
})

describe('markingCoverage with red left out', () => {
  it('leaves red pixels out of the coverage when red is off, and keeps black', () => {
    const rain = new Uint8Array([0, 160, 0, 255, 0, 160, 0, 255])
    const annotated = new Uint8Array([255, 0, 0, 255, 0, 0, 0, 255])
    const withRed = markingCoverage(rain, annotated)
    expect(withRed[1]).toBeGreaterThan(0)
    const noRed = markingCoverage(rain, annotated, { red: false })
    expect(noRed[1]).toBe(0)
    // Pixel 1 is a black marking over green: its black coverage (index 2) stays.
    expect(noRed[2]).toBeGreaterThan(0)
  })
})
