import { describe, it, expect } from 'vitest'
import {
  bilinearIndex,
  mosaicIndexEdge,
  MOSAIC_INDEX_EDGE,
  bsplineWeights,
  smoothEchoSample,
  smoothEchoSampleAt,
  SMOOTH_EDGE_THRESHOLD,
  MOSAIC_SMOOTH_CONTOURS,
  smoothContoursEnabled,
  echoEdgeAlpha,
  ECHO_EDGE_BAND,
  echoEdgeSample,
  echoSampleAt,
  roundPaletteIndex,
  DIMMED_STRENGTH,
  ECHO_ALPHA_MIN,
  MOSAIC_ALPHA,
  buildPaletteLut,
  createColourIndexer,
  createEchoClassifier,
  isEchoPixel,
  productHasAnnotations,
  shouldInvalidateLayers,
  splitFrameRgba,
  circleWeight,
  mosaicPaletteFor,
  mosaicPixel,
  paletteIndicesFromRgba,
  parseHexColour,
  stationStrength,
  stationWeight,
} from './radarMosaic'

// The reflectivity ramp from radarProducts.ts, weakest to strongest.
const REFLECTIVITY = [
  '#07fef6', '#0096ff', '#0002fe', '#01fe03', '#00c703',
  '#009902', '#fffe00', '#ffc801', '#ff7707', '#fb0103',
]

// The rain ramp from radarProducts.ts, containing white (#ffffff) at index 5.
const RAIN = [
  '#0000c7', '#0079ff', '#32c8ff', '#78ebff', '#ffffff', '#fff7c0',
  '#ffe500', '#ff7300', '#ff3f00', '#c80000', '#960000', '#6e0000',
]

describe('circleWeight', () => {
  it('is 1 at the centre and everywhere inside the circle, right up to the rim', () => {
    expect(circleWeight(0)).toBe(1)
    expect(circleWeight(0.5)).toBe(1)
    expect(circleWeight(0.999999)).toBe(1)
  })

  it('is 0 at and beyond the rim (hard edge, no falloff)', () => {
    expect(circleWeight(1)).toBe(0)
    expect(circleWeight(1.5)).toBe(0)
    expect(circleWeight(Number.NaN)).toBe(0)
  })
})

describe('stationStrength', () => {
  it('is 1 for an undimmed station and DIMMED_STRENGTH for a dimmed one', () => {
    expect(stationStrength(false)).toBe(1)
    expect(stationStrength(true)).toBe(DIMMED_STRENGTH)
    expect(DIMMED_STRENGTH).toBe(0.55)
  })
})

describe('stationWeight', () => {
  it('scales the circle weight by strength', () => {
    expect(stationWeight(0, 0, 100, false)).toBe(1)
    expect(stationWeight(0, 0, 100, true)).toBeCloseTo(DIMMED_STRENGTH, 6)
  })

  it('uses Euclidean distance, so diagonal offsets sit on the rim at the same radius as axis offsets', () => {
    const axis = stationWeight(90, 0, 100, false)
    const diag = stationWeight(90 / Math.SQRT2, 90 / Math.SQRT2, 100, false)
    expect(diag).toBeCloseTo(axis, 9)
  })

  it('is 0 outside the radius and for a non-positive radius', () => {
    expect(stationWeight(100, 0, 100, false)).toBe(0)
    expect(stationWeight(0, 0, 0, false)).toBe(0)
    expect(stationWeight(0, 0, -5, false)).toBe(0)
  })
})

describe('mosaicPixel (CPU reference of the shader rule)', () => {
  it('returns no echo when no station has an echo here', () => {
    expect(mosaicPixel([])).toEqual({ index: 0, alpha: 0 })
    expect(mosaicPixel([{ index: 0, weight: 1 }, { index: 5, weight: 0 }])).toEqual({ index: 0, alpha: 0 })
  })

  it('takes the strongest weighted echo, not the average: blue and yellow stay blue or yellow', () => {
    // A blue echo (index 3) overlapping a yellow one (index 7) at equal weight.
    const out = mosaicPixel([{ index: 3, weight: 1 }, { index: 7, weight: 1 }])
    expect(out.index).toBe(7)
    expect(out.alpha).toBeCloseTo(MOSAIC_ALPHA, 9)
  })

  it('lets a weak-but-fully-inside echo beat a strong one that is at its rim', () => {
    // Strong index 9 at weight 0.1 scores 0.9; index 4 at weight 1 scores 4.
    const out = mosaicPixel([{ index: 9, weight: 0.1 }, { index: 4, weight: 1 }])
    expect(out.index).toBe(4)
  })

  it('does not dilute a strong echo under overlap (max, not sum)', () => {
    const alone = mosaicPixel([{ index: 9, weight: 1 }])
    const overlapped = mosaicPixel([{ index: 9, weight: 1 }, { index: 2, weight: 1 }])
    expect(overlapped).toEqual(alone)
  })

  it('takes alpha from the strongest weight among echoes, scaled by MOSAIC_ALPHA', () => {
    // scores: 9*0.4 = 3.6 vs 2*0.8 = 1.6, so index 9 is the colour;
    // alpha is the max weight (0.8), not the winner's weight.
    const out = mosaicPixel([{ index: 9, weight: 0.4 }, { index: 2, weight: 0.8 }])
    expect(out.index).toBe(9)
    expect(out.alpha).toBeCloseTo(0.8 * MOSAIC_ALPHA, 9)
  })

  it('ignores stations with no echo at the pixel, even when they have full weight', () => {
    expect(mosaicPixel([{ index: 0, weight: 1 }, { index: 4, weight: 0.5 }])).toEqual({
      index: 4,
      alpha: 0.5 * MOSAIC_ALPHA,
    })
  })

  it('has no alpha step across a station rim that lies over another echo', () => {
    // Station A (index 9) rims out over station B (index 3, full weight).
    // Alpha stays at B's level as A's weight falls; only the colour can change.
    for (let i = 0; i <= 1000; i++) {
      const out = mosaicPixel([{ index: 9, weight: 1 - i / 1000 }, { index: 3, weight: 1 }])
      expect(out.alpha).toBeCloseTo(MOSAIC_ALPHA, 9)
    }
  })
})

describe('mosaicPaletteFor', () => {
  it('accepts valid reflectivity and rain palettes', () => {
    expect(mosaicPaletteFor(REFLECTIVITY)).toBe(REFLECTIVITY)
    expect(mosaicPaletteFor(RAIN)).toBe(RAIN)
  })

  it('refuses an empty or oversized palette', () => {
    expect(mosaicPaletteFor([])).toBeNull()
    const huge = Array.from({ length: 256 }, () => '#000000')
    expect(mosaicPaletteFor(huge)).toBeNull()
  })
})

describe('productHasAnnotations', () => {
  it('returns true for products carrying wind barbs or storm cell annotations', () => {
    expect(productHasAnnotations('CMAXHWIND')).toBe(true)
    expect(productHasAnnotations('CAPPI005HWIND')).toBe(true)
    expect(productHasAnnotations('CAPPI010HWIND')).toBe(true)
    expect(productHasAnnotations('CMAXSSA')).toBe(true)
  })

  it('returns false for plain reflectivity, cappi, rain, and forecast products', () => {
    expect(productHasAnnotations('CMAX')).toBe(false)
    expect(productHasAnnotations('CAPPI005')).toBe(false)
    expect(productHasAnnotations('CAPPI010')).toBe(false)
    expect(productHasAnnotations('SRI')).toBe(false)
    expect(productHasAnnotations('PAC01H')).toBe(false)
    expect(productHasAnnotations('PAC06H')).toBe(false)
    expect(productHasAnnotations('PAC12H')).toBe(false)
    expect(productHasAnnotations('PAC24H')).toBe(false)
    expect(productHasAnnotations('STEPS')).toBe(false)
    expect(productHasAnnotations('QPF')).toBe(false)
  })
})

describe('shouldInvalidateLayers', () => {
  it('returns true when palette changes', () => {
    expect(shouldInvalidateLayers(REFLECTIVITY, RAIN, false, false)).toBe(true)
    expect(shouldInvalidateLayers(null, REFLECTIVITY, false, false)).toBe(true)
  })

  it('returns true when annotation mode changes', () => {
    expect(shouldInvalidateLayers(REFLECTIVITY, REFLECTIVITY, false, true)).toBe(true)
    expect(shouldInvalidateLayers(REFLECTIVITY, REFLECTIVITY, true, false)).toBe(true)
  })

  it('returns false when both palette and annotation mode are unchanged', () => {
    expect(shouldInvalidateLayers(REFLECTIVITY, REFLECTIVITY, false, false)).toBe(false)
    expect(shouldInvalidateLayers(REFLECTIVITY, REFLECTIVITY, true, true)).toBe(false)
  })
})

describe('parseHexColour', () => {
  it('parses #rrggbb case-insensitively', () => {
    expect(parseHexColour('#07fef6')).toEqual([7, 254, 246])
    expect(parseHexColour('#FB0103')).toEqual([251, 1, 3])
  })

  it('rejects anything else', () => {
    expect(() => parseHexColour('#fff')).toThrow()
    expect(() => parseHexColour('rgb(0,0,0)')).toThrow()
  })
})

describe('buildPaletteLut', () => {
  it('puts palette[k] at texel k + 1 and leaves texel 0 transparent', () => {
    const lut = buildPaletteLut(REFLECTIVITY)
    expect(lut.length).toBe(256 * 4)
    expect([...lut.slice(0, 4)]).toEqual([0, 0, 0, 0])
    // palette[0] = #07fef6 at texel 1
    expect([...lut.slice(4, 8)]).toEqual([7, 254, 246, 255])
    // palette[9] = #fb0103 at texel 10
    const o = 10 * 4
    expect([...lut.slice(o, o + 4)]).toEqual([251, 1, 3, 255])
    // unused texels stay transparent
    expect(lut[11 * 4 + 3]).toBe(0)
  })
})

describe('createColourIndexer', () => {
  const index = createColourIndexer(REFLECTIVITY)

  it('maps each exact palette colour to its own index (palette position + 1)', () => {
    REFLECTIVITY.forEach((hex, k) => {
      const [r, g, b] = parseHexColour(hex)
      expect(index(r, g, b)).toBe(k + 1)
    })
  })

  it('maps a near colour to the nearest palette entry', () => {
    // The PNG has one stray pixel colour (201,0,2); it is nearest to #fb0103.
    expect(index(201, 0, 2)).toBe(REFLECTIVITY.indexOf('#fb0103') + 1)
    // A lossy-WebP colour a few steps off #0096ff.
    expect(index(3, 147, 252)).toBe(REFLECTIVITY.indexOf('#0096ff') + 1)
  })

  it('maps a colour that is far from everything to the nearest entry, never to 0', () => {
    expect(index(0, 0, 0)).toBeGreaterThan(0)
  })
})

describe('paletteIndicesFromRgba', () => {
  it('sets transparent and near-transparent pixels to 0 and indexes the rest', () => {
    const index = createColourIndexer(REFLECTIVITY)
    const red = parseHexColour('#fb0103')
    const blue = parseHexColour('#0002fe')
    const rgba = new Uint8ClampedArray([
      ...red, 255, // opaque red -> index 10
      ...blue, ECHO_ALPHA_MIN - 1, // mostly transparent -> 0
      ...blue, ECHO_ALPHA_MIN, // threshold -> index 3
      0, 0, 0, 0, // transparent -> 0
    ])
    expect([...paletteIndicesFromRgba(rgba, index)]).toEqual([
      REFLECTIVITY.indexOf('#fb0103') + 1,
      0,
      REFLECTIVITY.indexOf('#0002fe') + 1,
      0,
    ])
  })
})

describe('interpolated palette index', () => {
  // 2x2 index texture: rows are y, columns are x.
  const grid = [
    [0, 10],
    [20, 30],
  ]
  const texel = (x: number, y: number) => grid[y]![x]!

  it('returns the stored index exactly at texel centres', () => {
    expect(bilinearIndex(texel, 2, 2, 0.25, 0.25)).toBeCloseTo(0, 9)
    expect(bilinearIndex(texel, 2, 2, 0.75, 0.25)).toBeCloseTo(10, 9)
    expect(bilinearIndex(texel, 2, 2, 0.25, 0.75)).toBeCloseTo(20, 9)
    expect(bilinearIndex(texel, 2, 2, 0.75, 0.75)).toBeCloseTo(30, 9)
  })

  it('interpolates the index linearly between texels', () => {
    // Midway between 0 and 10 along x, on the top row.
    expect(bilinearIndex(texel, 2, 2, 0.5, 0.25)).toBeCloseTo(5, 9)
    // Centre of the four texels: the mean of 0, 10, 20, 30.
    expect(bilinearIndex(texel, 2, 2, 0.5, 0.5)).toBeCloseTo(15, 9)
  })

  it('clamps to the edge outside the texture', () => {
    expect(bilinearIndex(texel, 2, 2, 0, 0.25)).toBeCloseTo(0, 9)
    expect(bilinearIndex(texel, 2, 2, 1, 0.25)).toBeCloseTo(10, 9)
  })

  it('rounds half up and clamps to the palette index range', () => {
    expect(roundPaletteIndex(4.49)).toBe(4)
    expect(roundPaletteIndex(4.5)).toBe(5)
    expect(roundPaletteIndex(-0.3)).toBe(0)
    expect(roundPaletteIndex(Number.NaN)).toBe(0)
    expect(roundPaletteIndex(300)).toBe(255)
  })

  it('a no-echo tap never changes the colour: only echo taps are averaged', () => {
    // Taps 4, 0, 8, 8 at the centre of the footprint. The echo taps are 4, 8, 8.
    // Averaging all four would give 5 (and draw cyan-ish steps); echo taps only give 7.
    const s = echoEdgeSample([4, 0, 8, 8], 0.5, 0.5)
    expect(s.index).toBe(7)
    // Same colour whatever value the no-echo tap is paired with its weight.
    expect(echoEdgeSample([4, 0, 8, 8], 0.5, 0.5).index).toBe(s.index)
  })

  it('an all-no-echo neighbourhood gives zero alpha', () => {
    expect(echoEdgeSample([0, 0, 0, 0], 0.3, 0.7)).toEqual({ alpha: 0, index: 0 })
  })

  it('the alpha fades over the edge texel: presence bilinear, half at the midpoint', () => {
    // One echo tap (9) next to clear air, sampled midway: alpha 0.5, colour stays 9.
    expect(echoEdgeSample([9, 0, 0, 0], 0.5, 0)).toEqual({ alpha: 0.5, index: 9 })
    // Fully inside the echo: alpha 1.
    expect(echoEdgeSample([9, 9, 9, 9], 0.2, 0.8).alpha).toBeCloseTo(1, 9)
    // Fully in clear air next to the echo: alpha 0.
    expect(echoEdgeSample([9, 9, 0, 0], 0.5, 1)).toEqual({ alpha: 0, index: 0 })
  })

  it('the colour is always a whole palette index, rounded from the echo taps', () => {
    // Echo 1 (cyan) next to clear air: alpha fades, the colour is exactly 1, never a blend with 0.
    const s = echoEdgeSample([1, 0, 1, 0], 0.5, 0.5)
    expect(s.index).toBe(1)
    expect(Number.isInteger(s.index)).toBe(true)
    // Mixed echo steps: 3 and 9 at equal weight average to 6, a palette step.
    expect(echoEdgeSample([3, 9, 0, 0], 0.5, 0).index).toBe(6)
  })

  it('draws only palette entries and an alpha inside 0..1, for any taps', () => {
    for (let i = 0; i < 200; i++) {
      const taps = [0, 1, 2, 5, 9, 10].map(() => 0) as [number, number, number, number]
      for (let k = 0; k < 4; k++) taps[k] = Math.random() < 0.4 ? 0 : 1 + Math.floor(Math.random() * 9)
      const s = echoEdgeSample(taps, Math.random(), Math.random())
      expect(s.alpha).toBeGreaterThanOrEqual(0)
      expect(s.alpha).toBeLessThanOrEqual(1)
      expect(Number.isInteger(s.index)).toBe(true)
      expect(s.index === 0 || (s.index >= 1 && s.index <= 9)).toBe(true)
    }
  })

  it('the texel-based sample matches the tap-based one at texel centres', () => {
    const grid = [
      [0, 9],
      [9, 9],
    ]
    const texel = (x: number, y: number) => grid[y]![x]!
    // u=0.25 is the centre of texel 0: presence 0, so no echo.
    expect(echoSampleAt(texel, 2, 2, 0.25, 0.25)).toEqual({ alpha: 0, index: 0 })
    // u=0.75, v=0.75 is texel (1,1) which is echo 9 with all four taps in echo: alpha 1.
    expect(echoSampleAt(texel, 2, 2, 0.75, 0.75).alpha).toBeCloseTo(1, 9)
  })
})

describe('mosaicIndexEdge', () => {
  it('keeps the target edge when no cap is set', () => {
    expect(mosaicIndexEdge(1800, null)).toBe(1800)
  })

  it('caps the edge at the given size', () => {
    expect(mosaicIndexEdge(1800, 1024)).toBe(1024)
    expect(mosaicIndexEdge(4084, 1024)).toBe(1024)
  })

  it('never upsamples past the target edge', () => {
    expect(mosaicIndexEdge(512, 1024)).toBe(512)
  })

  it('returns a non-positive target unchanged', () => {
    expect(mosaicIndexEdge(0, 1024)).toBe(0)
  })

  it('defaults to a 2048 cap, so close-zoom frames keep their detail', () => {
    expect(MOSAIC_INDEX_EDGE).toBe(2048)
    expect(mosaicIndexEdge(1500)).toBe(1500)
    expect(mosaicIndexEdge(4084)).toBe(2048)
  })
})

describe('echo edge alpha (sharp threshold on presence)', () => {
  it('is 0 below the band and 1 above it', () => {
    expect(echoEdgeAlpha(0.4)).toBe(0)
    expect(echoEdgeAlpha(0)).toBe(0)
    expect(echoEdgeAlpha(0.6)).toBe(1)
    expect(echoEdgeAlpha(1)).toBe(1)
  })

  it('ramps across a band of 0.05 around 0.5, so the edge is one screen pixel wide, not one texel', () => {
    expect(ECHO_EDGE_BAND).toBe(0.025)
    expect(echoEdgeAlpha(0.5 - ECHO_EDGE_BAND)).toBeCloseTo(0, 9)
    expect(echoEdgeAlpha(0.5 + ECHO_EDGE_BAND)).toBeCloseTo(1, 9)
    expect(echoEdgeAlpha(0.5)).toBeCloseTo(0.5, 9)
    // Monotonic across the band.
    let prev = -1
    for (let p = 0.45; p <= 0.55; p += 0.001) {
      const a = echoEdgeAlpha(p)
      expect(a).toBeGreaterThanOrEqual(prev - 1e-12)
      prev = a
    }
  })

  it('a wider band is a blur: the same presence gives an intermediate alpha', () => {
    expect(echoEdgeAlpha(0.6, 0.25)).toBeLessThan(1)
    expect(echoEdgeAlpha(0.6, 0.25)).toBeGreaterThan(0)
  })

  it('the sample alpha follows the threshold, and the colour is unchanged by it', () => {
    // One echo tap at 9 next to clear air, sampled 0.2 across: presence 0.8, alpha 1.
    const near = echoEdgeSample([9, 0, 0, 0], 0.2, 0)
    expect(near.alpha).toBe(1)
    expect(near.index).toBe(9)
    // Sampled 0.9 across: presence 0.1, alpha 0, colour not used.
    expect(echoEdgeSample([9, 0, 0, 0], 0.9, 0).alpha).toBe(0)
    // Colour from echo taps only, whatever the alpha band is.
    expect(echoEdgeSample([4, 0, 8, 8], 0.5, 0.5).index).toBe(7)
  })
})

describe('isEchoPixel and createEchoClassifier', () => {
  const classifier = createEchoClassifier(REFLECTIVITY)
  const rainIndexer = createColourIndexer(RAIN)

  it('identifies exact palette colours as echo', () => {
    REFLECTIVITY.forEach((hex, i) => {
      const [r, g, b] = parseHexColour(hex)
      expect(isEchoPixel(r, g, b)).toBe(true)
      expect(classifier(r, g, b)).toBe(i + 1)
    })
  })

  it('accepts lossy compression noise on echo colours', () => {
    // Lossy red (201, 0, 2)
    expect(isEchoPixel(201, 0, 2)).toBe(true)
    expect(classifier(201, 0, 2)).toBe(10)
    // Lossy blue (3, 147, 252)
    expect(isEchoPixel(3, 147, 252)).toBe(true)
    expect(classifier(3, 147, 252)).toBe(2)
  })

  it('treats blended echo-to-echo boundary pixels as echo, never as annotations', () => {
    // Blended pixel between #0002fe (0, 2, 254) and #01fe03 (1, 254, 3):
    // Midpoint around (0, 128, 128) has chroma 128 >= 35 and max 128 >= 65.
    expect(isEchoPixel(0, 128, 128)).toBe(true)
    const idx = classifier(0, 128, 128)
    // Must map to nearest palette entry, NEVER 0 (annotation)
    expect(idx).toBeGreaterThan(0)
    expect(idx).toBe(createColourIndexer(REFLECTIVITY)(0, 128, 128))
  })

  it('rejects black and dark barbs as annotations', () => {
    // Pure black barb
    expect(isEchoPixel(0, 0, 0)).toBe(false)
    expect(classifier(0, 0, 0)).toBe(0)
    // Near-black barb stem/flags
    expect(isEchoPixel(30, 30, 30)).toBe(false)
    expect(classifier(30, 30, 30)).toBe(0)
    expect(isEchoPixel(60, 60, 60)).toBe(false)
    expect(classifier(60, 60, 60)).toBe(0)
    // Anti-aliased barb edge (darkened pixel over echo)
    expect(isEchoPixel(0, 50, 1)).toBe(false)
    expect(classifier(0, 50, 1)).toBe(0)
  })

  it('rejects neutral grey and white labels as annotations for annotated products', () => {
    // White text
    expect(isEchoPixel(255, 255, 255)).toBe(false)
    expect(classifier(255, 255, 255)).toBe(0)
    // Mid-grey
    expect(isEchoPixel(128, 128, 128)).toBe(false)
    expect(classifier(128, 128, 128)).toBe(0)
  })

  it('classifies white as ECHO when annotations are off (rain palette)', () => {
    // In rain products (SRI, PAC*, QPF), annotations are OFF and indexer is used directly.
    // White #ffffff is palette index 5, and must be indexed as echo.
    expect(rainIndexer(255, 255, 255)).toBe(5)
  })

  it('handles red marker as strongest echo (palette red #fb0103)', () => {
    // Exact red echo #fb0103 is classified as echo index 10
    expect(classifier(251, 1, 3)).toBe(10)
    // Pure red marker (255, 0, 0) is closest to #fb0103 -> index 10 (rank max, wins overlap)
    expect(classifier(255, 0, 0)).toBe(10)
  })
})

describe('splitFrameRgba', () => {
  const classifier = createEchoClassifier(REFLECTIVITY)
  const red = parseHexColour('#fb0103')
  const blue = parseHexColour('#0002fe')

  it('separates echo pixels from annotations and clear air', () => {
    const rgba = new Uint8ClampedArray([
      // Pixel 0: Opaque red echo (#fb0103)
      ...red, 255,
      // Pixel 1: Black wind barb (0, 0, 0)
      0, 0, 0, 255,
      // Pixel 2: Blue echo (#0002fe)
      ...blue, 255,
      // Pixel 3: White label (255, 255, 255)
      255, 255, 255, 255,
      // Pixel 4: Anti-aliased dark edge (40, 40, 40)
      40, 40, 40, 255,
      // Pixel 5: Semi-transparent white label (premultiplied storage check)
      255, 255, 255, 128,
      // Pixel 6: Clear air / transparent
      0, 0, 0, 0,
      // Pixel 7: Near-transparent echo (alpha < 128)
      ...red, 100,
    ])

    const { echoIndices, annotationRgba, hasAnnotations } = splitFrameRgba(rgba, classifier)

    expect(hasAnnotations).toBe(true)

    // Echo indices: only true echoes get index > 0
    expect(echoIndices[0]).toBe(10) // red echo
    expect(echoIndices[1]).toBe(0)  // black barb -> 0
    expect(echoIndices[2]).toBe(3)  // blue echo
    expect(echoIndices[3]).toBe(0)  // white label -> 0
    expect(echoIndices[4]).toBe(0)  // dark edge -> 0
    expect(echoIndices[5]).toBe(0)  // semi-transparent label -> 0
    expect(echoIndices[6]).toBe(0)  // clear air -> 0
    expect(echoIndices[7]).toBe(0)  // low alpha -> 0

    // Annotation RGBA: non-echo annotations keep premultiplied RGBA
    expect([...annotationRgba.slice(0, 4)]).toEqual([0, 0, 0, 0]) // echo has no annotation
    expect([...annotationRgba.slice(4, 8)]).toEqual([0, 0, 0, 255]) // black barb kept
    expect([...annotationRgba.slice(8, 12)]).toEqual([0, 0, 0, 0]) // blue echo has no annotation
    expect([...annotationRgba.slice(12, 16)]).toEqual([255, 255, 255, 255]) // white label kept
    expect([...annotationRgba.slice(16, 20)]).toEqual([40, 40, 40, 255]) // dark edge kept
    // Semi-transparent white (255 * 128/255 = 128 premultiplied rgb, alpha 128)
    expect([...annotationRgba.slice(20, 24)]).toEqual([128, 128, 128, 128])
    expect([...annotationRgba.slice(24, 28)]).toEqual([0, 0, 0, 0]) // clear air
    expect([...annotationRgba.slice(28, 32)]).toEqual([0, 0, 0, 0]) // low alpha
  })

  it('reports hasAnnotations false when frame has only echo and clear air', () => {
    const rgba = new Uint8ClampedArray([
      ...red, 255,
      ...blue, 255,
      0, 0, 0, 0,
    ])
    const { hasAnnotations } = splitFrameRgba(rgba, classifier)
    expect(hasAnnotations).toBe(false)
  })
})

describe('mosaicPixel overlap and annotation rules', () => {
  it('overlap of blue over red gives red (palette-rank max), not magenta', () => {
    // Station A: blue echo (index 3, weight 1.0)
    // Station B: red echo (index 10, weight 1.0)
    const out = mosaicPixel([
      { index: 3, weight: 1.0 },
      { index: 10, weight: 1.0 },
    ])
    expect(out.index).toBe(10) // red wins rank max
    expect(out.alpha).toBeCloseTo(MOSAIC_ALPHA, 9) // 0.90
  })

  it('overlap alpha is 0.9, not 0.99 (no alpha stacking across overlapping stations)', () => {
    const out = mosaicPixel([
      { index: 5, weight: 1.0 },
      { index: 6, weight: 1.0 },
    ])
    expect(out.alpha).toBeCloseTo(MOSAIC_ALPHA, 9) // exactly 0.9
    expect(out.alpha).not.toBeCloseTo(0.99, 2)
  })

  it('barb pixel survives an overlapping echo', () => {
    // Station A: black wind barb annotation [0, 0, 0, 255] with no echo (index 0)
    // Station B: strong red echo (index 10, weight 1.0) with no annotation
    const out = mosaicPixel([
      { index: 0, weight: 1.0, annotation: [0, 0, 0, 255] },
      { index: 10, weight: 1.0 },
    ])
    // Echo underneath is red (index 10)
    expect(out.index).toBe(10)
    // Output alpha is opaque (1.0) because the barb is opaque
    expect(out.alpha).toBeCloseTo(1.0, 9)
    // Composite annotation is present and has black barb
    expect(out.annotation).toBeDefined()
    expect(out.annotation![3]).toBeCloseTo(1.0, 9)
    expect(out.annotation![0]).toBeCloseTo(0, 9)
    expect(out.annotation![1]).toBeCloseTo(0, 9)
    expect(out.annotation![2]).toBeCloseTo(0, 9)
  })

  it('composites multiple overlapping annotations source-over', () => {
    // Station A: semi-transparent barb [0, 0, 0, 128]
    // Station B: red marker [255, 0, 0, 255]
    const out = mosaicPixel([
      { index: 0, weight: 1.0, annotation: [0, 0, 0, 128] },
      { index: 0, weight: 1.0, annotation: [255, 0, 0, 255] },
    ])
    expect(out.annotation).toBeDefined()
    // First station's annotation takes precedence / blends over second
    expect(out.alpha).toBeGreaterThan(0.5)
  })

  it('dims annotations when station is dimmed', () => {
    const out = mosaicPixel([
      { index: 0, weight: DIMMED_STRENGTH, annotation: [0, 0, 0, 255] },
    ])
    expect(out.annotation).toBeDefined()
    expect(out.alpha).toBeCloseTo(DIMMED_STRENGTH, 6)
    expect(out.annotation![3]).toBeCloseTo(DIMMED_STRENGTH, 6)
  })
})

describe('bsplineWeights', () => {
  it('are non-negative and sum to 1 for any fraction', () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const w = bsplineWeights(t)
      expect(w.every(x => x >= 0)).toBe(true)
      expect(w[0] + w[1] + w[2] + w[3]).toBeCloseTo(1, 12)
    }
  })

  it('is the symmetric 1/6, 4/6, 1/6 kernel at t = 0', () => {
    const w = bsplineWeights(0)
    expect(w[0]).toBeCloseTo(1 / 6, 12)
    expect(w[1]).toBeCloseTo(4 / 6, 12)
    expect(w[2]).toBeCloseTo(1 / 6, 12)
    expect(w[3]).toBeCloseTo(0, 12)
  })
})

describe('smoothEchoSample (cubic B-spline over a 4x4 footprint)', () => {
  const grid = (f: (x: number, y: number) => number) =>
    Array.from({ length: 16 }, (_, k) => f(k % 4, Math.floor(k / 4)))

  it('is clear air over an all-zero footprint', () => {
    expect(smoothEchoSample(grid(() => 0), 0.5, 0.5)).toEqual({ alpha: 0, index: 0 })
  })

  it('keeps a uniform echo opaque and exactly its own colour', () => {
    const s = smoothEchoSample(grid(() => 7), 0.3, 0.8)
    expect(s.alpha).toBeCloseTo(1, 9)
    expect(s.index).toBe(7)
  })

  it('never lets no-echo texels pull the colour toward zero at an edge', () => {
    // left half clear, right half echo 5; sample near the edge, still inside the echo
    const s = smoothEchoSample(grid(x => (x >= 2 ? 5 : 0)), 0.6, 0.5)
    expect(s.alpha).toBeGreaterThan(0)
    expect(s.index).toBe(5)
  })

  it('crosses from transparent to opaque across a straight edge, monotonically', () => {
    const taps = grid(x => (x >= 2 ? 5 : 0))
    let prev = -1
    for (let fx = 0; fx <= 1; fx += 0.1) {
      const a = smoothEchoSample(taps, fx, 0.5).alpha
      expect(a).toBeGreaterThanOrEqual(prev - 1e-9)
      prev = a
    }
    expect(smoothEchoSample(taps, 0, 0.5).alpha).toBeLessThan(0.5)
    expect(smoothEchoSample(taps, 1, 0.5).alpha).toBeGreaterThan(0.5)
  })

  it('keeps a single isolated echo texel visible at its centre', () => {
    // only texel (1,1) has echo; the sample point sits on its centre (fx = fy = 0)
    const taps = grid((x, y) => (x === 1 && y === 1 ? 4 : 0))
    const s = smoothEchoSample(taps, 0, 0)
    expect(s.alpha).toBeGreaterThan(0.5)
    expect(s.index).toBe(4)
  })

  it('moves the 0.5 contour by under a texel from the hard edge', () => {
    expect(SMOOTH_EDGE_THRESHOLD).toBeLessThan(0.5)
    expect(SMOOTH_EDGE_THRESHOLD).toBeGreaterThan(0.3)
  })
})

describe('smoothEchoSampleAt', () => {
  it('matches the 4x4 footprint around the texel the point falls in', () => {
    const w = 6
    const h = 6
    const texel = (x: number, y: number) => (x >= 3 ? 8 : 0) + 0 * y
    const s = smoothEchoSampleAt(texel, w, h, 0.9, 0.5)
    expect(s.alpha).toBeGreaterThan(0.9)
    expect(s.index).toBe(8)
    expect(smoothEchoSampleAt(texel, w, h, 0.1, 0.5).alpha).toBe(0)
  })

  it('clamps at the texture edge instead of reading outside', () => {
    const texel = () => 3
    const s = smoothEchoSampleAt(texel, 4, 4, 0.0, 0.0)
    expect(s.alpha).toBeCloseTo(1, 9)
    expect(s.index).toBe(3)
  })
})

describe('smoothContoursEnabled', () => {
  it('ships with smoothed contours on', () => {
    expect(MOSAIC_SMOOTH_CONTOURS).toBe(true)
    expect(smoothContoursEnabled('')).toBe(true)
  })

  it('lets ?contours= override the default either way', () => {
    expect(smoothContoursEnabled('?contours=bilinear')).toBe(false)
    expect(smoothContoursEnabled('?x=1&contours=bilinear')).toBe(false)
    expect(smoothContoursEnabled('?contours=smooth', false)).toBe(true)
  })

  it('ignores unknown values and uses the fallback', () => {
    expect(smoothContoursEnabled('?contours=nope')).toBe(true)
    expect(smoothContoursEnabled('?contours=nope', false)).toBe(false)
  })
})
