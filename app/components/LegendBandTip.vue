<script setup lang="ts">
import { HoverCard, HoverCardContent, HoverCardText, HoverCardTrigger } from '@/components/ui/hover-card'

defineProps<{ title: string, aside: string }>()
</script>

<template>
  <HoverCard>
    <!-- The colours are already the hover target; the trigger is a full-cover
         invisible layer so it catches the pointer. -->
    <HoverCardTrigger as-child>
      <span class="absolute inset-0" />
    </HoverCardTrigger>
    <HoverCardContent align="center">
      <HoverCardText :title="title" :aside="aside"><slot /></HoverCardText>
    </HoverCardContent>
  </HoverCard>
</template>
