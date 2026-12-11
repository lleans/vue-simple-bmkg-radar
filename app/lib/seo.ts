// Single source of truth for everything a search engine or an AI answer
// engine reads about this site: the canonical URL, the page title and
// description, and the JSON-LD built from them.
//
// nuxt.config.ts imports this file, so the values below end up in the static
// HTML at build time.
//
// Plain TypeScript with no Nuxt or Vue imports: nuxt.config.ts loads it before
// Nuxt exists.
// Where the site lives. If the domain ever changes, change it here and in
// public/robots.txt, public/sitemap.xml and public/llms.txt (seo.test.ts fails
// when they disagree).
export const SITE_URL = 'https://darma-radar.lleans.dev'
export const SITE_NAME = 'BMKG Radar Viewer'

// ~60 characters keeps Google from truncating the title in results.
export const SITE_TITLE = 'Live BMKG Weather Radar Map for Indonesia | BMKG Radar Viewer'
// Keep under 160 characters so the snippet is not cut off.
export const SITE_DESCRIPTION = 'Free live weather radar map for Indonesia. See real-time rain from BMKG’s SI-DARMA radar stations, replay the last hour and browse 48 hours of archive.'

export const OG_IMAGE_URL = `${SITE_URL}/og-image.png`
export const OG_IMAGE_ALT = 'Live weather radar map of Indonesia with BMKG radar station reflectivity frames.'

export const BMKG_RADAR_URL = 'https://www.bmkg.go.id/cuaca/radar/Indonesia'
export const BMKG_URL = 'https://www.bmkg.go.id'
export const REPO_URL = 'https://github.com/lleans/vue-simple-bmkg-radar'

type JsonLdNode = Record<string, unknown>

/** The structured data for the page, as one linked @graph. */
export function buildJsonLd(): { '@context': string, '@graph': JsonLdNode[] } {
  const bmkg = {
    '@type': 'GovernmentOrganization',
    '@id': `${BMKG_URL}/#organization`,
    name: 'Badan Meteorologi, Klimatologi, dan Geofisika (BMKG)',
    alternateName: 'BMKG',
    url: BMKG_URL,
  }

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: `${SITE_URL}/`,
        name: SITE_NAME,
        description: SITE_DESCRIPTION,
        inLanguage: 'en',
      },
      {
        '@type': 'WebApplication',
        '@id': `${SITE_URL}/#app`,
        url: `${SITE_URL}/`,
        name: SITE_NAME,
        description: SITE_DESCRIPTION,
        applicationCategory: 'UtilitiesApplication',
        applicationSubCategory: 'Weather radar',
        operatingSystem: 'Any',
        browserRequirements: 'Requires JavaScript',
        inLanguage: 'en',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        isBasedOn: { '@id': `${SITE_URL}/#dataset` },
        sourceOrganization: { '@id': bmkg['@id'] },
        codeRepository: REPO_URL,
      },
      {
        '@type': 'Dataset',
        '@id': `${SITE_URL}/#dataset`,
        name: 'BMKG SI-DARMA weather radar frames for Indonesia',
        description: 'Weather radar reflectivity, rainfall and forecast frames from the radar stations of BMKG, published through its SI-DARMA radar integration system. The frames are BMKG’s; this site only displays them.',
        url: BMKG_RADAR_URL,
        creator: bmkg,
        keywords: ['weather radar', 'Indonesia', 'BMKG', 'SI-DARMA', 'reflectivity', 'dBZ', 'rainfall', 'nowcast'],
        spatialCoverage: { '@type': 'Place', name: 'Indonesia' },
        isAccessibleForFree: true,
        inLanguage: 'en',
      },
    ],
  }
}

/**
 * The JSON-LD as the string that goes inside the <script> tag. `<` is escaped
 * so no text in the data can ever close the script element early.
 */
export function jsonLdScript(): string {
  return JSON.stringify(buildJsonLd()).replace(/</g, '\\u003c')
}
