<template>
  <!-- Why Cardano Shield flagged a transaction. Named as Shield's: the badge beside it can be Gero's own. -->
  <div v-if="reasons?.length" class="shield-reasons" data-testid="shield-reasons">
    <div class="t-caption shield-reasons__title">{{ t('signTx.reason.title') }}</div>
    <ul class="shield-reasons__list">
      <li v-for="reason in reasons" :key="reason.key" class="t-caption">{{ t(reason.key, reason.params) }}</li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import type { ShieldReason } from '@/shared/utils/shieldScan';

const { t } = useTranslation();

defineProps<{ reasons?: readonly ShieldReason[] }>();
</script>

<style scoped>
.shield-reasons__title { color: var(--g-text-2); }
.shield-reasons__list li { color: var(--g-text-1); }
.shield-reasons__list { margin: 0; padding-left: var(--g-s-4); }
</style>
