// Single source of truth for everything a search engine or an AI answer
// engine reads about this site: the canonical URL, the page title and
// description, the FAQ shown on the page, and the JSON-LD built from them.
//
// nuxt.config.ts imports this file, so the values below end up in the static
// HTML at build time. The FAQ is rendered on the page by RadarAboutSection and
// is also the FAQPage JSON-LD, so the visible text and the markup cannot drift.
//
// Plain TypeScript with no Nuxt or Vue imports: nuxt.config.ts loads it before
// Nuxt exists.
import { RADAR_INTENSITY_BANDS, RADAR_PRODUCTS } from '../composables/radarProducts'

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

export interface FaqItem {
  q: string
  a: string
}

const bandSummary = RADAR_INTENSITY_BANDS
  .map(b => `${b.label} (${b.dbz}, ${b.mmh})`)
  .join('; ')

// Written to be quoted: each answer stands on its own, in plain sentences, and
// states only what the app and the BMKG data actually do.
export const FAQ: readonly FaqItem[] = [
  {
    q: 'What is BMKG Radar Viewer?',
    a: 'BMKG Radar Viewer is a free web map that puts the live weather radar frames of Indonesia’s BMKG radar stations on one map, so you can see where it is raining across the archipelago right now.',
  },
  {
    q: 'Is this an official BMKG website?',
    a: 'No. It is an independent viewer. The radar imagery and product descriptions are BMKG’s work. For official weather warnings and forecasts, use BMKG’s own channels at bmkg.go.id.',
  },
  {
    q: 'Where does the radar data come from?',
    a: 'From BMKG’s SI-DARMA radar integration system, which collects the scans of the BMKG radar stations and publishes them as image products. The basemap is OpenFreeMap with OpenStreetMap data.',
  },
  {
    q: 'How often is the radar updated?',
    a: 'Each station scans on its own schedule, roughly every 5 to 10 minutes. The map plays the stations on a shared 5-minute timeline, matching each one to its closest observation.',
  },
  {
    q: 'How far can one radar station see?',
    a: 'The dashed ring around each station marks about 240 km of coverage. C-band radars reach roughly 150 to 250 km; X-band radars reach less but resolve smaller raindrops better. Nothing outside a ring is measured by that station.',
  },
  {
    q: 'What do the radar colours mean?',
    a: `Colour shows how much energy the rain sends back to the radar, in dBZ. The higher the value, the heavier the rain. BMKG’s five classes are: ${bandSummary}.`,
  },
  {
    q: 'Can I see rain from earlier today or yesterday?',
    a: 'Yes. The timeline replays the previous hour frame by frame, and Archive mode lets you pick a date and a window within the last 48 hours.',
  },
  {
    q: 'Which radar products can I view?',
    a: `${RADAR_PRODUCTS.length} products: column maximum reflectivity (CMAX), altitude slices (CAPPI), surface rainfall intensity, rain accumulated over 1, 6, 12 and 24 hours, and nowcast and rain forecast products. Choose one from the Product menu on the map.`,
  },
  {
    q: 'Does it cost anything or need an account?',
    a: 'No. It is free, needs no sign-up, and runs entirely in your browser.',
  },
]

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
      {
        '@type': 'FAQPage',
        '@id': `${SITE_URL}/#faq`,
        url: `${SITE_URL}/`,
        inLanguage: 'en',
        mainEntity: FAQ.map(item => ({
          '@type': 'Question',
          name: item.q,
          acceptedAnswer: { '@type': 'Answer', text: item.a },
        })),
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
