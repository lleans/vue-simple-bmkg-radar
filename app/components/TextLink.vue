<script setup lang="ts">
// A link to another site inside a sentence.
defineProps<{ href: string }>()
</script>

<template>
  <a
    :href="href"
    target="_blank"
    rel="noreferrer noopener"
    class="font-medium text-foreground underline underline-offset-4 hover:text-foreground/80"
  ><slot /></a>
</template>
