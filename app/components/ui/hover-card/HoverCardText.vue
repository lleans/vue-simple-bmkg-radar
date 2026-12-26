<script setup lang="ts">
// One titled piece of text in a hover card. `aside` sits right of the title.
defineProps<{ title: string, aside?: string }>()
</script>

<template>
  <div class="text-xs">
    <div class="flex items-baseline justify-between gap-3">
      <p class="font-medium">{{ title }}</p>
      <span v-if="aside" class="tabular-nums text-muted-foreground">{{ aside }}</span>
    </div>
    <p v-if="$slots.default" class="mt-1 leading-relaxed text-muted-foreground"><slot /></p>
  </div>
</template>
