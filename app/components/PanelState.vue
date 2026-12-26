<script setup lang="ts">
// Loading or failed state of a dialog's content. Buttons go in the slot.
defineProps<{ loading?: boolean, title?: string, reason?: string }>()
</script>

<template>
  <div v-if="loading" role="status" class="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
    <span class="inline-block size-4 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" aria-hidden="true" />
    <span>Loading…</span>
  </div>
  <div v-else role="alert" class="flex flex-col items-center gap-3 py-8 text-center text-xs">
    <div>
      <p class="font-medium text-foreground">{{ title }}</p>
      <p v-if="reason" class="mt-1 text-muted-foreground">{{ reason }}</p>
    </div>
    <div class="flex items-center gap-2">
      <slot />
    </div>
  </div>
</template>
