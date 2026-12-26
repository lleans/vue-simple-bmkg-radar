<script setup lang="ts">
import { HoverCardContent, HoverCardPortal } from "reka-ui"
import { cn } from "@/lib/utils"
import { popoverClass } from "@/lib/popoverStyles"

withDefaults(defineProps<{
  side?: "top" | "left"
  align?: "start" | "center" | "end"
}>(), { side: "top", align: "start" })
</script>

<template>
  <HoverCardPortal>
    <HoverCardContent
      :side="side"
      :align="align"
      :side-offset="8"
      :collision-padding="12"
      :class="cn('z-50 flex w-max max-w-[min(18rem,calc(100vw-1.5rem))] flex-col gap-2 p-3', popoverClass)"
    >
      <slot />
    </HoverCardContent>
  </HoverCardPortal>
</template>
