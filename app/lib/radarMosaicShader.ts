// GLSL sources of the radar mosaic (radarMosaicGl.ts). The per-pixel rule is
// documented in radarMosaic.ts; mosaicPixel there is the CPU reference for the
// rain part below. The marking part follows radarAnnotations.ts.

import {
  ECHO_EDGE_BAND,
  MOSAIC_MAX_STATIONS,
  SMOOTH_EDGE_BAND,
  SMOOTH_EDGE_THRESHOLD,
} from './radarMosaic'
import {
  MARK_HALO_OPACITY,
  MARK_RED_GAIN,
  MARK_RED_INK_EDGE,
  MARK_INK_EDGE,
} from './radarAnnotations'

export const VERTEX_SHADER = `#version 300 es
const vec2 CORNERS[4] = vec2[4](
  vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0)
);
void main() {
  gl_Position = vec4(CORNERS[gl_VertexID], 0.0, 1.0);
}
`

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
precision highp sampler2D;

const int MAX_STATIONS = ${MOSAIC_MAX_STATIONS};

uniform sampler2DArray u_frames;   // R8 palette indices, one layer per frame
uniform sampler2D u_lut;           // 256x1 RGBA, texel k = colour of index k
uniform vec2 u_size;               // canvas size, device px
uniform float u_alpha;             // layer opacity
uniform int u_count;               // stations in use
uniform int u_smooth;              // 1: cubic B-spline contours, 0: bilinear
uniform vec4 u_disc[MAX_STATIONS]; // cx, cy (y down), radius, strength
uniform int u_layer[MAX_STATIONS]; // texture layer of each station's frame

// Markings: RG8 coverage per frame, R = black marking, G = red marking.
uniform sampler2DArray u_marks;
uniform int u_mark_layer[MAX_STATIONS]; // marks layer of each station, -1 for none
uniform int u_marks_on;                 // 1 when any station has markings to draw
uniform vec3 u_ink_black;
uniform vec3 u_ink_red;
uniform vec3 u_halo;                    // outline under the markings
// Per station: x = spread of the marking (uv), y = outline radius (uv), z = coverage gain, w = 1 to sample cubic.
uniform vec4 u_mark_geom[MAX_STATIONS];

out vec4 o_color;

// Palette index (0..255) of one texel of one layer.
float tap(ivec2 t, int layer) {
  return texelFetch(u_frames, ivec3(t, layer), 0).r * 255.0;
}

// Cubic B-spline weights for the taps at -1, 0, +1, +2 (bsplineWeights in radarMosaic.ts).
vec4 bsw(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  float u = 1.0 - t;
  return vec4(u * u * u, 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
}

// Directions for the spread of a marking (8 neighbours).
const vec2 MARK_DIRS[8] = vec2[8](
  vec2(1.0, 0.0), vec2(0.7071, 0.7071), vec2(0.0, 1.0), vec2(-0.7071, 0.7071),
  vec2(-1.0, 0.0), vec2(-0.7071, -0.7071), vec2(0.0, -1.0), vec2(0.7071, -0.7071)
);
// Coverage to ink: a smooth edge at the stroke's true edge (smoothstep on the spread coverage).
const float INK_LO = ${MARK_INK_EDGE[0].toFixed(3)};
const float INK_HI = ${MARK_INK_EDGE[1].toFixed(3)};
const float HALO_OPACITY = ${MARK_HALO_OPACITY.toFixed(3)};
const float RED_GAIN = ${MARK_RED_GAIN.toFixed(3)};
const float RED_LO = ${MARK_RED_INK_EDGE[0].toFixed(3)};
const float RED_HI = ${MARK_RED_INK_EDGE[1].toFixed(3)};

// Marking coverage at uv. Bilinear by default; when texels are bigger than a
// device px the cubic B-spline (4 bilinear fetches, the weights of bsw) is used,
// so the edges are smooth curves and not bilinear facets.
vec2 markAt(vec2 uv, int layer, bool cubic) {
  if (!cubic) return textureLod(u_marks, vec3(uv, float(layer)), 0.0).rg;
  vec2 sz = vec2(textureSize(u_marks, 0).xy);
  vec2 st = uv * sz - 0.5;
  vec2 base = floor(st);
  vec2 f = st - base;
  vec4 wx = bsw(f.x);
  vec4 wy = bsw(f.y);
  vec2 gx = vec2(wx.x + wx.y, wx.z + wx.w);
  vec2 gy = vec2(wy.x + wy.y, wy.z + wy.w);
  // Each pair of taps is one bilinear fetch, placed between its two texels by the weights.
  vec2 px = vec2(base.x - 1.0 + wx.y / gx.x, base.x + 1.0 + wx.w / gx.y) + 0.5;
  vec2 py = vec2(base.y - 1.0 + wy.y / gy.x, base.y + 1.0 + wy.w / gy.y) + 0.5;
  vec2 a = textureLod(u_marks, vec3(vec2(px.x, py.x) / sz, float(layer)), 0.0).rg;
  vec2 b = textureLod(u_marks, vec3(vec2(px.y, py.x) / sz, float(layer)), 0.0).rg;
  vec2 c = textureLod(u_marks, vec3(vec2(px.x, py.y) / sz, float(layer)), 0.0).rg;
  vec2 d = textureLod(u_marks, vec3(vec2(px.y, py.y) / sz, float(layer)), 0.0).rg;
  return (a * gx.x + b * gx.y) * gy.x + (c * gx.x + d * gx.y) * gy.y;
}

void main() {
  // gl_FragCoord is y-up; the station centres are y-down, like the page.
  vec2 p = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y);
  float bestScore = 0.0;
  int bestIndex = 0;
  float maxWeight = 0.0;

  for (int i = 0; i < MAX_STATIONS; i++) {
    if (i >= u_count) break;
    vec4 disc = u_disc[i];
    vec2 off = p - disc.xy;
    float d = length(off) / disc.z;
    if (d >= 1.0) continue;
    float w = disc.w; // hard circle: d < 1 is already checked above
    if (w <= 0.0) continue;

    // Position in the frame square, 0..1 on each side. Linear filtering
    // interpolates the index between source pixels; rounding below picks a
    // palette entry, so colours are never blended.
    vec2 uv = off / (2.0 * disc.z) + 0.5;
    int layer = u_layer[i];
    // The four nearest texels and the bilinear fractions.
    ivec2 edgeMax = ivec2(textureSize(u_frames, 0).xy) - 1;
    vec2 st = uv * vec2(edgeMax + 1) - 0.5;
    vec2 base = floor(st);
    vec2 f = st - base;
    float edgeAlpha;
    float echoIdx;
    if (u_smooth == 1) {
      // 4x4 footprint, cubic B-spline (smoothEchoSample in radarMosaic.ts).
      vec4 wx = bsw(f.x);
      vec4 wy = bsw(f.y);
      float presence = 0.0;
      float weighted = 0.0;
      for (int jy = 0; jy < 4; jy++) {
        for (int ix = 0; ix < 4; ix++) {
          ivec2 q = clamp(ivec2(base) + ivec2(ix - 1, jy - 1), ivec2(0), edgeMax);
          float tv = tap(q, layer);
          float tw = wx[ix] * wy[jy] * step(0.5, tv);
          presence += tw;
          weighted += tw * tv;
        }
      }
      edgeAlpha = smoothstep(${SMOOTH_EDGE_THRESHOLD.toFixed(4)} - ${SMOOTH_EDGE_BAND.toFixed(4)}, ${SMOOTH_EDGE_THRESHOLD.toFixed(4)} + ${SMOOTH_EDGE_BAND.toFixed(4)}, presence);
      if (edgeAlpha <= 0.0) continue;
      echoIdx = weighted / presence;
    } else {
      ivec2 p0 = clamp(ivec2(base), ivec2(0), edgeMax);
      ivec2 p1 = clamp(ivec2(base) + 1, ivec2(0), edgeMax);
      vec4 taps = vec4(
        tap(p0, layer),
        tap(ivec2(p1.x, p0.y), layer),
        tap(ivec2(p0.x, p1.y), layer),
        tap(p1, layer)
      );
      vec4 bw = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
      // Echo presence per tap (index 0 = no echo), and each tap's weight among echo taps.
      vec4 ew = bw * step(vec4(0.5), taps);
      // Presence: bilinear average of the echo mask. Alpha is a narrow smoothstep
      // around 0.5 (ECHO_EDGE_BAND in radarMosaic.ts), so the edge is sharp.
      float presence = dot(ew, vec4(1.0));
      edgeAlpha = smoothstep(0.5 - ${ECHO_EDGE_BAND.toFixed(4)}, 0.5 + ${ECHO_EDGE_BAND.toFixed(4)}, presence);
      if (edgeAlpha <= 0.0) continue;
      // Colour: the index averaged over the echo taps only, rounded to a palette entry.
      echoIdx = dot(ew, taps) / presence;
    }
    int v = int(floor(echoIdx + 0.5));
    if (v == 0) continue;

    float aS = edgeAlpha * w; // this station's alpha: presence x circle x strength
    maxWeight = max(maxWeight, aS);
    float score = float(v) * w;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = v;
    }
  }

  // Rain, premultiplied as the canvas expects.
  vec4 rain = vec4(0.0);
  if (bestIndex != 0) {
    vec3 rgb = texelFetch(u_lut, ivec2(bestIndex, 0), 0).rgb;
    float a = maxWeight * u_alpha;
    rain = vec4(rgb * a, a);
  }
  if (u_marks_on == 0) {
    o_color = rain;
    return;
  }

  // Markings do not need echo: barbs sit over clear air too. Per station in
  // its circle: the strongest coverage of the marking (spread only when the
  // stroke is thinner than the minimum on screen), and of the outline around
  // it, both times the station's strength and gain.
  float inkBlack = 0.0;
  float inkRed = 0.0;
  float halo = 0.0;
  for (int i = 0; i < MAX_STATIONS; i++) {
    if (i >= u_count) break;
    int ml = u_mark_layer[i];
    if (ml < 0) continue;
    vec4 disc = u_disc[i];
    vec2 off = p - disc.xy;
    if (length(off) >= disc.z) continue;
    vec4 geom = u_mark_geom[i];
    bool cubic = geom.w > 0.5;
    vec2 uv = off / (2.0 * disc.z) + 0.5;
    vec2 c = markAt(uv, ml, cubic);
    vec2 l = c;
    if (geom.x > 0.0) {
      for (int k = 0; k < 8; k++) {
        l = max(l, markAt(uv + MARK_DIRS[k] * geom.x, ml, cubic));
      }
    }
    vec2 h = c;
    for (int k = 0; k < 8; k++) {
      h = max(h, markAt(uv + MARK_DIRS[k] * geom.y, ml, cubic));
    }
    inkBlack = max(inkBlack, min(l.r * geom.z, 1.0) * disc.w);
    inkRed = max(inkRed, min(l.g * geom.z * RED_GAIN, 1.0) * disc.w);
    halo = max(halo, min(max(h.r, h.g) * geom.z, 1.0) * disc.w);
  }

  // Composite over the rain: outline, then black markings, then red numbers.
  float aHalo = smoothstep(INK_LO, INK_HI, halo) * HALO_OPACITY;
  float aBlack = smoothstep(INK_LO, INK_HI, inkBlack);
  float aRed = smoothstep(RED_LO, RED_HI, inkRed);
  vec4 acc = rain * (1.0 - aHalo) + vec4(u_halo * aHalo, aHalo);
  acc = acc * (1.0 - aBlack) + vec4(u_ink_black * aBlack, aBlack);
  acc = acc * (1.0 - aRed) + vec4(u_ink_red * aRed, aRed);
  o_color = acc;
}
`
