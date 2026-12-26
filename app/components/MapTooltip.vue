<script setup lang="ts">
// Details of a point on the map. Teleported to <body> so the map's
// overflow-hidden container never clips it.
defineProps<{ at: { x: number, y: number } | null, title: string }>()
</script>

<template>
  <Teleport to="body">
    <Transition name="pill">
      <div
        v-if="at"
        class="pointer-events-none fixed z-[60] w-max max-w-64 -translate-x-1/2 -translate-y-full select-none"
        :style="{ left: `${at.x}px`, top: `${at.y - 10}px` }"
        role="tooltip"
      >
        <div class="rounded-2xl border border-border/60 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-xl">
          <div class="flex items-center gap-1.5 font-medium">
            <slot name="icon" /><span>{{ title }}</span>
          </div>
          <div class="mt-1 leading-relaxed text-muted-foreground">
            <slot />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
