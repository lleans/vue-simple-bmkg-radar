// Guards the SEO surface: the shared constants, the JSON-LD, and the static
// files in public/ that repeat the domain. If the domain changes in one place
// and not the others, this fails.
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  FAQ,
  OG_IMAGE_URL,
  SITE_DESCRIPTION,
  SITE_TITLE,
  SITE_URL,
  buildJsonLd,
  jsonLdScript,
} from './seo'

const publicFile = (name: string) => fileURLToPath(new URL(`../../public/${name}`, import.meta.url))
const readPublic = (name: string) => readFileSync(publicFile(name), 'utf8')

describe('site constants', () => {
  it('uses an https origin with no trailing slash', () => {
    expect(SITE_URL).toMatch(/^https:\/\/[^/]+$/)
  })

  it('keeps the title and description inside what Google shows', () => {
    expect(SITE_TITLE.length).toBeLessThanOrEqual(65)
    expect(SITE_DESCRIPTION.length).toBeLessThanOrEqual(160)
  })

  it('puts the OG image on the site origin', () => {
    expect(OG_IMAGE_URL).toBe(`${SITE_URL}/og-image.png`)
  })
})

describe('FAQ', () => {
  it('has unique, non-empty questions and answers', () => {
    expect(FAQ.length).toBeGreaterThan(0)
    expect(new Set(FAQ.map(f => f.q)).size).toBe(FAQ.length)
    for (const f of FAQ) {
      expect(f.q.trim()).not.toBe('')
      expect(f.a.trim()).not.toBe('')
    }
  })
})

describe('JSON-LD', () => {
  const graph = buildJsonLd()['@graph']
  const byType = (t: string) => graph.find(n => n['@type'] === t)

  it('contains the four expected nodes', () => {
    expect(graph.map(n => n['@type']).sort()).toEqual(['Dataset', 'FAQPage', 'WebApplication', 'WebSite'])
  })

  it('serialises to valid JSON that cannot close the script tag', () => {
    const text = jsonLdScript()
    expect(text).not.toContain('<')
    expect(JSON.parse(text)['@graph']).toHaveLength(graph.length)
  })

  it('mirrors the visible FAQ exactly', () => {
    const entities = byType('FAQPage')!.mainEntity as { name: string, acceptedAnswer: { text: string } }[]
    expect(entities.map(e => [e.name, e.acceptedAnswer.text])).toEqual(FAQ.map(f => [f.q, f.a]))
  })

  it('credits BMKG as the data creator and links the app to the dataset', () => {
    const dataset = byType('Dataset')!
    expect((dataset.creator as { alternateName: string }).alternateName).toBe('BMKG')
    expect((byType('WebApplication')!.isBasedOn as { '@id': string })['@id']).toBe(dataset['@id'])
  })

  it('only references @ids that exist in the graph or on BMKG', () => {
    const ids = new Set(graph.map(n => n['@id']))
    const sourceOrg = (byType('WebApplication')!.sourceOrganization as { '@id': string })['@id']
    const bmkgId = (byType('Dataset')!.creator as { '@id': string })['@id']
    expect(sourceOrg).toBe(bmkgId)
    expect(ids.has((byType('WebApplication')!.isBasedOn as { '@id': string })['@id'])).toBe(true)
  })
})

describe('static files in public/', () => {
  it('robots.txt allows crawling and points at the sitemap', () => {
    const robots = readPublic('robots.txt')
    expect(robots).toMatch(/^Allow: \/$/m)
    expect(robots).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`)
    expect(robots).not.toMatch(/^Disallow:\s*\/\s*$/m)
  })

  it('sitemap.xml lists the canonical homepage', () => {
    const sitemap = readPublic('sitemap.xml')
    expect(sitemap).toContain(`<loc>${SITE_URL}/</loc>`)
    expect(sitemap).toContain('http://www.sitemaps.org/schemas/sitemap/0.9')
  })

  it('llms.txt starts with a title and names the canonical URL', () => {
    const llms = readPublic('llms.txt')
    expect(llms.startsWith('# ')).toBe(true)
    expect(llms).toContain(`${SITE_URL}/`)
    expect(llms).not.toMatch(/https:\/\/(?!darma-radar\.lleans\.dev|www\.bmkg\.go\.id|github\.com\/lleans|openfreemap)[^\s)]+/)
  })

  it('manifest.webmanifest is valid JSON in English', () => {
    const manifest = JSON.parse(readPublic('manifest.webmanifest'))
    expect(manifest.lang).toBe('en')
    expect(manifest.start_url).toBe('/')
    for (const icon of manifest.icons) {
      expect(existsSync(publicFile(icon.src.slice(1)))).toBe(true)
    }
  })

  it('og-image.png is a 1200x630 PNG', () => {
    const png = readFileSync(publicFile('og-image.png'))
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
    // IHDR: width at byte 16, height at byte 20.
    expect(png.readUInt32BE(16)).toBe(1200)
    expect(png.readUInt32BE(20)).toBe(630)
  })
})
