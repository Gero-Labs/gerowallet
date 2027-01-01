<template>
  <!-- Takes the place of an approval that can no longer be signed: it says why, and one way out. -->
  <div class="request-notice" role="alert" data-testid="request-notice">
    <v-icon size="28" color="warning">{{ icon }}</v-icon>
    <p class="t-body request-notice-text">{{ text }}</p>
    <GButton tier="secondary" block data-test="request-notice-action" @click="emit('action')">{{ action }}</GButton>
  </div>
</template>

<script setup lang="ts">
import GButton from '@/shared/components/GButton/GButton.vue';

defineProps<{ icon: string; text: string; /** The button's label */ action: string }>();
const emit = defineEmits<{ action: [] }>();
</script>

<style scoped lang="scss">
.request-notice {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--g-s-4);
  padding: var(--g-s-4) 0;
  text-align: center;
}

.request-notice-text {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--g-text-1);
}
</style>
