<script setup lang="ts">
// A short message over the top of the map, with at most one action.
withDefaults(defineProps<{ tone?: 'default' | 'error' }>(), { tone: 'default' })
</script>

<template>
  <div
    :role="tone === 'error' ? 'alert' : 'status'"
    class="flex min-h-8 max-w-full items-center gap-1 rounded-2xl border bg-card/90 px-3 py-1 text-xs shadow-lg backdrop-blur-md [&_button]:pointer-events-auto"
    :class="tone === 'error' ? 'border-destructive/40 text-destructive' : 'border-border/60'"
  >
    <slot />
  </div>
</template>
