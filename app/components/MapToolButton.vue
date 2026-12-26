<script setup lang="ts">
// A switch in the map bar with its hover card. The icon goes in the `icon`
// slot, the hover text in the default slot. Without `text` it is icon only.
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'

defineOptions({ inheritAttrs: false })
defineProps<{ label: string, text?: string, pressed: boolean }>()
</script>

<template>
  <HoverCard>
    <HoverCardTrigger as-child>
      <Button
        v-bind="$attrs"
        type="button"
        :variant="pressed ? 'default' : 'quiet'"
        :size="text ? 'pill' : 'icon-pill'"
        :aria-label="label"
        :aria-pressed="pressed"
      >
        <slot name="icon" />
        <span v-if="text">{{ text }}</span>
        <slot name="badge" />
      </Button>
    </HoverCardTrigger>
    <HoverCardContent>
      <slot />
    </HoverCardContent>
  </HoverCard>
</template>
