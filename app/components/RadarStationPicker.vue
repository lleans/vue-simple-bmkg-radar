<script setup lang="ts">
import { computed } from 'vue'
import { Check, ChevronUp, MapPin } from '@lucide/vue'
import {
  ComboboxAnchor,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxPortal,
  ComboboxRoot,
  ComboboxTrigger,
  ComboboxViewport,
} from 'reka-ui'
import type { RadarStation } from '~/composables/useRadarApi'
import { groupStationsByRange, type GeoPoint } from '~/lib/geo'
import { menuItemClass, menuLabelClass, popoverClass } from '~/lib/popoverStyles'

const props = withDefaults(defineProps<{
  stations: RadarStation[]
  // null = all stations
  modelValue: string | null
  // When set, options are grouped into "In range" / "Other stations".
  // null = flat list.
  anchor?: GeoPoint | null
}>(), {
  anchor: null,
})
const emit = defineEmits<{ 'update:modelValue': [id: string | null] }>()

// Combobox values can't be null, so "all stations" gets a sentinel.
const ALL = '__all'

const value = computed(() => props.modelValue ?? ALL)

const grouped = computed(() => groupStationsByRange(props.stations, props.anchor ?? null))

const labelOf = (v: unknown) => {
  if (v === ALL || v == null) return 'All stations'
  const s = props.stations.find(x => x.id === v)
  return s ? `${s.id} · ${s.name}` : String(v)
}

function onUpdate(v: unknown) {
  emit('update:modelValue', v === ALL ? null : String(v))
}

// Select the text on focus so typing replaces the current label.
function selectAll(e: FocusEvent) {
  (e.target as HTMLInputElement).select()
}
</script>

<template>
  <ComboboxRoot
    :model-value="value"
    open-on-focus
    open-on-click
    @update:model-value="onUpdate"
  >
    <ComboboxAnchor
      class="flex h-8 w-44 items-center gap-2 rounded-full border border-border/60 bg-card/95 pl-3 pr-2 text-xs shadow-lg transition-colors focus-within:bg-card hover:bg-card sm:w-56 sm:bg-card/80 sm:backdrop-blur-xl"
    >
      <MapPin class="size-3.5 shrink-0 text-muted-foreground" />
      <ComboboxInput
        :display-value="labelOf"
        placeholder="Search station…"
        id="radar-station"
        name="radar-station"
        autocomplete="off"
        aria-label="Radar station"
        class="min-w-0 flex-1 truncate bg-transparent font-medium outline-none placeholder:text-muted-foreground"
        @focus="selectAll"
      />
      <ComboboxTrigger aria-label="Show stations" class="shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-foreground">
        <ChevronUp class="size-3" />
      </ComboboxTrigger>
    </ComboboxAnchor>

    <ComboboxPortal>
      <ComboboxContent
        position="popper"
        side="top"
        align="start"
        :side-offset="8"
        :class="['z-50 w-(--reka-combobox-trigger-width) min-w-64 overflow-hidden sm:min-w-72', popoverClass]"
      >
        <ComboboxViewport class="max-h-[min(18rem,var(--reka-combobox-content-available-height))] overflow-y-auto p-1.5">
          <ComboboxEmpty class="px-2.5 py-4 text-center text-xs text-muted-foreground">
            No matching station
          </ComboboxEmpty>
          <ComboboxItem :value="ALL" text-value="All stations" :class="[menuItemClass, 'pl-7']">
            <ComboboxItemIndicator class="absolute left-2">
              <Check class="size-3.5" />
            </ComboboxItemIndicator>
            <span class="font-medium">All stations</span>
          </ComboboxItem>
          <template v-if="anchor">
            <ComboboxGroup v-if="grouped.inRange.length">
              <ComboboxLabel :class="menuLabelClass">In range</ComboboxLabel>
              <RadarStationOption v-for="s in grouped.inRange" :key="s.id" :station="s" :dist-km="s.distKm" />
            </ComboboxGroup>
            <ComboboxGroup v-if="grouped.other.length">
              <ComboboxLabel :class="menuLabelClass">Other stations</ComboboxLabel>
              <RadarStationOption v-for="s in grouped.other" :key="s.id" :station="s" />
            </ComboboxGroup>
          </template>
          <template v-else>
            <RadarStationOption v-for="s in stations" :key="s.id" :station="s" />
          </template>
        </ComboboxViewport>
      </ComboboxContent>
    </ComboboxPortal>
  </ComboboxRoot>
</template>
