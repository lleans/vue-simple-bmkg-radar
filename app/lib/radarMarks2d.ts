// Markings of a combined radar image for the Canvas2D backup, as a transparent
// RGBA image the size of the station's frame. Pure: no DOM, no canvas.
//
// The WebGL path draws the markings in its shader (radarMosaicGl.ts). This is
// the same look on the CPU: the coverage from markingCoverage() becomes an ink
// layer in the theme's colour, with a thin outline in the contrast colour under
// it. Colours, edges and the width rule are those of radarAnnotations.ts.

import { ECHO_ALPHA_MIN, smoothstep } from './radarMosaic'
import {
  DARK_MARK_MAX,
  MARK_HALO_OPACITY,
  MARK_INK_EDGE,
  MARK_OUTLINE_CSS,
  MARK_RED_GAIN,
  MARK_RED_INK_EDGE,
  markGeometry,
  type MarkingInk,
} from './radarAnnotations'

/** How the marks sit in their image. All distances are image px. */
export interface MarksLayout {
  /** Coverage dilation on each side: a thin stroke is widened to the minimum width. */
  spreadPx: number
  /** Outline width drawn outside the ink. */
  outlinePx: number
  /** Black coverage multiplier: a stroke thinner than one texel reaches full ink. */
  gain: number
}

/**
 * Layout of a marks image `edge` px square, drawn at device resolution for a
 * station `size` CSS px wide. `scale` is device px per CSS px. The WebGL rule
 * (true width, minimum on screen) is computed in device px and converted here.
 */
export function marksLayout(size: number, edge: number, scale: number): MarksLayout {
  const diameter = size * scale
  const g = markGeometry(diameter / 2, edge, scale)
  const k = diameter > 0 ? edge / diameter : 1
  return { spreadPx: g.spreadPx * k, outlinePx: MARK_OUTLINE_CSS * scale * k, gain: g.gain }
}

/** Offsets (dx, dy) of a disc of radius r, centre included. */
function disc(r: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const R = Math.ceil(r)
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      if (dx * dx + dy * dy <= r * r) out.push([dx, dy])
    }
  }
  return out
}

/** Max filter over a disc of radius r px: each pixel takes the largest value within it. */
function dilate(src: Float32Array, edge: number, r: number): Float32Array {
  if (r <= 0) return src
  const offsets = disc(r)
  const out = new Float32Array(src.length)
  for (let y = 0; y < edge; y++) {
    for (let x = 0; x < edge; x++) {
      const v = src[y * edge + x]!
      if (v === 0) continue
      for (const [dx, dy] of offsets) {
        const qx = x + dx
        const qy = y + dy
        if (qx < 0 || qy < 0 || qx >= edge || qy >= edge) continue
        const q = qy * edge + qx
        if (out[q]! < v) out[q] = v
      }
    }
  }
  return out
}

/**
 * Markings as RGBA with straight (non-premultiplied) alpha, the ImageData
 * layout. `coverage` is markingCoverage()'s output: two bytes per pixel,
 * R = black, G = red. The ink is drawn over an outline of MARK_HALO_OPACITY.
 */
export function marksRgba(
  coverage: Uint8Array,
  edge: number,
  ink: MarkingInk,
  layout: MarksLayout,
): Uint8ClampedArray {
  const n = edge * edge
  if (coverage.length !== n * 2) {
    throw new Error(`radarMarks2d: coverage is ${coverage.length} bytes, want ${n * 2}`)
  }
  const black = new Float32Array(n)
  const red = new Float32Array(n)
  for (let p = 0; p < n; p++) {
    black[p] = Math.min(1, (coverage[p * 2]! / 255) * layout.gain)
    red[p] = Math.min(1, (coverage[p * 2 + 1]! / 255) * MARK_RED_GAIN)
  }
  const blackW = dilate(black, edge, layout.spreadPx)
  const redW = dilate(red, edge, layout.spreadPx)

  // Ink alpha per pixel, and which marking colour it is (red numbers or black).
  const alpha = new Float32Array(n)
  const isRed = new Uint8Array(n)
  for (let p = 0; p < n; p++) {
    const b = smoothstep(MARK_INK_EDGE[0], MARK_INK_EDGE[1], blackW[p]!)
    const r = smoothstep(MARK_RED_INK_EDGE[0], MARK_RED_INK_EDGE[1], redW[p]!)
    alpha[p] = Math.max(b, r)
    isRed[p] = r > b ? 1 : 0
  }
  // The outline: the ink grown by the outline width, under the ink.
  const halo = dilate(alpha, edge, layout.outlinePx)

  const out = new Uint8ClampedArray(n * 4)
  for (let p = 0; p < n; p++) {
    const a = alpha[p]!
    const h = MARK_HALO_OPACITY * halo[p]!
    const total = a + h * (1 - a)
    if (total <= 0) continue
    const c = isRed[p] ? ink.red : ink.black
    const hc = ink.halo
    const o = p * 4
    for (let k = 0; k < 3; k++) {
      out[o + k] = Math.round((255 * (c[k]! * a + hc[k]! * h * (1 - a))) / total)
    }
    out[o + 3] = Math.round(255 * total)
  }
  return out
}

/**
 * The combined image with its dark marking pixels made transparent: its rain
 * part when the rain image failed. Same dark test as paletteIndicesWithoutDark.
 */
export function withoutDarkMarks(rgba: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba)
  for (let o = 0; o < rgba.length; o += 4) {
    if (rgba[o + 3]! >= ECHO_ALPHA_MIN && Math.max(rgba[o]!, rgba[o + 1]!, rgba[o + 2]!) < DARK_MARK_MAX) {
      out[o + 3] = 0
    }
  }
  return out
}
