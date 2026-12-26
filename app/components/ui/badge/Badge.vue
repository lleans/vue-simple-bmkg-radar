<script setup lang="ts">
type Tone = "default" | "warning" | "onPrimary"

const tones: Record<Tone, string> = {
  default: "bg-foreground/10",
  warning: "bg-amber-400/15 text-amber-800 dark:text-amber-400",
  // On a pressed (primary) button.
  onPrimary: "bg-background/25",
}

withDefaults(defineProps<{ tone?: Tone }>(), { tone: "default" })
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-2xs font-medium tabular-nums"
    :class="tones[tone]"
  >
    <slot />
  </span>
</template>
