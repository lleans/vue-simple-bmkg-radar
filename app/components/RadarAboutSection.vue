<script setup lang="ts">
import { computed } from 'vue'
import { CalendarClock, CloudRain, CloudSunRain, Layers, MapPin, Play, Radar, Slice } from '@lucide/vue'
import { RADAR_PRODUCTS, RADAR_REFLECTIVITY_CLASSES, bandsFor, bandsForProduct } from '~/composables/radarProducts'

const props = defineProps<{ product: string }>()

// A crop of the real map with one station's reflectivity frame drawn over it
// and its 240 km coverage ring marked. Built from the same map the user sees,
// so the example cannot drift from reality.
// Two renders of the same crop: the dark basemap and the light one. The page
// shows whichever matches the app theme (the `dark` class on <html>).
const EXAMPLE_FRAME_DARK = '/images/radar-frame-example.png'
const EXAMPLE_FRAME_LIGHT = '/images/radar-frame-example-light.png'

const current = computed(() => RADAR_PRODUCTS.find(p => p.code === props.product) ?? RADAR_PRODUCTS[0]!)

// The five BMKG intensity classes, each with the exact colour blocks the
// frames are painted with, so the table matches the legend on the map.
const rows = computed(() =>
  RADAR_REFLECTIVITY_CLASSES.map((band, i) => {
    // Rain totals have no classes, so the table keeps the reflectivity colours.
    const scale = bandsForProduct(current.value)[i] ?? bandsFor('reflectivity')[i]
    return { ...band, colors: scale?.colors ?? [] }
  }),
)

// Plain-language version of the product catalogue. BMKG's full wording stays
// in radarProducts.ts and shows in the map's product picker; this page only
// says what each product is for. `codes` are the product codes a row covers,
// so the one being viewed can be highlighted.
const productGroups = [
  {
    id: 'reflectivity',
    icon: Radar,
    title: 'Reflectivity',
    about: 'How hard it rains',
    rows: [
      { label: 'CMAX', codes: ['CMAX'], text: 'Strongest echo above each point. Default.' },
      { label: 'CMAXHWIND', codes: ['CMAXHWIND'], text: 'CMAX plus wind barbs' },
      { label: 'CMAXSSA', codes: ['CMAXSSA'], text: 'CMAX plus storm cells' },
    ],
  },
  {
    id: 'cappi',
    icon: Layers,
    title: 'Altitude slices',
    about: 'Rain at one fixed height',
    rows: [
      { label: 'CAPPI005', codes: ['CAPPI005'], text: '0.5 km up' },
      { label: 'CAPPI005HWIND', codes: ['CAPPI005HWIND'], text: '0.5 km up, plus wind' },
      { label: 'CAPPI010', codes: ['CAPPI010'], text: '1 km up' },
      { label: 'CAPPI010HWIND', codes: ['CAPPI010HWIND'], text: '1 km up, plus wind' },
    ],
  },
  {
    id: 'rain',
    icon: CloudRain,
    title: 'Rainfall',
    about: 'How much water falls',
    rows: [
      { label: 'SRI', codes: ['SRI'], text: 'Right now, in mm/h' },
      { label: 'PAC01H–24H', codes: ['PAC01H', 'PAC06H', 'PAC12H', 'PAC24H'], text: 'Total of the last 1, 6, 12 or 24 hours' },
    ],
  },
  {
    id: 'forecast',
    icon: CloudSunRain,
    title: 'Forecast',
    about: 'The next hours',
    rows: [
      { label: 'STEPS', codes: ['STEPS'], text: 'Storm echoes for the next 1–3 hours' },
      { label: 'QPF', codes: ['QPF'], text: 'Expected rainfall total' },
    ],
    note: 'A prediction, not an observation.',
  },
] as const

const tips = [
  { icon: Play, title: 'Play the last hour', description: 'Drag the slider to any moment.' },
  { icon: CalendarClock, title: 'Go back further', description: 'Archive holds the last 48 hours.' },
  { icon: Slice, title: 'VCUT', description: 'Turn it on, then tap two points for a side view: dBZ by height.' },
  { icon: MapPin, title: 'Rain Point', description: 'Turn it on, then tap a spot for its rain through the day.' },
]

const sources = [
  { title: '46 radar sites', description: 'Each BMKG site scans the sky every 5–10 minutes and measures how much rain echoes back.' },
  { title: 'SI-DARMA', description: 'BMKG’s system collects the scans and publishes them as images: reflectivity, rain rate, totals and forecasts.' },
  { title: 'Closest scan in time', description: 'Sites scan on their own schedules. Each one shows its scan closest to the selected time.' },
]

const photos = [
  { src: '/images/radar-tower-station.jpeg', width: 495, height: 619, alt: 'BMKG radar tower with a round radome on top', title: 'Radar tower', description: 'Fixed BMKG station with a weather radome.' },
  { src: '/images/radar-dish-scanning.jpeg', width: 516, height: 387, alt: 'Radar antenna with two dishes', title: 'Doppler antenna', description: 'Two rotating dishes inside the radome. Measures radial velocity.' },
  { src: '/images/radar-mcrc-mobile.webp', width: 1200, height: 2133, alt: 'BMKG mobile weather radar truck', title: 'MCRC mobile unit', description: 'Mobil Cuaca Respon Cepat, for emergencies and targeted monitoring.' },
]
</script>

<template>
  <section class="relative border-t border-border/50 bg-background">
    <div class="mx-auto max-w-6xl space-y-16 px-6 py-20 sm:py-28">
      <div class="space-y-12">
        <div class="max-w-3xl">
          <h1 class="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
            Live weather radar for Indonesia
          </h1>
          <p class="mt-4 text-base leading-relaxed text-muted-foreground">
            Every circle on the map is one BMKG radar station. The colours inside are the rain in
            its last scan, from light blue for very light to red for very heavy.
          </p>
        </div>

        <!-- One station on the real map, with its coverage ring. -->
        <figure class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center">
          <div class="relative overflow-hidden rounded-2xl border border-border/60 bg-muted/30">
            <img
              :src="EXAMPLE_FRAME_LIGHT"
              width="900"
              height="900"
              alt="Radar map of East Java: one station's rain in blue and green, inside a dashed circle that marks its 240 km range."
              class="block w-full dark:hidden"
              loading="lazy"
              decoding="async"
            >
            <img
              :src="EXAMPLE_FRAME_DARK"
              width="900"
              height="900"
              alt=""
              aria-hidden="true"
              class="hidden w-full dark:block"
              loading="lazy"
              decoding="async"
            >
          </div>
          <AboutHeading title="One station">
            <p>
              The dashed ring is the edge of the radar’s range, about 240 km. A few places near the
              edge of the network are out of range.
            </p>
            <p>No colour inside the ring means no rain detected.</p>
          </AboutHeading>
        </figure>
      </div>

      <div class="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <AboutHeading title="Reading the colours">
          <p>
            BMKG’s five rain classes. The stronger the echo (dBZ), the heavier the rain. The colours
            per class are approximate.
          </p>
          <p>Rain totals (PAC, QPF) have their own colours, in mm.</p>
          <p>Hover the legend on the map to see the class of a colour.</p>
        </AboutHeading>

        <div class="overflow-hidden rounded-2xl border border-border/60 bg-card/60">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b border-border/50 text-xs text-muted-foreground">
                <th class="px-4 py-3 font-medium">Rain</th>
                <th class="px-4 py-3 font-medium">dBZ</th>
                <th class="px-4 py-3 font-medium">mm/h</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in rows"
                :key="row.label"
                class="border-b border-border/30 last:border-0"
              >
                <td class="px-4 py-3">
                  <div class="flex items-center gap-2.5">
                    <span class="flex h-5 overflow-hidden rounded-full ring-1 ring-border/60">
                      <span
                        v-for="c in row.colors"
                        :key="c"
                        class="h-full w-3"
                        :style="{ backgroundColor: c }"
                      />
                    </span>
                    <span class="font-medium text-foreground">{{ row.label }}</span>
                  </div>
                </td>
                <td class="whitespace-nowrap px-4 py-3 tabular-nums text-muted-foreground">{{ row.dbz }}</td>
                <td class="whitespace-nowrap px-4 py-3 tabular-nums text-muted-foreground">{{ row.mmh }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="space-y-6">
        <AboutHeading title="The products">
          <p>
            The same radar data in four groups. The menu at the bottom left of the map switches
            between them. The current one is highlighted.
          </p>
        </AboutHeading>

        <div class="grid gap-4 md:grid-cols-2">
          <AboutCard v-for="g in productGroups" :key="g.id" :icon="g.icon" :title="g.title" :description="g.about">
            <ul class="space-y-1.5">
              <li
                v-for="r in g.rows"
                :key="r.label"
                class="flex items-baseline gap-2.5"
                :class="(r.codes as readonly string[]).includes(current.code) ? 'font-medium text-foreground' : ''"
              >
                <span class="w-32 shrink-0 font-mono text-xs">{{ r.label }}</span>
                <span>{{ r.text }}</span>
              </li>
            </ul>
            <p v-if="'note' in g" class="border-t border-border/40 pt-3">{{ g.note }}</p>
          </AboutCard>
        </div>
      </div>

      <div class="space-y-6">
        <AboutHeading title="Using the map" />
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <AboutCard v-for="tip in tips" :key="tip.title" v-bind="tip" />
        </div>
      </div>

      <div class="space-y-6">
        <AboutHeading title="Where the data comes from">
          <p>Every radar image on the map is published by BMKG.</p>
        </AboutHeading>

        <div class="grid gap-4 sm:grid-cols-3">
          <AboutCard v-for="s in sources" :key="s.title" v-bind="s" />
          <AboutCard v-for="p in photos" :key="p.src" :title="p.title" :description="p.description">
            <template #media>
              <img
                :src="p.src"
                :width="p.width"
                :height="p.height"
                :alt="p.alt"
                class="h-full w-full object-cover"
                loading="lazy"
                decoding="async"
              >
            </template>
          </AboutCard>
        </div>
      </div>

      <div class="space-y-4">
        <!-- Pre-processed static logos: dark for the light theme, white for the dark one. -->
        <img
          src="/images/bmkg-logo-dark.png"
          width="242"
          height="300"
          alt="BMKG - Badan Meteorologi, Klimatologi, dan Geofisika"
          class="mx-auto h-12 w-auto object-contain opacity-70 dark:hidden"
          loading="lazy"
          decoding="async"
        >
        <img
          src="/images/bmkg-logo-white.png"
          width="242"
          height="300"
          alt="BMKG - Badan Meteorologi, Klimatologi, dan Geofisika"
          class="mx-auto hidden h-12 w-auto object-contain opacity-70 dark:block"
          loading="lazy"
          decoding="async"
        >
        <AboutCard>
          <p>
            Radar images and product descriptions:
            <TextLink href="https://www.bmkg.go.id/cuaca/radar/Indonesia">BMKG</TextLink>, SI-DARMA
            radar integration system. Basemap:
            <TextLink href="https://openfreemap.org/">OpenFreeMap</TextLink>, data from
            <TextLink href="https://www.openstreetmap.org/copyright">OpenStreetMap</TextLink>
            contributors.
          </p>
          <p>
            Not an official BMKG website. Official warnings and forecasts:
            <TextLink href="https://www.bmkg.go.id">bmkg.go.id</TextLink>
          </p>
          <p>
            Privacy: only when allowed, the IP address goes to an outside location service (ipwho.is,
            GeoJS or ipapi.co) to open the map on the nearest area. The approximate location stays in
            the browser and is reused for 24 hours. Clearing the site data resets the choice.
          </p>
        </AboutCard>
      </div>
    </div>
  </section>
</template>
