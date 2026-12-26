<script setup lang="ts">
import { HoverCardRoot } from "reka-ui"
</script>

<template>
  <HoverCardRoot :open-delay="200" :close-delay="120">
    <slot />
  </HoverCardRoot>
</template>
