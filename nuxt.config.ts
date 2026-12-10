import tailwindcss from '@tailwindcss/vite'
import {
  OG_IMAGE_ALT,
  OG_IMAGE_URL,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
  jsonLdScript,
} from './app/lib/seo'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  app: {
    head: {
      title: SITE_TITLE,
      htmlAttrs: {
        lang: 'en',
      },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'description', content: SITE_DESCRIPTION },
        { name: 'theme-color', content: '#020617' },
        // Lets Google show full-size image previews and long snippets.
        { name: 'robots', content: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1' },
        { name: 'application-name', content: SITE_NAME },
        // Open Graph: link previews in chat apps, social networks and AI tools.
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: SITE_NAME },
        { property: 'og:title', content: SITE_TITLE },
        { property: 'og:description', content: SITE_DESCRIPTION },
        { property: 'og:url', content: `${SITE_URL}/` },
        { property: 'og:locale', content: 'en_US' },
        { property: 'og:image', content: OG_IMAGE_URL },
        { property: 'og:image:type', content: 'image/png' },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { property: 'og:image:alt', content: OG_IMAGE_ALT },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:title', content: SITE_TITLE },
        { name: 'twitter:description', content: SITE_DESCRIPTION },
        { name: 'twitter:image', content: OG_IMAGE_URL },
        { name: 'twitter:image:alt', content: OG_IMAGE_ALT },
      ],
      link: [
        // One canonical address, so the *.pages.dev copy of the site is not
        // indexed as a duplicate.
        { rel: 'canonical', href: `${SITE_URL}/` },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
        { rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
        { rel: 'manifest', href: '/manifest.webmanifest' },
      ],
      script: [
        // Structured data (WebSite, WebApplication, Dataset, FAQPage).
        { type: 'application/ld+json', innerHTML: jsonLdScript(), tagPriority: 'low' },
      ],
    },
  },
  // Dev-only. Nuxt DevTools adds a client-side overlay and bundle weight,
  // which must not ship to a static deploy.
  //
  // `import.meta.dev` is the Vite/Nuxt flag and is resolved correctly by both
  // `nuxt dev` and `nuxt generate`. Do NOT use process.env.NODE_ENV here: it
  // is unset in both modes, so that check is always true and would enable
  // devtools in production too.
  devtools: { enabled: import.meta.dev },
  // Pin the Nitro preset. Cloudflare sets CF_PAGES in its build, which makes
  // Nitro auto-select `cloudflare-pages-static` and write to `dist/` instead
  // of `.output/public/`. The output directory must not depend on the host.
  nitro: { preset: 'static' },
  css: ['~/assets/css/main.css'],
  vite: {
    plugins: [
      tailwindcss()
    ],
    // EXCLUDE maplibre-gl from Vite pre-bundling: it constructs its
    // worker URL as `new URL('./maplibre-gl-worker.mjs', import.meta.url)`.
    // Pre-bundling moves the entry into node_modules/.cache/vite/... where
    // the sibling worker file does not exist, so the Web Worker fails to
    // load ("Worker failed to load") and the map renders black.
    optimizeDeps: {
      exclude: ['maplibre-gl']
    },
    ssr: {
      noExternal: ['maplibre-gl']
    }
  },
  runtimeConfig: {
    public: {
      // The BMKG proxy that serves station metadata and frame URLs. It sends
      // `access-control-allow-origin: *`, so a static deploy can call it
      // from any origin without a CORS proxy.
      darmaProxyBase: 'https://darma-proxy.lleans.dev'
    }
  },
  colorMode: {
    classSuffix: ''
  },
  shadcn: {
    prefix: '',
    componentDir: '@/components/ui'
  },
  icon: {
    provider: 'server',
    serverBundle: 'local',
    fallbackToApi: false,
  },
  modules: [
    '@nuxt/eslint',
    '@nuxt/hints',
    '@nuxtjs/color-mode',
    '@nuxt/fonts',
    '@nuxt/icon',
    '@nuxt/devtools',
    'shadcn-nuxt'
  ]
})
