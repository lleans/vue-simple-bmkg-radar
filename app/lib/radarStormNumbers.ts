// Storm-cell numbers of the CMAX + storm cells product (CMAXSSA): the red
// numbers printed in each cell (1..13 in the JAK 1241 frame, glyphs 14 px
// high in the 4084 px image, strokes about 1 px wide).
//
// The numbers are read from the full-size image, once, before it is scaled down:
// at 1024 px the glyphs are 3 to 4 px high and cannot be recovered. Only the
// ink of each number is kept, as a crop. It is drawn as a label on a plate
// (white, rounded, dark border) at a minimum on-screen height, so the number
// reads at any zoom.
//
// Pure data only: no DOM, no GL. The GL pass and the Canvas2D fallback both
// draw what placeStormNumbers returns.

/** A number's digits are drawn at least this tall on screen (digit height, without the plate), CSS px. */
export const LABEL_MIN_HEIGHT_CSS = 14
/** Padding between the digits and the plate edge, CSS px. */
export const LABEL_PAD_CSS = 3
/** Corner radius of the plate, CSS px. */
export const LABEL_RADIUS_CSS = 3
/** Dark border of the plate, CSS px (drawn inside the plate edge). */
export const LABEL_BORDER_CSS = 1
/** Plate fill, border colour and digit colour, 0..1 RGB. Same in both themes. */
export const LABEL_PLATE_RGB: readonly [number, number, number] = [1, 1, 1]
export const LABEL_BORDER_RGB: readonly [number, number, number] = [0.067, 0.067, 0.067]
export const LABEL_DIGIT_RGB: readonly [number, number, number] = [0.753, 0, 0]
/**
 * Ink coverage to digit ink, smoothstep from, to. Lower than the mark edges
 * (0.35..0.6): the 1 px strokes of the source are thin, so a stroke must count
 * as ink where its coverage has only half reached full strength.
 */
export const LABEL_INK_EDGE: readonly [number, number] = [0.2, 0.45]

/** Pixels closer than this (source px) belong to one number, e.g. the two digits of "13". */
export const NUMBER_GAP_PX = 4
/** Fewest core pixels a group needs to count as a number (rejects specks). */
export const NUMBER_MIN_CORE_PX = 6
/** Shortest and tallest glyph group accepted, source px. */
export const NUMBER_MIN_HEIGHT_PX = 6
export const NUMBER_MAX_HEIGHT_PX = 40
/** Margin around a glyph in its crop, source px (keeps the antialiased fringe). */
export const NUMBER_MARGIN_PX = 1
/** The seed ink: exactly #ff0000 with alpha 255. */
const CORE_RGB = [255, 0, 0] as const

/** One number of the image: where it is and its crop. */
export interface StormNumber {
  /** Centre of the glyph group as a fraction of the image (0..1, y down). */
  cx: number
  cy: number
  /** Image edge in source px (the image is square). */
  edge: number
  /** Glyph group size, source px (the ink, without the margin). */
  glyphW: number
  glyphH: number
  /** Crop size, source px (the glyph plus the margin on each side). */
  w: number
  h: number
  /** Position in the image list: glyph groups in reading order (top to bottom, then left to right). */
  order: number
  /** Crop, w x h cells, one byte each: the ink coverage, 255 on the core and partial on its red-ish fringe. */
  coverage: Uint8Array
}

interface Box { minX: number, minY: number, maxX: number, maxY: number, count: number }

/**
 * The numbers of one full-size RGBA image (`width` x `height`, 4 bytes per
 * pixel). A number's ink is seeded by pixels whose colour is exactly #ff0000
 * with alpha 255. The strokes are about 1 px wide in the source, so the
 * antialiased red-ish pixels touching them are part of the glyph too: they
 * join the ink mask, and the ink is grouped by 8-connectivity. Groups whose
 * boxes are within NUMBER_GAP_PX of each other are joined (the digits of one
 * number), so neighbouring cells stay apart when their numbers are further apart.
 */
export function findStormNumbers(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): StormNumber[] {
  if (rgba.length !== width * height * 4) throw new Error('radarStormNumbers: size mismatch')
  const n = width * height
  const core = new Uint8Array(n)
  let coreCount = 0
  for (let p = 0, o = 0; p < n; p++, o += 4) {
    if (rgba[o + 3] === 255 && rgba[o] === CORE_RGB[0] && rgba[o + 1] === CORE_RGB[1] && rgba[o + 2] === CORE_RGB[2]) {
      core[p] = 1
      coreCount++
    }
  }
  if (coreCount === 0) return []

  // Ink mask: the core plus the antialiased red-ish pixels touching it.
  const ink = core.slice()
  for (let p = 0; p < n; p++) {
    if (!core[p]) continue
    const x = p % width
    const y = (p - x) / width
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy
      if (ny < 0 || ny >= height) continue
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        if (nx < 0 || nx >= width) continue
        const q = ny * width + nx
        if (!ink[q] && isRedFringe(rgba, q * 4)) ink[q] = 1
      }
    }
  }

  // Connected components of the ink (8-connectivity), flood fill with a stack.
  const seen = new Uint8Array(n)
  const boxes: Box[] = []
  const stack: number[] = []
  for (let start = 0; start < n; start++) {
    if (!ink[start] || seen[start]) continue
    const box: Box = { minX: width, minY: height, maxX: -1, maxY: -1, count: 0 }
    seen[start] = 1
    stack.push(start)
    while (stack.length) {
      const p = stack.pop()!
      const x = p % width
      const y = (p - x) / width
      box.count++
      if (x < box.minX) box.minX = x
      if (x > box.maxX) box.maxX = x
      if (y < box.minY) box.minY = y
      if (y > box.maxY) box.maxY = y
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= width) continue
          const q = ny * width + nx
          if (ink[q] && !seen[q]) {
            seen[q] = 1
            stack.push(q)
          }
        }
      }
    }
    boxes.push(box)
  }

  // Join components that are close enough to be one number (union-find).
  const parent = boxes.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!
      i = parent[i]!
    }
    return i
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxGap(boxes[i]!, boxes[j]!) <= NUMBER_GAP_PX) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, Box>()
  for (let i = 0; i < boxes.length; i++) {
    const r = find(i)
    const b = boxes[i]!
    const g = groups.get(r)
    if (!g) groups.set(r, { ...b })
    else {
      g.minX = Math.min(g.minX, b.minX)
      g.minY = Math.min(g.minY, b.minY)
      g.maxX = Math.max(g.maxX, b.maxX)
      g.maxY = Math.max(g.maxY, b.maxY)
      g.count += b.count
    }
  }

  const kept = [...groups.values()]
    .filter(g => g.count >= NUMBER_MIN_CORE_PX)
    .filter(g => {
      const h = g.maxY - g.minY + 1
      return h >= NUMBER_MIN_HEIGHT_PX && h <= NUMBER_MAX_HEIGHT_PX
    })
    .sort((a, b) => (a.minY - b.minY) || (a.minX - b.minX))

  return kept.map((g, order) => cropNumber(rgba, core, ink, width, height, g, order))
}

/**
 * A red-ish antialiased pixel: clearly redder than green and blue. Pure #ff0000
 * is the seed; a rain colour (#fb0103) only counts next to a seeded core pixel.
 */
function isRedFringe(rgba: Uint8Array | Uint8ClampedArray, o: number): boolean {
  const r = rgba[o]!
  const g = rgba[o + 1]!
  const b = rgba[o + 2]!
  return rgba[o + 3]! > 0 && r >= 120 && r >= g + 60 && b <= g + 40
}

/** Gap between two boxes along the axis with the larger gap; 0 when they overlap. */
function boxGap(a: Box, b: Box): number {
  const dx = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX) - 1)
  const dy = Math.max(0, Math.max(a.minY, b.minY) - Math.min(a.maxY, b.maxY) - 1)
  return Math.max(dx, dy)
}

function cropNumber(
  rgba: Uint8Array | Uint8ClampedArray,
  core: Uint8Array,
  ink: Uint8Array,
  width: number,
  height: number,
  g: Box,
  order: number,
): StormNumber {
  const m = NUMBER_MARGIN_PX
  const x0 = g.minX - m
  const y0 = g.minY - m
  const w = g.maxX - g.minX + 1 + 2 * m
  const h = g.maxY - g.minY + 1 + 2 * m
  const coverage = new Uint8Array(w * h)
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = x0 + i
      const y = y0 + j
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      const p = y * width + x
      // Ink: full on the core, and on the fringe its share of red (255 - green).
      coverage[j * w + i] = core[p] ? 255 : ink[p] ? 255 - rgba[p * 4 + 1]! : 0
    }
  }
  return {
    cx: (g.minX + g.maxX + 1) / 2 / width,
    cy: (g.minY + g.maxY + 1) / 2 / height,
    edge: height,
    glyphW: g.maxX - g.minX + 1,
    glyphH: g.maxY - g.minY + 1,
    w,
    h,
    order,
    coverage,
  }
}

/** Digit ink from its coverage (0..255): smoothstep over LABEL_INK_EDGE, 0..1. */
export function labelInk(coverage: number): number {
  const t = Math.min(1, Math.max(0, (coverage / 255 - LABEL_INK_EDGE[0]) / (LABEL_INK_EDGE[1] - LABEL_INK_EDGE[0])))
  return t * t * (3 - 2 * t)
}

export interface LabelDisc {
  /** Station centre and frame radius, device px, y down. */
  cx: number
  cy: number
  radius: number
  /** Numbers of this station's image, in list order. */
  numbers: readonly StormNumber[]
}

/**
 * A number to draw. `x,y,w,h` is its plate, device px, y down (the collision
 * box). The digit crop `cw,ch` is centred on the plate.
 */
export interface LabelPlacement {
  number: StormNumber
  x: number
  y: number
  w: number
  h: number
  cw: number
  ch: number
}

export interface LabelSize {
  /** Digit height on screen, device px. */
  minHeightPx: number
  /** Padding between digits and plate edge, device px. */
  padPx: number
}

/**
 * Where each number goes on the canvas, and which ones are skipped.
 *
 * A number's digits are scaled so they are at least `minHeightPx` tall (the true
 * size when that is already larger). Its plate is the digit box plus `padPx` on
 * each side. Discs are taken in order, and numbers in list order within a disc:
 * a number whose plate would overlap one already placed is skipped, so no two
 * labels are drawn on top of each other. A number whose centre falls outside its
 * disc is skipped as well.
 */
export function placeStormNumbers(discs: readonly LabelDisc[], size: LabelSize): LabelPlacement[] {
  const out: LabelPlacement[] = []
  for (const d of discs) {
    if (!(d.radius > 0)) continue
    const diameter = 2 * d.radius
    for (const number of d.numbers) {
      const trueScale = diameter / number.edge
      const scale = Math.max(trueScale, size.minHeightPx / number.glyphH)
      const cw = number.w * scale
      const ch = number.h * scale
      const plateW = number.glyphW * scale + 2 * size.padPx
      const plateH = number.glyphH * scale + 2 * size.padPx
      const centreX = d.cx - d.radius + number.cx * diameter
      const centreY = d.cy - d.radius + number.cy * diameter
      if (Math.hypot(centreX - d.cx, centreY - d.cy) > d.radius) continue
      const x = centreX - plateW / 2
      const y = centreY - plateH / 2
      if (out.some(p => overlaps(p, x, y, plateW, plateH))) continue
      out.push({ number, x, y, w: plateW, h: plateH, cw, ch })
    }
  }
  return out
}

function overlaps(p: LabelPlacement, x: number, y: number, w: number, h: number): boolean {
  return x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + h
}

/** A packed atlas of the crops: one byte per px (ink), `width` x `height`, one rectangle per number. */
export interface LabelAtlas {
  width: number
  height: number
  data: Uint8Array
  rects: Map<StormNumber, { x: number, y: number, w: number, h: number }>
}

export const ATLAS_WIDTH = 512
export const ATLAS_MAX_HEIGHT = 2048

/**
 * Packs the crops of `numbers` into one atlas in shelves, `ATLAS_WIDTH` px wide.
 * A number that does not fit in ATLAS_MAX_HEIGHT is left out of the rectangles.
 */
export function buildLabelAtlas(numbers: readonly StormNumber[]): LabelAtlas {
  const rects = new Map<StormNumber, { x: number, y: number, w: number, h: number }>()
  let x = 0
  let shelfY = 0
  let shelfH = 0
  const placed: Array<{ n: StormNumber, x: number, y: number }> = []
  for (const n of numbers) {
    if (n.w > ATLAS_WIDTH) continue
    if (x + n.w > ATLAS_WIDTH) {
      shelfY += shelfH
      x = 0
      shelfH = 0
    }
    if (shelfY + n.h > ATLAS_MAX_HEIGHT) continue
    placed.push({ n, x, y: shelfY })
    rects.set(n, { x, y: shelfY, w: n.w, h: n.h })
    x += n.w
    shelfH = Math.max(shelfH, n.h)
  }
  const height = Math.max(1, Math.min(ATLAS_MAX_HEIGHT, 2 ** Math.ceil(Math.log2(Math.max(1, shelfY + shelfH)))))
  const data = new Uint8Array(ATLAS_WIDTH * height)
  for (const { n, x: ax, y: ay } of placed) {
    for (let j = 0; j < n.h; j++) {
      data.set(n.coverage.subarray(j * n.w, (j + 1) * n.w), (ay + j) * ATLAS_WIDTH + ax)
    }
  }
  return { width: ATLAS_WIDTH, height, data, rects }
}
