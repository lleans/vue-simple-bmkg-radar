<script setup lang="ts">
import { computed } from 'vue'
import { CalendarClock, CloudRain, CloudSunRain, Layers, MapPin, Play, Radar, Slice } from '@lucide/vue'
import { RADAR_INTENSITY_BANDS, RADAR_PRODUCTS, bandsFor } from '~/composables/radarProducts'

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
  RADAR_INTENSITY_BANDS.map((band, i) => {
    const scale = bandsFor(current.value.scale)[i]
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
    about: 'How hard it’s raining',
    rows: [
      { label: 'CMAX', codes: ['CMAX'], text: 'Strongest echo above each point. The default view.' },
      { label: 'CMAXHWIND', codes: ['CMAXHWIND'], text: 'Same, plus wind arrows' },
      { label: 'CMAXSSA', codes: ['CMAXSSA'], text: 'Same, plus storm cells' },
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
      { label: 'PAC01H–24H', codes: ['PAC01H', 'PAC06H', 'PAC12H', 'PAC24H'], text: 'Total over the last 1, 6, 12 or 24 hours' },
    ],
  },
  {
    id: 'forecast',
    icon: CloudSunRain,
    title: 'Forecast',
    about: 'What’s coming next',
    rows: [
      { label: 'STEPS', codes: ['STEPS'], text: 'Storm echoes for the next 1–3 hours' },
      { label: 'QPF', codes: ['QPF'], text: 'Expected rainfall total' },
    ],
    note: 'A prediction, not an observation.',
  },
] as const

const tips = [
  { icon: Play, t: 'Play the last hour', d: 'Drag the scrubber to replay the past hour.' },
  { icon: CalendarClock, t: 'Go back further', d: 'Switch to Archive to pick a date and time. It keeps the last 48 hours.' },
  { icon: Slice, t: 'Slice a storm', d: 'Turn on VCUT, then tap two points to see the storm from the side: height against strength.' },
  { icon: MapPin, t: 'Rain at a point', d: 'Alt-click any spot to see how its rain changed through the day.' },
]

const steps = [
  { t: 'A radar scans the sky', d: 'BMKG runs 46 radar sites. Each one sweeps a beam every 5–10 minutes and measures how much rain echoes back.' },
  { t: 'SI-DARMA collects the scans', d: 'BMKG’s SI-DARMA system gathers every site’s scans and publishes them as images: reflectivity, rain rate, totals and forecasts.' },
  { t: 'This page shows the image', d: 'The app asks for the product and time you picked and places the image over that station. Stations scan on their own schedules, so each is matched to its closest scan in time.' },
]
</script>

<template>
  <section class="relative border-t border-border/50 bg-background">
    <div class="mx-auto max-w-6xl px-6 py-20 sm:py-28">
      <!-- 1. What am I looking at? -->
      <div class="max-w-3xl">
        <p class="text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">
          About this map
        </p>
        <h1 class="mt-3 text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
          Live weather radar for Indonesia
        </h1>
        <p class="mt-4 text-base leading-relaxed text-muted-foreground">
          Every circle on the map is one BMKG radar station. The coloured area inside it is what
          that station detected on its last scan: the brighter the colour, the heavier the rain.
        </p>
      </div>

      <!-- One station on the real map, with its coverage ring. -->
      <figure class="mt-12 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-center">
        <div class="relative overflow-hidden rounded-2xl border border-border/60 bg-muted/30">
          <img
            :src="EXAMPLE_FRAME_LIGHT"
            width="900"
            height="900"
            alt="A close-up of the radar map over East Java: one station's circular reflectivity frame in blue and green over the real basemap, with its 240 km coverage circle marked."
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
        <div>
          <h2 class="text-lg font-semibold tracking-tight text-foreground">
            What one station looks like
          </h2>
          <p class="mt-2 text-sm leading-relaxed text-muted-foreground">
            The dashed ring is the edge of the radar’s range, about 240 km from the mast at the
            centre. Outside it, that station sees nothing, so a few places near the edge of the
            network aren’t covered.
          </p>
          <p class="mt-3 text-sm leading-relaxed text-muted-foreground">
            Pale blue is a drizzle, green a proper shower, yellow and orange heavy rain, and a
            dark red core a storm cell. No colour means no rain was detected.
          </p>
        </div>
      </figure>

      <!-- 2. What do the colours mean? -->
      <div class="mt-16 grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <h2 class="text-xl font-semibold tracking-tight text-foreground">
            Reading the colours
          </h2>
          <p class="mt-2 text-sm leading-relaxed text-muted-foreground">
            The stronger the echo, the heavier the rain. These are BMKG’s five rain classes, in
            the same colours as the map.
          </p>
          <p class="mt-3 text-sm leading-relaxed text-muted-foreground">
            Hover a colour on the legend in the bottom-right corner to see its class.
          </p>
        </div>

        <div class="overflow-hidden rounded-2xl border border-border/60 bg-card/60">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b border-border/50 text-[11px] uppercase tracking-wider text-muted-foreground">
                <th class="px-4 py-3 font-medium">
                  Rain
                </th>
                <th class="px-4 py-3 font-medium">
                  dBZ
                </th>
                <th class="px-4 py-3 font-medium">
                  mm/h
                </th>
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
                <td class="px-4 py-3 font-mono text-xs tabular-nums text-muted-foreground">
                  {{ row.dbz }}
                </td>
                <td class="px-4 py-3 font-mono text-xs tabular-nums text-muted-foreground">
                  {{ row.mmh }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 3. What can I show? -->
      <div class="mt-16">
        <h2 class="text-xl font-semibold tracking-tight text-foreground">
          The products
        </h2>
        <p class="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          The same radar data, shown four ways. Pick one from the
          <span class="font-mono text-foreground">Product</span> menu at the bottom of the map.
          The one you’re viewing is highlighted.
        </p>

        <div class="mt-8 grid gap-4 md:grid-cols-2">
          <div
            v-for="g in productGroups"
            :key="g.id"
            class="rounded-2xl border border-border/60 bg-card/60 p-5"
          >
            <div class="flex items-center gap-3">
              <span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-foreground/10 text-foreground ring-1 ring-border/60">
                <component :is="g.icon" class="size-5" aria-hidden="true" />
              </span>
              <div>
                <h3 class="text-sm font-semibold text-foreground">
                  {{ g.title }}
                </h3>
                <p class="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
                  {{ g.about }}
                </p>
              </div>
            </div>
            <ul class="mt-5 space-y-1.5">
              <li
                v-for="r in g.rows"
                :key="r.label"
                class="flex items-start gap-2.5 text-[13px]"
                :class="(r.codes as readonly string[]).includes(current.code) ? 'text-foreground' : 'text-muted-foreground'"
              >
                <span class="mt-[3px] w-[7.25rem] shrink-0 font-mono text-[11px] tabular-nums">
                  <span
                    :class="(r.codes as readonly string[]).includes(current.code)
                      ? 'rounded bg-foreground/10 px-1.5 py-0.5 font-semibold text-foreground'
                      : ''"
                  >{{ r.label }}</span>
                </span>
                <span class="leading-relaxed">{{ r.text }}</span>
              </li>
            </ul>
            <p
              v-if="'note' in g"
              class="mt-4 border-t border-border/40 pt-3 text-xs text-muted-foreground"
            >
              {{ g.note }}
            </p>
          </div>
        </div>
      </div>

      <!-- 4. How do I use it? -->
      <div class="mt-16">
        <h2 class="text-xl font-semibold tracking-tight text-foreground">
          Using the map
        </h2>
        <div class="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div
            v-for="tip in tips"
            :key="tip.t"
            class="rounded-2xl border border-border/60 bg-card/60 p-5"
          >
            <span class="flex size-9 items-center justify-center rounded-xl bg-foreground/10 text-foreground ring-1 ring-border/60">
              <component :is="tip.icon" class="size-[18px]" aria-hidden="true" />
            </span>
            <h3 class="mt-3 text-sm font-semibold text-foreground">
              {{ tip.t }}
            </h3>
            <p class="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              {{ tip.d }}
            </p>
          </div>
        </div>
      </div>

      <!-- 5. Where does it come from? -->
      <div class="mt-16">
        <h2 class="text-xl font-semibold tracking-tight text-foreground">
          Where the data comes from
        </h2>
        <p class="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Nothing is drawn from guesswork. Every pixel on screen comes from an image BMKG has
          already published.
        </p>

        <ol class="mt-8 grid gap-4 sm:grid-cols-3">
          <li
            v-for="(step, i) in steps"
            :key="step.t"
            class="rounded-2xl border border-border/60 bg-card/60 p-5"
          >
            <div class="flex size-7 items-center justify-center rounded-full bg-foreground/10 font-mono text-xs font-semibold text-foreground">
              {{ i + 1 }}
            </div>
            <h3 class="mt-3 text-sm font-semibold text-foreground">
              {{ step.t }}
            </h3>
            <p class="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
              {{ step.d }}
            </p>
          </li>
        </ol>

        <!-- Real BMKG radar stations & hardware -->
        <div class="mt-8 grid gap-4 sm:grid-cols-3">
          <div class="group overflow-hidden rounded-2xl border border-border/60 bg-card/60 transition-colors hover:border-border">
            <div class="aspect-[4/3] overflow-hidden bg-muted/40">
              <img
                src="/images/radar-tower-station.jpeg"
                width="495"
                height="619"
                alt="BMKG weather radar station tower with protective radome"
                class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                loading="lazy"
                decoding="async"
              >
            </div>
            <div class="p-3.5">
              <p class="text-xs font-semibold text-foreground">Fixed Radar Tower</p>
              <p class="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">Permanent BMKG observation tower equipped with a weather radome.</p>
            </div>
          </div>

          <div class="group overflow-hidden rounded-2xl border border-border/60 bg-card/60 transition-colors hover:border-border">
            <div class="aspect-[4/3] overflow-hidden bg-muted/40">
              <img
                src="/images/radar-dish-scanning.jpeg"
                width="516"
                height="387"
                alt="Doppler dual-dish radar antenna mechanism scanning the sky"
                class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                loading="lazy"
                decoding="async"
              >
            </div>
            <div class="p-3.5">
              <p class="text-xs font-semibold text-foreground">Doppler Scanner</p>
              <p class="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">Dual-dish rotating beam antenna inside the radome measuring radial velocity.</p>
            </div>
          </div>

          <div class="group overflow-hidden rounded-2xl border border-border/60 bg-card/60 transition-colors hover:border-border">
            <div class="aspect-[4/3] overflow-hidden bg-muted/40">
              <img
                src="/images/radar-mcrc-mobile.webp"
                width="1200"
                height="2133"
                alt="MCRC Mobil Cuaca Respon Cepat - BMKG mobile weather radar truck"
                class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                loading="lazy"
                decoding="async"
              >
            </div>
            <div class="p-3.5">
              <p class="text-xs font-semibold text-foreground">MCRC Mobile Unit</p>
              <p class="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">Mobil Cuaca Respon Cepat deployed for emergency and targeted field monitoring.</p>
            </div>
          </div>
        </div>
      </div>

      <!-- BMKG Logo (pre-processed static images: white in dark theme, dark in light theme) -->
      <div class="mt-20 flex flex-col items-center justify-center">
        <div class="mb-4 flex items-center justify-center">
          <!-- Light theme: dark logo -->
          <img
            src="/images/bmkg-logo-dark.png"
            width="242"
            height="300"
            alt="BMKG - Badan Meteorologi, Klimatologi, dan Geofisika"
            class="h-12 w-auto object-contain opacity-70 transition-opacity hover:opacity-100 dark:hidden"
            loading="lazy"
            decoding="async"
          >
          <!-- Dark theme: white logo -->
          <img
            src="/images/bmkg-logo-white.png"
            width="242"
            height="300"
            alt="BMKG - Badan Meteorologi, Klimatologi, dan Geofisika"
            class="hidden h-12 w-auto object-contain opacity-70 transition-opacity hover:opacity-100 dark:block"
            loading="lazy"
            decoding="async"
          >
        </div>
      </div>

      <!-- Attribution -->
      <div class="rounded-2xl border border-border/60 bg-card/60 p-5">
        <p class="text-[13px] leading-relaxed text-muted-foreground">
          Radar imagery and product descriptions are the work of
          <a
            href="https://www.bmkg.go.id/cuaca/radar/Indonesia"
            target="_blank"
            rel="noreferrer noopener"
            class="font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
          >BMKG</a>
          and its SI-DARMA radar integration system. Basemap tiles are
          <a
            href="https://openfreemap.org/"
            target="_blank"
            rel="noreferrer noopener"
            class="font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
          >OpenFreeMap</a>
          with data from
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer noopener"
            class="font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
          >OpenStreetMap</a>
          contributors.
        </p>
      </div>
    </div>
  </section>
</template>
