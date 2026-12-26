<script setup lang="ts">
import { computed } from 'vue'
import { RotateCw, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardText, HoverCardTrigger } from '@/components/ui/hover-card'
import { RADAR_STATUS_COLORS } from '~/composables/radarProducts'

const emit = defineEmits<{ retry: [] }>()

const props = defineProps<{
  // Requests currently in flight (station data + radar frames).
  loading: boolean
  // Number of those in-flight requests.
  count: number
  // Stations that failed on the last fetch cycle.
  failed: string[]
  // How many stations loaded successfully on the last cycle.
  succeeded: number
  // Station names for the hover list, keyed by id.
  names?: Record<string, string>
  // Stations currently being fetched (for the loading hover list).
  inFlightStations?: string[]
  // Seconds left in a rate-limit pause (HTTP 429); 0 or missing when not paused.
  pausedSeconds?: number
}>()

const failedCount = computed(() => props.failed.length)

// Only two states: something is wrong, or work is in flight. Success shows
// nothing at all — the map itself is the confirmation.
const state = computed<'paused' | 'loading' | 'failed' | 'idle'>(() => {
  if ((props.pausedSeconds ?? 0) > 0) return 'paused'
  if (failedCount.value > 0) return 'failed'
  if (props.loading || props.count > 0) return 'loading'
  return 'idle'
})

const label = computed(() => (state.value === 'paused' ? `${props.pausedSeconds} s` : String(props.count)))

const title = computed(() => {
  if (state.value === 'paused') return 'Too many requests'
  return state.value === 'loading' ? `Loading ${props.count}` : `${failedCount.value} not loaded`
})
const pausedNote = computed(() => (state.value === 'paused' ? `Paused, ${props.pausedSeconds} s` : ''))

const nameOf = (id: string) => props.names?.[id] ?? 'Unknown station'
const failedList = computed(() => props.failed.map(id => `${id} · ${nameOf(id)}`))
const loadingList = computed(() => (props.inFlightStations ?? []).map(id => `${id} · ${nameOf(id)}`))

const panelItems = computed(() => {
  if (state.value === 'paused') return []
  return state.value === 'loading' ? loadingList.value : failedList.value
})
</script>

<template>
  <div v-if="state !== 'idle'" class="pointer-events-auto flex items-center gap-1.5">
    <HoverCard>
      <HoverCardTrigger as-child>
        <div
          class="flex w-fit cursor-default items-center gap-1.5 rounded-full border border-border/60 bg-card/95 py-1 pl-1.5 pr-2 text-xs font-medium text-foreground shadow-md sm:bg-card/90 sm:backdrop-blur-xl"
          :style="{ '--sev': RADAR_STATUS_COLORS.severe }"
          :role="state === 'failed' ? 'alert' : 'status'"
          :aria-label="pausedNote ? `${title}. ${pausedNote}` : title"
        >
          <template v-if="state === 'paused'">
            <span class="inline-block size-3 rounded-full border-2 border-foreground/40" aria-hidden="true" />
            <span class="tabular-nums">{{ label }}</span>
          </template>
          <template v-else-if="state === 'loading'">
            <span class="inline-block size-3 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" aria-hidden="true" />
            <span class="tabular-nums">{{ label }}</span>
          </template>
          <template v-else>
            <span class="flex size-3 items-center justify-center rounded-full border-2" :style="{ borderColor: 'var(--sev)', color: 'var(--sev)' }">
              <X class="size-2" :stroke-width="3.5" />
            </span>
            <span class="tabular-nums">{{ failedCount }}</span>
          </template>
        </div>
      </HoverCardTrigger>
      <HoverCardContent side="left" align="end">
        <HoverCardText :title="title">
          <template v-if="pausedNote" #default>{{ pausedNote }}</template>
        </HoverCardText>
        <ul v-if="panelItems.length" class="max-h-48 overflow-y-auto text-xs leading-relaxed text-muted-foreground">
          <li v-for="s in panelItems" :key="s">{{ s }}</li>
        </ul>
      </HoverCardContent>
    </HoverCard>

    <!-- A real button beside (not inside) the HoverCard trigger. It retries
         both failed station metadata and the failed frame URLs. -->
    <Button
      v-if="state === 'failed'"
      type="button"
      variant="quiet"
      size="icon-pill-sm"
      class="bg-card/90"
      aria-label="Retry"
      title="Retry"
      @click="emit('retry')"
    >
      <RotateCw />
    </Button>
  </div>
</template>

<style scoped>
div[role='status'],
div[role='alert'] {
  transition: opacity 400ms ease, transform 400ms ease;
}
</style>