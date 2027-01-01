import { describe, it, expect } from 'vitest'
import { CORS_FRAME_HOST, corsReadableFrameUrl, pairWithRain, routeFrame, withCorsReadableFrame } from './radarFrameUrl'

const BUCKET = 'https://darma-bucket-proxy.lleans.dev/nowcast/Surabaya/CMAX/SBY-20261128-0635.png'
const CAPPI_BUCKET = 'https://darma-bucket-proxy.lleans.dev/nowcast/Surabaya/CAPPI010HWIND/SBY-20261231-1220.png'

describe('corsReadableFrameUrl', () => {
  it('routes a bucket URL through wsrv as PNG with no resize parameter', () => {
    const out = corsReadableFrameUrl(BUCKET)
    const u = new URL(out)
    expect(u.hostname).toBe(CORS_FRAME_HOST)
    expect(u.searchParams.get('url')).toBe(BUCKET)
    expect(u.searchParams.get('output')).toBe('png')
    expect(u.searchParams.has('w')).toBe(false)
  })

  it('leaves a URL that is already on wsrv unchanged', () => {
    const wsrv = 'https://wsrv.nl/?url=https%3A%2F%2Fx%2Fa.png&w=1024&output=webp&n=-1'
    expect(corsReadableFrameUrl(wsrv)).toBe(wsrv)
  })

  it('returns an unparseable URL unchanged', () => {
    expect(corsReadableFrameUrl('not a url')).toBe('not a url')
  })
})

describe('withCorsReadableFrame', () => {
  it('keeps the bucket URL as url_original so a failed load can still fall back', () => {
    const f = withCorsReadableFrame({ url: BUCKET, time_utc: 't', forecast_offset_minutes: null })
    expect(f.url_original).toBe(BUCKET)
    expect(new URL(f.url).hostname).toBe(CORS_FRAME_HOST)
    expect(f.time_utc).toBe('t')
  })

  it('keeps an existing url_original', () => {
    const f = withCorsReadableFrame({ url: BUCKET, url_original: 'orig' })
    expect(f.url_original).toBe('orig')
  })

  it('returns a frame already on wsrv as the same object', () => {
    const f = { url: 'https://wsrv.nl/?url=x&output=webp&n=-1', url_original: 'orig' }
    expect(withCorsReadableFrame(f)).toBe(f)
  })
})

const CMAXHWIND_BUCKET = 'https://darma-bucket-proxy.lleans.dev/nowcast/Surabaya/CMAXHWIND/SBY-20261231-1232.png'
const CMAX_BUCKET = 'https://darma-bucket-proxy.lleans.dev/nowcast/Surabaya/CMAX/SBY-20261231-1232.png'

function srcOf(url: string): string {
  return new URL(url).searchParams.get('url') ?? ''
}

describe('pairWithRain', () => {
  it('full resolution: rain is the plain product, annotated is the combined one, both as PNG through wsrv', () => {
    const f = pairWithRain({ url: CMAXHWIND_BUCKET, url_original: undefined, time_utc: 't', forecast_offset_minutes: null }, 'CMAXHWIND', 'CMAX')
    expect(new URL(f.url).hostname).toBe(CORS_FRAME_HOST)
    expect(srcOf(f.url)).toBe(CMAX_BUCKET)
    expect(srcOf(f.annotated_url!)).toBe(CMAXHWIND_BUCKET)
    expect(new URL(f.url).searchParams.get('output')).toBe('png')
    expect(new URL(f.annotated_url!).searchParams.get('output')).toBe('png')
    expect(f.time_utc).toBe('t')
  })

  it('raises w=512 to w=1024 on both images, the same width', () => {
    const wsrv = corsReadableFrameUrl(CMAXHWIND_BUCKET).replace('output=png', 'w=512&output=webp')
    const f = pairWithRain({ url: wsrv, url_original: 'orig' }, 'CMAXHWIND', 'CMAX')
    expect(new URL(f.url).searchParams.get('w')).toBe('1024')
    expect(new URL(f.annotated_url!).searchParams.get('w')).toBe('1024')
    expect(srcOf(f.url)).toBe(CMAX_BUCKET)
  })

  it('leaves w=256 alone', () => {
    const wsrv = `https://wsrv.nl/?url=${encodeURIComponent(CAPPI_BUCKET)}&w=256&output=webp&n=-1`
    const f = pairWithRain({ url: wsrv }, 'CAPPI010HWIND', 'CAPPI010')
    expect(new URL(f.url).searchParams.get('w')).toBe('256')
    expect(new URL(f.annotated_url!).searchParams.get('w')).toBe('256')
  })

  it('drops url_original on a paired frame', () => {
    const f = pairWithRain({ url: CMAXHWIND_BUCKET, url_original: CMAXHWIND_BUCKET }, 'CMAXHWIND', 'CMAX')
    expect('url_original' in f).toBe(false)
  })

  it('returns the frame unchanged when the product folder is not in the URL', () => {
    const frame = { url: CMAX_BUCKET }
    expect(pairWithRain(frame, 'CMAXHWIND', 'CMAX')).toBe(frame)
  })

  it('does not match a code that is only part of a folder name', () => {
    const frame = { url: 'https://x.example/nowcast/Surabaya/CMAXHWINDX/SBY.png' }
    expect(pairWithRain(frame, 'CMAXHWIND', 'CMAX')).toBe(frame)
  })

  it('returns a frame without a URL unchanged', () => {
    const frame = { url: '' }
    expect(pairWithRain(frame, 'CMAXHWIND', 'CMAX')).toBe(frame)
  })

  it('pairs a CAPPI product with its own rain folder', () => {
    const f = pairWithRain({ url: CAPPI_BUCKET }, 'CAPPI010HWIND', 'CAPPI010')
    expect(srcOf(f.url)).toBe('https://darma-bucket-proxy.lleans.dev/nowcast/Surabaya/CAPPI010/SBY-20261231-1220.png')
  })
})

describe('routeFrame', () => {
  it('pairs a product that has rainFrom', () => {
    const f = routeFrame({ url: CMAXHWIND_BUCKET }, 'CMAXHWIND', 'CMAX')
    expect(f.annotated_url).toBeDefined()
  })

  it('only routes through wsrv for a plain product', () => {
    const f = routeFrame({ url: CMAX_BUCKET, url_original: 'orig' }, 'CMAX', undefined)
    expect(f.annotated_url).toBeUndefined()
    expect(f.url_original).toBe('orig')
    expect(new URL(f.url).hostname).toBe(CORS_FRAME_HOST)
  })
})

describe('numbered products (CMAXSSA)', () => {
  const SSA_BUCKET = 'https://darma-bucket-proxy.lleans.dev/nowcast/Jakarta/CMAXSSA/JAK-20261231-1241.png'
  const wsrvOf = (src: string, w: string | null) => {
    const size = w === null ? '' : `&w=${w}`
    return `https://${CORS_FRAME_HOST}/?url=${encodeURIComponent(src)}${size}&output=png&n=-1`
  }
  const CMAX_JAK = 'https://darma-bucket-proxy.lleans.dev/nowcast/Jakarta/CMAX/JAK-20261231-1241.png'

  it('reads both images at full size (no w) when the markings show', () => {
    const f = pairWithRain({ url: wsrvOf(SSA_BUCKET, '1024') }, 'CMAXSSA', 'CMAX', true)
    expect(f.url).toBe(wsrvOf(CMAX_JAK, null))
    expect(f.annotated_url).toBe(wsrvOf(SSA_BUCKET, null))
  })

  it('reads the bucket URL (full resolution) at full size too', () => {
    const f = routeFrame({ url: SSA_BUCKET }, 'CMAXSSA', 'CMAX', true)
    expect(f.annotated_url).toBe(wsrvOf(SSA_BUCKET, null))
    expect(f.url).toBe(wsrvOf(CMAX_JAK, null))
  })

  it('keeps the low resolution (w=256, markings hidden) as it is', () => {
    const f = pairWithRain({ url: wsrvOf(SSA_BUCKET, '256') }, 'CMAXSSA', 'CMAX', true)
    expect(f.annotated_url).toBe(wsrvOf(SSA_BUCKET, '256'))
    expect(f.url).toBe(wsrvOf(CMAX_JAK, '256'))
  })

  it('leaves a product without the flag at its size', () => {
    const f = pairWithRain({ url: wsrvOf(SSA_BUCKET, '1024') }, 'CMAXSSA', 'CMAX')
    expect(f.annotated_url).toBe(wsrvOf(SSA_BUCKET, '1024'))
  })
})
