<script setup lang="ts">
// A section title in the About part of the page, with its text below it.
defineProps<{ title: string }>()
</script>

<template>
  <div class="max-w-2xl">
    <h2 class="text-xl font-semibold tracking-tight text-foreground">{{ title }}</h2>
    <div v-if="$slots.default" class="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">
      <slot />
    </div>
  </div>
</template>
