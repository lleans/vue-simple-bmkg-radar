// Markings on the combined radar products (wind barbs, storm-cell outlines and
// numbers) as their own layer, pure data only: no DOM, no GL.
//
// The combined image is the plain product's rain with the markings drawn over
// it. Where the two differ is the marking. Each pixel is compared in
// premultiplied RGBA, and the marking's colour and coverage are recovered by
// projecting the difference onto the segment from the rain colour to the marking
// colour. That keeps antialiased and resampled line edges: a half-covered black
// line gives coverage 0.5, not a dark grey echo.

import { ECHO_ALPHA_MIN, type ColourIndexer } from './radarMosaic'

/** Coverage below this is no marking (the resampling noise and faint antialiasing). */
export const COVERAGE_MIN = 0.12

/** Edge, in px, of every combined frame as the bucket stores it (4084 x 4084). */
export const SOURCE_EDGE_PX = 4084
/** True width of a barb or outline stroke in the source image, in source px. */
export const MARK_SOURCE_WIDTH_PX = 6
/** Thinnest a marking is drawn on screen, CSS px, so it stays visible at zoom 6. */
export const MARK_MIN_WIDTH_CSS = 1.25
/** Outline width drawn outside a marking, CSS px. */
export const MARK_OUTLINE_CSS = 1
/**
 * Coverage to ink, smoothstep from, to. Centred on 0.5, the true edge of a
 * stroke, so the drawn width is the source width. The outline uses the same edge.
 */
export const MARK_INK_EDGE: readonly [number, number] = [0.35, 0.6]
/**
 * Red numbers are only a few source px across, so one texel sees part of a
 * number and its coverage peaks low. They get a gain and a lower edge of their
 * own, so the numbers stay readable at zoom 9.
 */
export const MARK_RED_GAIN = 2
export const MARK_RED_INK_EDGE: readonly [number, number] = [0.2, 0.5]
/** Outline opacity under the ink. */
export const MARK_HALO_OPACITY = 0.85

/** How one station's markings are drawn: distances in device px, gain on coverage. */
export interface MarkGeometry {
  /** Spread of the marking on each side, device px. 0 when the true width is already the minimum. */
  spreadPx: number
  /** Radius of the outline search, device px: half the drawn width plus the outline. */
  haloPx: number
  /** Coverage multiplier: a stroke thinner than one texel reaches full ink. 1 when texels are not coarser than the stroke. */
  gain: number
  /** True when texels are bigger than a device px: sample with the cubic B-spline. */
  cubic: boolean
}

/**
 * Geometry of one station's markings. `radiusPx` is the frame radius in device
 * px, `edge` the marking texture edge, `scale` the device px per CSS px.
 * The true width on screen is MARK_SOURCE_WIDTH_PX * diameter / SOURCE_EDGE_PX.
 */
export function markGeometry(radiusPx: number, edge: number, scale: number): MarkGeometry {
  const diameter = 2 * radiusPx
  const trueWidth = (MARK_SOURCE_WIDTH_PX * diameter) / SOURCE_EDGE_PX
  const minWidth = MARK_MIN_WIDTH_CSS * scale
  const width = Math.max(trueWidth, minWidth)
  const spreadPx = Math.max(0, minWidth - trueWidth) / 2
  const haloPx = width / 2 + MARK_OUTLINE_CSS * scale
  const texelSource = SOURCE_EDGE_PX / edge
  const gain = Math.max(1, texelSource / MARK_SOURCE_WIDTH_PX)
  const cubic = diameter / edge > 1
  return { spreadPx, haloPx, gain, cubic }
}

/** A pixel this dark (and opaque enough) is a black marking, not echo, when there is no rain image. */
export const DARK_MARK_MAX = 70

type RGB = readonly [number, number, number]

/** Ink of the markings and their outline, as 0..1 RGB. Red numbers keep their colour on both basemaps. */
export const INK_BLACK_ON_LIGHT: RGB = [0, 0, 0]
export const INK_BLACK_ON_DARK: RGB = [1, 1, 1]
export const INK_RED: RGB = [1, 0, 0]
/** Outline drawn under every marking, the contrast colour of its basemap. */
export const HALO_ON_LIGHT: RGB = [1, 1, 1]
export const HALO_ON_DARK: RGB = [0, 0, 0]

export interface MarkingInk {
  black: RGB
  red: RGB
  halo: RGB
}

export function markingInk(darkBasemap: boolean): MarkingInk {
  return darkBasemap
    ? { black: INK_BLACK_ON_DARK, red: INK_RED, halo: HALO_ON_DARK }
    : { black: INK_BLACK_ON_LIGHT, red: INK_RED, halo: HALO_ON_LIGHT }
}

// Marking colours in premultiplied RGBA (opaque).
const MARK_BLACK = [0, 0, 0, 1] as const
const MARK_RED = [1, 0, 0, 1] as const

/** Words per pixel-view of an RGBA buffer, aligned so Uint32Array can read it. */
function asWords(rgba: Uint8Array | Uint8ClampedArray, pixels: number): Uint32Array {
  if (rgba.byteOffset % 4 === 0) return new Uint32Array(rgba.buffer, rgba.byteOffset, pixels)
  return new Uint32Array(new Uint8Array(rgba).buffer)
}

/**
 * Two channels per pixel: R = black marking coverage, G = red marking coverage,
 * each 0..255. `rain` and `annotated` are RGBA of the same size, 4 bytes per pixel.
 */
export function markingCoverage(
  rain: Uint8Array | Uint8ClampedArray,
  annotated: Uint8Array | Uint8ClampedArray,
  options: { red?: boolean } = {},
): Uint8Array {
  // Red is drawn elsewhere (storm numbers) when `red` is false: its pixels stay out of the lines.
  if (rain.length !== annotated.length) {
    throw new Error(`radarAnnotations: sizes differ (${rain.length} vs ${annotated.length})`)
  }
  const n = rain.length >> 2
  const out = new Uint8Array(n * 2)
  const wr = asWords(rain, n)
  const wa = asWords(annotated, n)
  const B = [0, 0, 0, 0]
  const C = [0, 0, 0, 0]
  for (let p = 0; p < n; p++) {
    // Identical bytes are the common case: no marking here.
    if (wr[p] === wa[p]) continue
    const o = p * 4
    // Fully transparent in both: the colour is invisible, so nothing to find.
    if (rain[o + 3] === 0 && annotated[o + 3] === 0) continue
    const ra = rain[o + 3]! / 255
    const aa = annotated[o + 3]! / 255
    B[0] = (rain[o]! / 255) * ra
    B[1] = (rain[o + 1]! / 255) * ra
    B[2] = (rain[o + 2]! / 255) * ra
    B[3] = ra
    C[0] = (annotated[o]! / 255) * aa
    C[1] = (annotated[o + 1]! / 255) * aa
    C[2] = (annotated[o + 2]! / 255) * aa
    C[3] = aa
    const black = fit(B, C, MARK_BLACK)
    const red = fit(B, C, MARK_RED)
    // The marking colour that explains the difference best; the other is ignored.
    const best = black.residual <= red.residual ? black : red
    if (best === red && options.red === false) continue
    if (best.c < COVERAGE_MIN) continue
    const v = Math.round(Math.min(1, best.c) * 255)
    if (best === black) out[p * 2] = v
    else out[p * 2 + 1] = v
  }
  return out
}

/**
 * Projects C - B onto M - B (all premultiplied RGBA). Returns the coverage c in
 * 0..1 and the squared residual of the fit.
 */
function fit(B: number[], C: number[], M: readonly number[]): { c: number, residual: number } {
  let num = 0
  let den = 0
  for (let k = 0; k < 4; k++) {
    const md = M[k]! - B[k]!
    num += (C[k]! - B[k]!) * md
    den += md * md
  }
  const c = den > 0 ? Math.min(1, Math.max(0, num / den)) : 0
  let residual = 0
  for (let k = 0; k < 4; k++) {
    const r = C[k]! - B[k]! - c * (M[k]! - B[k]!)
    residual += r * r
  }
  return { c, residual }
}

/**
 * Black-marking coverage from the combined image alone, for when the rain image
 * failed: a pixel that is opaque enough and dark enough is a marking. Same
 * two-channel layout as markingCoverage (G stays 0).
 */
export function markingCoverageByColour(annotated: Uint8Array | Uint8ClampedArray): Uint8Array {
  const n = annotated.length >> 2
  const out = new Uint8Array(n * 2)
  for (let p = 0, o = 0; p < n; p++, o += 4) {
    if (isDarkMarkPixel(annotated, o)) out[p * 2] = 255
  }
  return out
}

function isDarkMarkPixel(rgba: Uint8Array | Uint8ClampedArray, o: number): boolean {
  return rgba[o + 3]! >= ECHO_ALPHA_MIN
    && Math.max(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!) < DARK_MARK_MAX
}

/**
 * Palette indices from the combined image alone (the rain image failed): like
 * paletteIndicesFromRgba, but the dark marking pixels count as no echo, so the
 * black barbs are not drawn in an echo colour.
 */
export function paletteIndicesWithoutDark(rgba: Uint8Array | Uint8ClampedArray, indexer: ColourIndexer): Uint8Array {
  const count = rgba.length >> 2
  const out = new Uint8Array(count)
  for (let p = 0, o = 0; p < count; p++, o += 4) {
    if (rgba[o + 3]! < ECHO_ALPHA_MIN || isDarkMarkPixel(rgba, o)) continue
    out[p] = indexer(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!)
  }
  return out
}
