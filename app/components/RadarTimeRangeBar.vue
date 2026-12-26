<script setup lang="ts">
import { computed } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useRadarArchive, type RangeOption } from '~/composables/useRadarArchive'

const props = defineProps<{
  mode: 'live' | 'archive'
}>()
const emit = defineEmits<{ 'update:mode': [value: 'live' | 'archive'] }>()

const archive = useRadarArchive()

const ranges: { value: RangeOption, label: string, hours: number }[] = [
  { value: '1h', label: '1 h', hours: 1 },
  { value: '6h', label: '6 h', hours: 6 },
  { value: '24h', label: '24 h', hours: 24 },
]

const modes = [
  { value: 'live', label: 'Live' },
  { value: 'archive', label: 'Archive' },
] as const

// The archive holds a few stations, so say which: the one nearest the middle of
// the map and how many more.
const stationName = computed(() => {
  const [first, ...rest] = archive.stationIds.value
  const name = archive.stations.value.find(s => s.id === first)?.name
  return name && rest.length ? `${name} +${rest.length}` : name
})

const startUtcMs = computed(() => {
  const end = parseCompact(archive.endUtc.value) ?? new Date()
  const opt = ranges.find(r => r.value === archive.range.value)
  const hours = opt?.hours ?? 1
  return end.getTime() - hours * 3_600_000
})

const startLabel = computed(() => formatLocal(startUtcMs.value, { hour: '2-digit', minute: '2-digit' }))
const endLabel = computed(() => formatLocal(parseCompact(archive.endUtc.value)?.getTime() ?? Date.now(), { hour: '2-digit', minute: '2-digit' }))

const agoLabel = computed(() => {
  const minutes = Math.max(0, Math.round((Date.now() - startUtcMs.value) / 60_000))
  if (minutes < 60) return `${minutes} min ago`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (m === 0) return `${h} h ago`
  return `${h} h ${m} min ago`
})

function parseCompact(s: string | null): Date | null {
  if (!s || s.length < 12) return null
  const y = +s.slice(0, 4), m = +s.slice(4, 6) - 1, d = +s.slice(6, 8)
  const h = +s.slice(8, 10), n = +s.slice(10, 12)
  const dt = new Date(Date.UTC(y, m, d, h, n))
  return Number.isNaN(dt.getTime()) ? null : dt
}

function formatLocal(ms: number, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-GB', { ...opts, hour12: false }).format(new Date(ms))
}

const dateInput = computed({
  get: () => {
    const d = new Date(startUtcMs.value)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  },
  set: (value: string) => {
    if (!value) return
    const d = new Date(`${value}T00:00:00Z`)
    if (Number.isNaN(d.getTime())) return
    const opt = ranges.find(r => r.value === archive.range.value)
    const hours = opt?.hours ?? 1
    const end = new Date(d.getTime() + hours * 3_600_000)
    const endRef = parseCompact(archive.endUtc.value)?.getTime() ?? Date.now()
    archive.shift(Math.round((end.getTime() - endRef) / 60_000))
  },
})
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
    <SegmentedControl :model-value="props.mode" :options="modes" label="Time" @update:model-value="emit('update:mode', $event)" />

    <template v-if="props.mode === 'archive'">
      <input
        v-model="dateInput"
        type="date"
        aria-label="Start date"
        class="h-6 shrink-0 rounded-full border border-border/60 bg-background/40 px-2 outline-none focus:border-foreground/40"
      >
      <SegmentedControl :model-value="archive.range.value" :options="ranges" label="Length" @update:model-value="archive.setRange($event)" />
      <Badge v-if="stationName">{{ stationName }}</Badge>
      <span class="hidden truncate text-muted-foreground sm:inline">{{ agoLabel }}</span>
      <span v-if="archive.loading.value" role="status" class="shrink-0 text-muted-foreground">Loading…</span>
      <template v-else-if="archive.error.value">
        <span role="alert" class="shrink-0 text-destructive">{{ archive.error.value }}</span>
        <Button type="button" variant="quiet" size="pill-sm" @click="archive.retry()">Retry</Button>
      </template>
      <span v-else-if="archive.empty.value" role="status" class="shrink-0 text-muted-foreground">No frames</span>
      <div class="flex shrink-0 items-center gap-1">
        <Button type="button" variant="quiet" size="pill-sm" title="1 hour earlier" @click="archive.shift(-60)">−1 h</Button>
        <Button type="button" variant="quiet" size="pill-sm" title="1 hour later" @click="archive.shift(60)">+1 h</Button>
        <Button type="button" variant="quiet" size="pill-sm" title="Latest frame" @click="archive.goToNow()">Now</Button>
      </div>
    </template>
  </div>
</template>
