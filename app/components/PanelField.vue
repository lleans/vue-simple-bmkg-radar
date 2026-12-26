<script setup lang="ts">
defineProps<{ label: string }>()
</script>

<template>
  <div class="flex items-center gap-2 text-xs">
    <span class="text-muted-foreground">{{ label }}</span>
    <slot />
  </div>
</template>
