<script setup lang="ts">
// Asks before the IP address is sent to a location service. The parent saves
// the answer and does the lookup.
import { Button } from '@/components/ui/button'

const emit = defineEmits<{ answer: [allow: boolean] }>()
</script>

<template>
  <MapNotice>
    <div class="flex flex-col gap-2 py-1.5 sm:flex-row sm:items-center sm:gap-4">
      <div>
        <p class="font-medium">Open the map on the nearest area?</p>
        <p class="text-muted-foreground">The IP address goes to an outside location service.</p>
      </div>
      <div class="flex items-center gap-2">
        <Button type="button" variant="quiet" size="pill" @click="emit('answer', true)">Allow</Button>
        <Button type="button" variant="quiet" size="pill" @click="emit('answer', false)">Don’t allow</Button>
      </div>
    </div>
  </MapNotice>
</template>
