<script setup lang="ts">
import { ref } from "vue"
import { HoverCardRoot } from "reka-ui"

const open = ref(false)

// Focus opens the card too, and a tap on Android focuses the button. Without
// hover the card stays shut, so it cannot cover what the tap just opened.
function setOpen(value: boolean) {
  open.value = value && !window.matchMedia("(hover: none)").matches
}
</script>

<template>
  <HoverCardRoot :open="open" :open-delay="200" :close-delay="120" @update:open="setOpen">
    <slot />
  </HoverCardRoot>
</template>
