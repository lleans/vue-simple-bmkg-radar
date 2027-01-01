// Routes a frame URL through the CORS-enabled wsrv.nl proxy when the proxy
// hands back the upstream bucket URL directly.
//
// Why: at full resolution (zoom 8 and above) the proxy returns the bucket URL
// itself. The bucket allows only localhost:3000 in access-control-allow-origin,
// so the WebGL mosaic cannot read those pixels and falls back to Canvas2D.
// The lower resolutions already come through wsrv with access-control-allow-origin: *.
//
// output=png keeps the palette pixels exact. The default webp output is lossy,
// and the mosaic maps colours to the legend. wsrv returns the full 4084 px
// frame when no `w` is given.

export const CORS_FRAME_HOST = 'wsrv.nl'

export interface RoutableFrame {
  url: string
  url_original?: string
}

export function corsReadableFrameUrl(url: string): string {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return url
  }
  if (host === CORS_FRAME_HOST) return url
  return `https://${CORS_FRAME_HOST}/?url=${encodeURIComponent(url)}&output=png&n=-1`
}

/**
 * The frame with its url routed through wsrv. The original URL is kept as
 * url_original, so a failed wsrv load still falls back to the bucket.
 * Frames already on wsrv are returned unchanged.
 */
export function withCorsReadableFrame<T extends RoutableFrame>(frame: T): T {
  if (!frame.url) return frame
  const routed = corsReadableFrameUrl(frame.url)
  if (routed === frame.url) return frame
  return { ...frame, url: routed, url_original: frame.url_original ?? frame.url }
}

/**
 * wsrv URL for a PNG of `source`. output=png keeps the palette pixels exact,
 * and `w` (when given) is the same for both images of a pair, so both are
 * resampled identically and differ only where the markings are.
 */
export function wsrvPngUrl(source: string, w: number | null): string {
  const size = w === null ? '' : `&w=${w}`
  return `https://${CORS_FRAME_HOST}/?url=${encodeURIComponent(source)}${size}&output=png&n=-1`
}

/**
 * The frame's source (bucket) URL with its product path segment swapped, or
 * null when the segment is not there. Inside wsrv URLs the slashes are %2F,
 * so both forms are matched; the segment must be the whole folder name.
 */
function swapProductSegment(source: string, code: string, rainCode: string): string | null {
  const re = new RegExp(`(^|/|%2F)${code}(/|%2F)`)
  if (!re.test(source)) return null
  return source.replace(re, `$1${rainCode}$2`)
}

export interface PairableFrame extends RoutableFrame {
  annotated_url?: string
}

/**
 * A combined product frame (CMAXHWIND, CAPPI010HWIND, ...) split in two: `url`
 * is the plain product's image (the rain, which the mosaic draws), and
 * `annotated_url` is the combined image (rain plus markings). The plain image
 * is the combined one with the product folder swapped, so no second API call
 * is needed. Both are read through wsrv as PNG and at the same width.
 *
 * w=512 is raised to w=1024: at 512 the barbs come out ragged. w=256 stays.
 * A numbered product (see radarProducts.ts) has no w above 256: its numbers
 * need the full-size image.
 * url_original is dropped: the bucket fallback cannot be read by WebGL.
 * A frame whose URL has no such folder is returned unchanged.
 */
export function pairWithRain<T extends PairableFrame>(frame: T, code: string, rainCode: string, numbered = false): T {
  if (!frame.url) return frame
  let source = frame.url
  let w: number | null = null
  try {
    const u = new URL(frame.url)
    if (u.hostname === CORS_FRAME_HOST) {
      source = u.searchParams.get('url') ?? ''
      const ws = u.searchParams.get('w')
      w = ws ? Number(ws) : null
    }
  } catch {
    return frame
  }
  if (!source) return frame
  const rainSource = swapProductSegment(source, code, rainCode)
  if (rainSource === null) return frame
  // A numbered product is read at full size (no w) whenever its markings show,
  // so the numbers survive; both images then go through the same downscale.
  if (numbered && w !== 256) w = null
  else if (w === 512) w = 1024
  const out: T = { ...frame, url: wsrvPngUrl(rainSource, w), annotated_url: wsrvPngUrl(source, w) }
  delete out.url_original
  return out
}

/**
 * A frame as the app keeps it: paired with its plain image when the product
 * has one (see pairWithRain), otherwise routed through wsrv for CORS.
 */
export function routeFrame<T extends PairableFrame>(
  frame: T,
  code: string,
  rainFrom: string | undefined,
  numbered = false,
): T {
  return rainFrom ? pairWithRain(frame, code, rainFrom, numbered) : withCorsReadableFrame(frame)
}
