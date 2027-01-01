// WebGL2 renderer for the radar mosaic: every visible station is composed in
// one fragment-shader pass over a full-viewport quad, instead of one
// drawImage per station on the Canvas2D overlay.
//
// Data flow:
//   - Each station frame is converted once per upload, on the CPU, from RGBA
//     to one palette index per pixel (radarMosaic.ts). The indices go into a
//     TEXTURE_2D_ARRAY of R8 layers, all at one common edge E, one layer per
//     frame URL.
//   - A 256x1 RGBA lookup texture maps an index to its colour.
//   - The shader loops over the stations (uniforms for centre, radius, strength
//     and layer), takes the strongest echo per pixel and writes
//     premultiplied colour.
//   - Alpha and colour come from separate weightings of the same taps. Alpha
//     is the average of echo presence through a narrow smoothstep, so the edge
//     is sharp. The colour is the index averaged over the echo taps only,
//     rounded to a palette entry, so no-echo never pulls a colour toward zero
//     and colours are never blended.
//   - Two tap patterns, picked once per page load (MOSAIC_SMOOTH_CONTOURS):
//     smooth (default) weights a 4x4 footprint with a cubic B-spline
//     (smoothEchoSample), so contours are curves, not texel-long steps;
//     bilinear weights the 2x2 footprint (echoEdgeSample), at about half the
//     GPU time on a large canvas.
//   - Markings (wind barbs, storm numbers) of the combined products are a
//     second layer: an RG8 coverage per frame, from the rain and combined
//     images (radarAnnotations.ts). The shader draws them with an outline over
//     the rain. Their colours are uniforms, so a theme switch is a repaint.
//
// The per-pixel rule is documented in radarMosaic.ts; mosaicPixel there is the
// CPU reference for the rain part of the shader (radarMosaicShader.ts).
//
// Reading frames: the frame pixels are read back with getImageData, so the
// frame must come from a CORS-enabled response. A tainted frame makes
// getImageData throw; draw() then returns false and the caller paints the
// Canvas2D overlay instead. A failed marking drops only that station's
// markings: the rain is still drawn.

import {
  MOSAIC_ALPHA,
  MOSAIC_MAX_STATIONS,
  buildPaletteLut,
  createColourIndexer,
  paletteIndicesFromRgba,
  smoothContoursEnabled,
  type ColourIndexer,
} from './radarMosaic'
import {
  markGeometry,
  markingCoverage,
  markingCoverageByColour,
  paletteIndicesWithoutDark,
  type MarkingInk,
} from './radarAnnotations'
import { FRAGMENT_SHADER, VERTEX_SHADER } from './radarMosaicShader'
import { LABEL_MIN_HEIGHT_CSS, LABEL_PAD_CSS, placeStormNumbers, type LabelDisc, type StormNumber } from './radarStormNumbers'
import { RadarLabelPass } from './radarLabelGl'

/** The combined image of a frame: its markings are drawn over the rain. */
export interface MosaicMarks {
  /** Its URL: the cache key for its marking layer. */
  url: string
  bitmap: CanvasImageSource
  /** Storm-cell numbers of the image, drawn as labels (absent: none, or not read). */
  numbers?: readonly StormNumber[]
}

export interface MosaicDisc {
  /** Frame URL: the cache key for its GPU layer. */
  url: string
  bitmap: CanvasImageSource
  /** Station centre and frame radius, in device pixels, y down. */
  cx: number
  cy: number
  radius: number
  /** Strength (1 undimmed, DIMMED_STRENGTH dimmed). */
  strength: number
  /** Markings to draw over the rain. Absent for a plain product or when markings are hidden. */
  marks?: MosaicMarks
  /**
   * The rain image failed: `bitmap` is the combined image instead, indexed
   * without its dark markings, and its markings are the dark pixels.
   */
  alone?: boolean
}

/** How the markings look: their colours and the device px per CSS px. */
export interface MosaicLook {
  ink: MarkingInk
  scale: number
}

const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
}

// Failed frame URLs are remembered so a tainted frame does not cost a
// readback every paint. Cleared when the set grows past this.
const MAX_FAILED_URLS = 256

/** Layer for `url` that no URL in `needed` is using: an empty slot, else one not needed. */
function pickSlot(slots: readonly string[], needed: ReadonlySet<string>): number {
  const empty = slots.indexOf('')
  if (empty >= 0) return empty
  const i = slots.findIndex(u => !needed.has(u))
  if (i < 0) throw new Error('radar mosaic: no free layer')
  return i
}

export class RadarMosaicGl {
  readonly canvas: HTMLCanvasElement
  private gl: WebGL2RenderingContext
  private onContextChange: () => void
  private program: WebGLProgram | null = null
  private vao: WebGLVertexArrayObject | null = null
  private frames: WebGLTexture | null = null
  private lut: WebGLTexture | null = null
  private marks: WebGLTexture | null = null
  private labels: RadarLabelPass | null = null
  private labelsBroken = false
  private loc: {
    frames: WebGLUniformLocation | null
    lut: WebGLUniformLocation | null
    size: WebGLUniformLocation | null
    alpha: WebGLUniformLocation | null
    count: WebGLUniformLocation | null
    smooth: WebGLUniformLocation | null
    disc: WebGLUniformLocation | null
    layer: WebGLUniformLocation | null
    marksTex: WebGLUniformLocation | null
    markLayer: WebGLUniformLocation | null
    marksOn: WebGLUniformLocation | null
    inkBlack: WebGLUniformLocation | null
    inkRed: WebGLUniformLocation | null
    halo: WebGLUniformLocation | null
    markGeom: WebGLUniformLocation | null
  } | null = null
  private maxLayers = 0
  private layers = 0
  private edge = 0
  private slotUrl: string[] = []
  // Marking layers: their own array, at the frames' edge. Allocated only when a
  // station has markings; a 1x1 placeholder stands in for plain products.
  private markLayers = 0
  private markEdge = 0
  private markSlotUrl: string[] = []
  private failedMarks = new Set<string>()
  private palette: readonly string[] | null = null
  private indexer: ColourIndexer | null = null
  private scratch: { canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D } | null = null
  private failed = new Set<string>()
  private disposed = false
  /** Smoothed (B-spline) contours; see MOSAIC_SMOOTH_CONTOURS. Fixed per page load. */
  private readonly smooth = smoothContoursEnabled(typeof location === 'undefined' ? '' : location.search)

  /** The context is lost right now; paint the fallback until it is restored. */
  private lost = false
  /** Permanently unusable (restore failed, or the shader would not link). */
  private dead = false

  private readonly onLostListener = (e: Event) => {
    e.preventDefault()
    this.lost = true
    this.onContextChange()
  }
  private readonly onRestoredListener = () => {
    this.lost = false
    if (!this.init()) this.dead = true
    this.onContextChange()
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, onContextChange: () => void) {
    this.canvas = canvas
    this.gl = gl
    this.onContextChange = onContextChange
  }

  /**
   * A mosaic on `canvas`, or null when WebGL2 is unavailable or the shader
   * does not compile. Taking the WebGL context makes this canvas unusable for
   * 2D, so the caller must keep the 2D fallback on another canvas.
   */
  static create(canvas: HTMLCanvasElement, onContextChange: () => void): RadarMosaicGl | null {
    const gl = canvas.getContext('webgl2', CONTEXT_OPTIONS) as WebGL2RenderingContext | null
    if (!gl) return null
    const m = new RadarMosaicGl(canvas, gl, onContextChange)
    if (!m.init()) return null
    canvas.addEventListener('webglcontextlost', m.onLostListener)
    canvas.addEventListener('webglcontextrestored', m.onRestoredListener)
    return m
  }

  /** True when draw() can be attempted right now. */
  get usable(): boolean {
    return !this.disposed && !this.lost && !this.dead
  }

  /**
   * Compose the discs into the canvas. Returns false when nothing was drawn
   * (context lost, a frame could not be read, or GL failed), and the caller
   * must then paint the Canvas2D fallback. A marking that cannot be read or
   * uploaded is dropped for its station only.
   */
  draw(discs: readonly MosaicDisc[], palette: readonly string[], edge: number, look: MosaicLook): boolean {
    if (!this.usable) return false
    const gl = this.gl
    const w = this.canvas.width
    const h = this.canvas.height
    if (!(w > 0 && h > 0) || !(edge > 0)) return false

    const usable: MosaicDisc[] = []
    const urls = new Set<string>()
    for (const d of discs) {
      if (!(d.radius > 0)) continue
      if (this.failed.has(d.url)) return false
      if (urls.has(d.url)) {
        // Same frame drawn twice (two stations sharing a URL): one layer, two discs.
        usable.push(d)
        continue
      }
      if (urls.size >= this.maxLayers) break
      urls.add(d.url)
      usable.push(d)
    }

    // Markings still to upload, by URL, and their coverage when it is already computed.
    const wantMarks = new Map<string, MosaicDisc>()
    const coverage = new Map<string, Uint8Array>()
    for (const d of usable) {
      if (d.marks && !this.failedMarks.has(d.marks.url) && !wantMarks.has(d.marks.url)) wantMarks.set(d.marks.url, d)
    }

    let current: string | null = null
    try {
      if (palette !== this.palette) this.setPalette(palette)
      if (edge !== this.edge || urls.size > this.layers) this.allocate(edge, urls.size)
      for (const url of urls) {
        if (this.slotUrl.includes(url)) continue
        current = url
        const d = usable.find(x => x.url === url)!
        const pixels = this.pixelsOf(d.bitmap, edge)
        const indices = d.alone
          ? paletteIndicesWithoutDark(pixels, this.indexer!)
          : paletteIndicesFromRgba(pixels, this.indexer!)
        this.uploadLayer(pickSlot(this.slotUrl, urls), url, indices)
        // The rain pixels are in hand: take the markings from them now. A failure
        // drops only these markings, so the draw goes on.
        if (d.marks && wantMarks.get(d.marks.url) === d) {
          try {
            coverage.set(d.marks.url, this.coverageOf(d, edge, pixels))
          } catch {
            wantMarks.delete(d.marks.url)
            this.failedMarks.add(d.marks.url)
          }
        }
      }
      current = null
    } catch {
      // A tainted frame (getImageData throws SecurityError) or a GL failure.
      // Remember the frame so later paints skip straight to 2D while it stays
      // in view; allocation failures are retried on the next paint.
      if (current) {
        this.failed.add(current)
        if (this.failed.size > MAX_FAILED_URLS) this.failed.clear()
      }
      return false
    }

    // Marking layers: allocated at most once per size, filled per URL. A failure
    // here only drops those markings, never the rain.
    const neededMarks = new Set(wantMarks.keys())
    let marksOk = true
    if (neededMarks.size > 0) {
      try {
        if (edge !== this.markEdge || neededMarks.size > this.markLayers) this.allocateMarks(edge, neededMarks.size)
      } catch {
        marksOk = false
      }
    }
    if (marksOk) {
      for (const [url, d] of wantMarks) {
        if (this.markSlotUrl.includes(url)) continue
        try {
          const cov = coverage.get(url) ?? this.coverageOf(d, edge)
          this.uploadMarks(pickSlot(this.markSlotUrl, neededMarks), url, cov)
        } catch {
          this.failedMarks.add(url)
          if (this.failedMarks.size > MAX_FAILED_URLS) this.failedMarks.clear()
        }
      }
    }

    const disc = new Float32Array(MOSAIC_MAX_STATIONS * 4)
    const labelDiscs: LabelDisc[] = []
    const layer = new Int32Array(MOSAIC_MAX_STATIONS)
    const markLayer = new Int32Array(MOSAIC_MAX_STATIONS).fill(-1)
    const markGeom = new Float32Array(MOSAIC_MAX_STATIONS * 4)
    let count = 0
    let anyMarks = false
    for (const d of usable) {
      if (count >= MOSAIC_MAX_STATIONS) break
      const slot = this.slotUrl.indexOf(d.url)
      if (slot < 0) continue
      disc.set([d.cx, d.cy, d.radius, d.strength], count * 4)
      layer[count] = slot
      if (d.marks?.numbers?.length) labelDiscs.push({ cx: d.cx, cy: d.cy, radius: d.radius, numbers: d.marks.numbers })
      if (marksOk && d.marks) {
        const ms = this.markSlotUrl.indexOf(d.marks.url)
        if (ms >= 0) {
          markLayer[count] = ms
          anyMarks = true
          // Spread and outline as uv distances; the diameter in device px is the uv unit.
          const g = markGeometry(d.radius, this.markEdge, look.scale)
          const diameter = 2 * d.radius
          markGeom.set([g.spreadPx / diameter, g.haloPx / diameter, g.gain, g.cubic ? 1 : 0], count * 4)
        }
      }
      count++
    }

    const loc = this.loc!
    gl.viewport(0, 0, w, h)
    gl.disable(gl.BLEND)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frames)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.lut)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.marks)
    gl.uniform1i(loc.frames, 0)
    gl.uniform1i(loc.lut, 1)
    gl.uniform1i(loc.marksTex, 2)
    gl.uniform2f(loc.size, w, h)
    gl.uniform1f(loc.alpha, MOSAIC_ALPHA)
    gl.uniform1i(loc.count, count)
    gl.uniform1i(loc.smooth, this.smooth ? 1 : 0)
    gl.uniform4fv(loc.disc, disc)
    gl.uniform1iv(loc.layer, layer)
    gl.uniform1i(loc.marksOn, anyMarks ? 1 : 0)
    gl.uniform1iv(loc.markLayer, markLayer)
    gl.uniform3fv(loc.inkBlack, new Float32Array(look.ink.black))
    gl.uniform3fv(loc.inkRed, new Float32Array(look.ink.red))
    gl.uniform3fv(loc.halo, new Float32Array(look.ink.halo))
    gl.uniform4fv(loc.markGeom, markGeom)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    this.drawLabels(labelDiscs, w, h, look.scale)
    return true
  }

  /**
   * The storm-cell numbers, as the last pass. A failure drops the numbers only:
   * the rain and the lines are already drawn, and the error is not repeated.
   */
  private drawLabels(discs: readonly LabelDisc[], w: number, h: number, scale: number): void {
    if (!discs.length || !this.labels || this.labelsBroken) return
    try {
      this.labels.draw(
        placeStormNumbers(discs, { minHeightPx: LABEL_MIN_HEIGHT_CSS * scale, padPx: LABEL_PAD_CSS * scale }),
        w,
        h,
        scale,
      )
    } catch (err) {
      this.labelsBroken = true
      console.warn('radar mosaic: storm numbers dropped', err)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.canvas.removeEventListener('webglcontextlost', this.onLostListener)
    this.canvas.removeEventListener('webglcontextrestored', this.onRestoredListener)
    const gl = this.gl
    if (!gl.isContextLost()) {
      if (this.frames) gl.deleteTexture(this.frames)
      if (this.marks) gl.deleteTexture(this.marks)
      if (this.lut) gl.deleteTexture(this.lut)
      if (this.program) gl.deleteProgram(this.program)
      if (this.vao) gl.deleteVertexArray(this.vao)
    }
    this.labels?.dispose()
    this.labels = null
    this.frames = this.marks = this.lut = this.program = this.vao = null
    this.scratch = null
  }

  /** Build the program, the lookup texture and the VAO. Used on create and on context restore. */
  private init(): boolean {
    const gl = this.gl
    this.labels?.dispose()
    this.labels = null
    this.frames = this.marks = this.lut = this.program = this.vao = null
    this.loc = null
    this.layers = 0
    this.edge = 0
    this.slotUrl = []
    this.markLayers = 0
    this.markEdge = 0
    this.markSlotUrl = []
    this.failedMarks.clear()
    this.palette = null
    this.indexer = null
    this.failed.clear()

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
    const fs = vs ? compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER) : null
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs)
      return false
    }
    const program = gl.createProgram()
    if (!program) return false
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.warn('radar mosaic: program failed to link, using Canvas2D', gl.getProgramInfoLog(program))
      gl.deleteProgram(program)
      return false
    }
    this.program = program
    this.loc = {
      frames: gl.getUniformLocation(program, 'u_frames'),
      lut: gl.getUniformLocation(program, 'u_lut'),
      size: gl.getUniformLocation(program, 'u_size'),
      alpha: gl.getUniformLocation(program, 'u_alpha'),
      count: gl.getUniformLocation(program, 'u_count'),
      smooth: gl.getUniformLocation(program, 'u_smooth'),
      disc: gl.getUniformLocation(program, 'u_disc'),
      layer: gl.getUniformLocation(program, 'u_layer'),
      marksTex: gl.getUniformLocation(program, 'u_marks'),
      markLayer: gl.getUniformLocation(program, 'u_mark_layer'),
      marksOn: gl.getUniformLocation(program, 'u_marks_on'),
      inkBlack: gl.getUniformLocation(program, 'u_ink_black'),
      inkRed: gl.getUniformLocation(program, 'u_ink_red'),
      halo: gl.getUniformLocation(program, 'u_halo'),
      markGeom: gl.getUniformLocation(program, 'u_mark_geom'),
    }
    this.vao = gl.createVertexArray()

    // The storm-number labels are optional: without them the mosaic still draws.
    this.labelsBroken = false
    try {
      this.labels = new RadarLabelPass(gl)
    } catch (err) {
      this.labels = null
      console.warn('radar mosaic: storm number labels unavailable', err)
    }
    this.lut = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.lut)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const maxArrayLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number
    this.maxLayers = Math.max(0, Math.min(maxArrayLayers, MOSAIC_MAX_STATIONS))
    if (this.maxLayers <= 0) return false

    // 1x1 placeholder for the marking sampler, so it is always bound.
    this.marks = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.marks)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG8, 1, 1, 1)
    this.markLayers = 1
    this.markEdge = 1
    this.markSlotUrl = ['']
    return true
  }

  private setPalette(palette: readonly string[]): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.lut)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, buildPaletteLut(palette))
    this.palette = palette
    this.indexer = createColourIndexer(palette)
    // Indices depend on the palette, so every frame layer is stale. Markings do not.
    this.slotUrl = this.slotUrl.map(() => '')
  }

  /**
   * (Re)allocate the layer array at `edge`, with room for at least `needed`
   * layers. texStorage3D is immutable, so this makes a new texture; every
   * layer is re-uploaded afterwards.
   */
  private allocate(edge: number, needed: number): void {
    const gl = this.gl
    const depth = Math.max(1, Math.min(this.maxLayers, Math.max(needed, this.layers)))
    if (this.frames) gl.deleteTexture(this.frames)
    this.frames = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frames)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, edge, edge, depth)
    if (gl.getError() !== gl.NO_ERROR) throw new Error('radar mosaic: texture allocation failed')
    this.edge = edge
    this.layers = depth
    this.slotUrl = new Array<string>(depth).fill('')
  }

  /** Same as allocate, for the marking layers (RG8). */
  private allocateMarks(edge: number, needed: number): void {
    const gl = this.gl
    const depth = Math.max(1, Math.min(this.maxLayers, Math.max(needed, this.markLayers)))
    if (this.marks) gl.deleteTexture(this.marks)
    this.marks = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.marks)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG8, edge, edge, depth)
    if (gl.getError() !== gl.NO_ERROR) throw new Error('radar mosaic: marking allocation failed')
    this.markEdge = edge
    this.markLayers = depth
    this.markSlotUrl = new Array<string>(depth).fill('')
  }

  private uploadLayer(slot: number, url: string, indices: Uint8Array): void {
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frames)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, this.edge, this.edge, 1, gl.RED, gl.UNSIGNED_BYTE, indices)
    this.slotUrl[slot] = url
  }

  private uploadMarks(slot: number, url: string, cov: Uint8Array): void {
    const edge = this.markEdge
    if (cov.length !== edge * edge * 2) throw new Error('radar mosaic: marking size mismatch')
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.marks)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, edge, edge, 1, gl.RG, gl.UNSIGNED_BYTE, cov)
    this.markSlotUrl[slot] = url
  }

  /**
   * Coverage of one station's markings, from its rain and combined images
   * (or, for an `alone` station, from the combined image by colour alone).
   * Reads pixels back, so it throws on a tainted source.
   */
  private coverageOf(d: MosaicDisc, edge: number, rain?: Uint8ClampedArray): Uint8Array {
    const annotated = this.pixelsOf(d.marks!.bitmap, edge)
    if (d.alone) return markingCoverageByColour(annotated)
    // Red is drawn as storm numbers when they were read; otherwise it stays in the lines.
    return markingCoverage(rain ?? this.pixelsOf(d.bitmap, edge), annotated, { red: d.marks!.numbers === undefined })
  }

  /**
   * The image at `edge` x `edge` as RGBA bytes. Reads pixels back, so it
   * throws on a tainted source.
   */
  private pixelsOf(source: CanvasImageSource, edge: number): Uint8ClampedArray {
    if (!this.indexer) throw new Error('radar mosaic: no palette')
    if (!this.scratch) {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('radar mosaic: 2d context unavailable')
      this.scratch = { canvas, ctx }
    }
    const { canvas, ctx } = this.scratch
    try {
      if (canvas.width !== edge) canvas.width = edge
      if (canvas.height !== edge) canvas.height = edge
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.clearRect(0, 0, edge, edge)
      ctx.drawImage(source, 0, 0, edge, edge)
      return ctx.getImageData(0, 0, edge, edge).data
    } catch (err) {
      // A tainted draw taints this canvas for good; start from a fresh one next time.
      this.scratch = null
      throw err
    }
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('radar mosaic: shader failed to compile, using Canvas2D', gl.getShaderInfoLog(shader))
    gl.deleteShader(shader)
    return null
  }
  return shader
}
