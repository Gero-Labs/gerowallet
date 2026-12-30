<template>
  <!-- Renders nothing otherwise, so a parent's spacing class lands only on the notice. -->
  <GNote v-if="maintenance" icon="mdi-hammer-screwdriver" role="status">
    <span data-test="bitcoin-maintenance">{{ $t('bitcoin.maintenance.notice') }}</span>
  </GNote>
</template>

<script setup lang="ts">
import GNote from '@/shared/components/GNote.vue';
import { useBitcoinMaintenance } from '@/shared/composables/useBitcoinMaintenance';

const maintenance = useBitcoinMaintenance();
</script>
