<script setup lang="ts">
// The card used all over the About part of the page. `icon` sits above the
// title, `media` fills the top edge to edge, the default slot goes below the text.
import type { Component } from 'vue'

defineProps<{ title?: string, description?: string, icon?: Component }>()
</script>

<template>
  <div class="overflow-hidden rounded-2xl border border-border/60 bg-card/60">
    <div v-if="$slots.media" class="aspect-[4/3] overflow-hidden bg-muted/40">
      <slot name="media" />
    </div>
    <div class="space-y-4 p-5 text-sm leading-relaxed text-muted-foreground">
      <span v-if="icon" class="flex size-9 items-center justify-center rounded-xl bg-foreground/10 text-foreground ring-1 ring-border/60">
        <component :is="icon" class="size-[18px]" aria-hidden="true" />
      </span>
      <div v-if="title">
        <h3 class="font-semibold text-foreground">{{ title }}</h3>
        <p v-if="description" class="mt-1">{{ description }}</p>
      </div>
      <slot />
    </div>
  </div>
</template>
