<script setup lang="ts">
// One station in the station list, with its link to Google Maps.
import { computed } from 'vue'
import { Check, ExternalLink } from '@lucide/vue'
import { ComboboxItem, ComboboxItemIndicator } from 'reka-ui'
import type { RadarStation } from '~/composables/useRadarApi'
import { googleMapsUrl } from '~/lib/geo'
import { menuItemClass } from '~/lib/popoverStyles'

const props = defineProps<{ station: RadarStation, distKm?: number }>()

const located = computed(() => Number.isFinite(props.station.lat) && Number.isFinite(props.station.lon))
</script>

<template>
  <ComboboxItem :value="station.id" :text-value="`${station.id} ${station.name}`" :class="[menuItemClass, 'group/item pl-7']">
    <ComboboxItemIndicator class="absolute left-2">
      <Check class="size-3.5" />
    </ComboboxItemIndicator>
    <span class="w-10 shrink-0 font-mono font-medium">{{ station.id }}</span>
    <span class="min-w-0 truncate text-muted-foreground">{{ station.name }}</span>
    <span class="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
      <span v-if="distKm !== undefined" class="tabular-nums text-muted-foreground">{{ Math.round(distKm) }} km</span>
      <a
        v-if="located"
        :href="googleMapsUrl(station)"
        target="_blank"
        rel="noopener noreferrer"
        tabindex="-1"
        title="Open in Google Maps"
        :aria-label="`Open ${station.id} ${station.name} in Google Maps`"
        class="inline-flex shrink-0 items-center rounded-md p-1 text-muted-foreground transition-[opacity,color,background-color] hover:bg-foreground/10 hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/item:opacity-100 [@media(hover:hover)]:group-data-[highlighted]/item:opacity-100"
        @pointerdown.stop
        @click.stop
      >
        <ExternalLink class="size-3" />
      </a>
    </span>
  </ComboboxItem>
</template>
