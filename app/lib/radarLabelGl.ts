// The storm-cell numbers (radarStormNumbers.ts) as the last WebGL pass on the
// mosaic canvas: one instanced quad per placed number, covering its plate. The
// fragment shader draws the plate (white, rounded, dark border) from the quad
// size, and the digits from a one-channel atlas of the ink crops.
//
// The atlas is rebuilt only when the set of numbers changes, so a pan or a
// repaint costs one small instanced draw.

import {
  LABEL_BORDER_CSS,
  LABEL_BORDER_RGB,
  LABEL_DIGIT_RGB,
  LABEL_INK_EDGE,
  LABEL_PLATE_RGB,
  LABEL_RADIUS_CSS,
  buildLabelAtlas,
  type LabelPlacement,
  type StormNumber,
} from './radarStormNumbers'

const vec3 = (c: readonly number[]) => `vec3(${c.map(v => v.toFixed(4)).join(', ')})`

// Instance: plate rect (x, y, w, h), crop size (cw, ch), atlas uv rect (u0, v0, u1, v1). Device px.
const VERTEX = `#version 300 es
in vec2 a_corner;
in vec4 a_rect;
in vec2 a_crop;
in vec4 a_uv;
uniform vec2 u_size;
out vec2 v_local;
flat out vec2 v_plate;
flat out vec2 v_crop;
flat out vec4 v_uv;
void main() {
  v_local = a_corner * a_rect.zw;
  v_plate = a_rect.zw;
  v_crop = a_crop;
  v_uv = a_uv;
  vec2 p = a_rect.xy + v_local;
  gl_Position = vec4(p.x / u_size.x * 2.0 - 1.0, 1.0 - p.y / u_size.y * 2.0, 0.0, 1.0);
}`

// The plate: a rounded box from its size, with a border of LABEL_BORDER_CSS
// inside its edge. The digits are the crop's ink, centred on the plate. Output
// is premultiplied. Edges are antialiased over one device px.
const FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D u_atlas;
uniform float u_css;
in vec2 v_local;
flat in vec2 v_plate;
flat in vec2 v_crop;
flat in vec4 v_uv;
out vec4 o_color;
void main() {
  vec2 half_ = v_plate * 0.5;
  float radius = min(${LABEL_RADIUS_CSS.toFixed(3)} * u_css, min(half_.x, half_.y));
  vec2 d = abs(v_local - half_) - (half_ - radius);
  float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
  float aPlate = clamp(0.5 - sd, 0.0, 1.0);
  float border = ${LABEL_BORDER_CSS.toFixed(3)} * u_css;
  vec3 plate = mix(${vec3(LABEL_PLATE_RGB)}, ${vec3(LABEL_BORDER_RGB)}, smoothstep(-border - 0.5, -border + 0.5, sd));
  // Digit crop, centred on the plate.
  vec2 st = (v_local - half_ + v_crop * 0.5) / v_crop;
  float inside = all(greaterThanEqual(st, vec2(0.0))) && all(lessThanEqual(st, vec2(1.0))) ? 1.0 : 0.0;
  float cov = textureLod(u_atlas, mix(v_uv.xy, v_uv.zw, st), 0.0).r * inside;
  float ink = smoothstep(${LABEL_INK_EDGE[0].toFixed(3)}, ${LABEL_INK_EDGE[1].toFixed(3)}, cov);
  vec3 rgb = mix(plate, ${vec3(LABEL_DIGIT_RGB)}, ink);
  o_color = vec4(rgb * aPlate, aPlate);
}`

const ATLAS_UNIT = 3
const FLOATS_PER_LABEL = 10

export class RadarLabelPass {
  private program: WebGLProgram | null = null
  private vao: WebGLVertexArrayObject | null = null
  private corners: WebGLBuffer | null = null
  private instances: WebGLBuffer | null = null
  private atlas: WebGLTexture | null = null
  private atlasNumbers: StormNumber[] = []
  private atlasRects = new Map<StormNumber, { x: number, y: number, w: number, h: number }>()
  private atlasSize = { width: 0, height: 0 }
  private loc: { corner: number, rect: number, crop: number, uv: number, size: WebGLUniformLocation | null, css: WebGLUniformLocation | null, atlas: WebGLUniformLocation | null }

  constructor(private gl: WebGL2RenderingContext) {
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX)
    const fs = vs ? compile(gl, gl.FRAGMENT_SHADER, FRAGMENT) : null
    if (!vs || !fs) throw new Error('radar labels: shader failed')
    const program = gl.createProgram()
    if (!program) throw new Error('radar labels: no program')
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program)
      throw new Error('radar labels: program failed to link')
    }
    this.program = program
    this.loc = {
      corner: gl.getAttribLocation(program, 'a_corner'),
      rect: gl.getAttribLocation(program, 'a_rect'),
      crop: gl.getAttribLocation(program, 'a_crop'),
      uv: gl.getAttribLocation(program, 'a_uv'),
      size: gl.getUniformLocation(program, 'u_size'),
      css: gl.getUniformLocation(program, 'u_css'),
      atlas: gl.getUniformLocation(program, 'u_atlas'),
    }
    const stride = FLOATS_PER_LABEL * 4
    this.vao = gl.createVertexArray()
    gl.bindVertexArray(this.vao)
    this.corners = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(this.loc.corner)
    gl.vertexAttribPointer(this.loc.corner, 2, gl.FLOAT, false, 0, 0)
    this.instances = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances)
    gl.enableVertexAttribArray(this.loc.rect)
    gl.vertexAttribPointer(this.loc.rect, 4, gl.FLOAT, false, stride, 0)
    gl.vertexAttribDivisor(this.loc.rect, 1)
    gl.enableVertexAttribArray(this.loc.crop)
    gl.vertexAttribPointer(this.loc.crop, 2, gl.FLOAT, false, stride, 16)
    gl.vertexAttribDivisor(this.loc.crop, 1)
    gl.enableVertexAttribArray(this.loc.uv)
    gl.vertexAttribPointer(this.loc.uv, 4, gl.FLOAT, false, stride, 24)
    gl.vertexAttribDivisor(this.loc.uv, 1)
    gl.bindVertexArray(null)
    this.atlas = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.atlas)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  /** Draw the placed numbers over what is already on the canvas. `cssScale`: device px per CSS px. */
  draw(placements: readonly LabelPlacement[], canvasW: number, canvasH: number, cssScale: number): void {
    const gl = this.gl
    if (!placements.length || !this.program || !this.vao || !this.atlas) return
    this.updateAtlas(placements)
    const data: number[] = []
    let n = 0
    const aw = this.atlasSize.width
    const ah = this.atlasSize.height
    for (const p of placements) {
      const r = this.atlasRects.get(p.number)
      if (!r) continue
      data.push(p.x, p.y, p.w, p.h, p.cw, p.ch, r.x / aw, r.y / ah, (r.x + r.w) / aw, (r.y + r.h) / ah)
      n++
    }
    if (!n) return
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW)
    gl.activeTexture(gl.TEXTURE0 + ATLAS_UNIT)
    gl.bindTexture(gl.TEXTURE_2D, this.atlas)
    gl.uniform1i(this.loc.atlas, ATLAS_UNIT)
    gl.uniform2f(this.loc.size, canvasW, canvasH)
    gl.uniform1f(this.loc.css, cssScale)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n)
    gl.bindVertexArray(null)
    gl.disable(gl.BLEND)
  }

  /** Repack the atlas when the numbers on screen change. */
  private updateAtlas(placements: readonly LabelPlacement[]): void {
    const numbers: StormNumber[] = []
    const seen = new Set<StormNumber>()
    for (const p of placements) {
      if (!seen.has(p.number)) {
        seen.add(p.number)
        numbers.push(p.number)
      }
    }
    const same = numbers.length === this.atlasNumbers.length && numbers.every((x, i) => x === this.atlasNumbers[i])
    if (same) return
    const gl = this.gl
    const atlas = buildLabelAtlas(numbers)
    gl.bindTexture(gl.TEXTURE_2D, this.atlas)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, atlas.width, atlas.height, 0, gl.RED, gl.UNSIGNED_BYTE, atlas.data)
    this.atlasNumbers = numbers
    this.atlasRects = atlas.rects
    this.atlasSize = { width: atlas.width, height: atlas.height }
  }

  dispose(): void {
    const gl = this.gl
    if (gl.isContextLost()) return
    if (this.program) gl.deleteProgram(this.program)
    if (this.vao) gl.deleteVertexArray(this.vao)
    if (this.corners) gl.deleteBuffer(this.corners)
    if (this.instances) gl.deleteBuffer(this.instances)
    if (this.atlas) gl.deleteTexture(this.atlas)
    this.program = this.vao = this.corners = this.instances = this.atlas = null
    this.atlasNumbers = []
    this.atlasRects = new Map()
  }
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}
