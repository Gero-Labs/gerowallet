<template>
  <div class="wc-actions">
    <GButton tier="secondary" :disabled="busy" data-test="wc-reject" @click="$emit('reject')">
      {{ $t(canApprove ? 'walletConnect.reject' : 'walletConnect.rejectRequest') }}
    </GButton>
    <GButton v-if="canApprove" tier="primary" :loading="busy" data-test="wc-connect" @click="$emit('connect')">
      {{ $t('walletConnect.connect') }}
    </GButton>
  </div>
</template>

<script setup lang="ts">
import GButton from '@/shared/components/GButton/GButton.vue';
defineProps<{ canApprove: boolean; busy?: boolean }>();
defineEmits<{ reject: []; connect: [] }>();
</script>

<style scoped>
.wc-actions {
  display: flex;
  gap: var(--g-s-3);
}
.wc-actions :deep(.v-btn) {
  flex: 1;
  min-width: 0;
  min-height: var(--g-btn-h);
  height: auto;
  white-space: normal;
}
.wc-actions :deep(.v-btn__content) {
  white-space: normal;
  line-height: 1.3;
  padding-block: var(--g-s-2);
}
.wc-actions :deep(.g-btn--primary) { flex-grow: 1.3; }
</style>
