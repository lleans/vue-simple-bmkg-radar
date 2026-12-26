<script setup lang="ts" generic="T extends string">
// A short row of choices, one of them active.
defineProps<{
  modelValue: T
  options: readonly { value: T, label: string }[]
  label: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()
</script>

<template>
  <div role="group" :aria-label="label" class="inline-flex shrink-0 rounded-full bg-foreground/5">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      :aria-pressed="modelValue === o.value"
      class="h-6 rounded-full px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring"
      :class="modelValue === o.value ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-foreground/10'"
      @click="emit('update:modelValue', o.value)"
    >
      {{ o.label }}
    </button>
  </div>
</template>
