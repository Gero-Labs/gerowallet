<template>
  <!-- A transaction's risk verdict, with everything Cardano Shield says about it in the tooltip. -->
  <v-tooltip v-if="badge" location="top" content-class="custom-tooltip" max-width="300">
    <template v-slot:activator="{ props: activatorProps }">
      <span
        class="risk-badge"
        tabindex="0"
        :style="{ color: badge.color, borderColor: badge.color }"
        v-bind="activatorProps"
      >
        <v-icon :color="badge.color" size="11" class="mr-1">{{ badge.icon }}</v-icon>
        {{ t(`signTx.risk.${badge.label}`) }}
      </span>
    </template>
    <span>{{ t(tooltipKey) }}</span>
    <ShieldReasons class="mt-2" :reasons="reasons" />
    <!-- Not Shield's finding, so it stays out of its list. The verdict is the same with or without it. -->
    <div v-if="siteUnverified" class="mt-2" data-testid="risk-site-unverified">{{ t('cip45.siteUnverified') }}</div>
  </v-tooltip>
  <v-progress-circular
    v-else-if="loading"
    indeterminate
    size="12"
    width="2"
    color="var(--g-icon-faint)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ShieldReasons from '@/shared/components/ShieldReasons.vue';
import type { TxDetailsRiskBadge } from '@/shared/components/TransactionDetailsCard.vue';
import { highRiskTextKey, type ShieldReason } from '@/shared/utils/shieldScan';
import { useTranslation } from '@/shared/composables/useTranslation';

const { t } = useTranslation();

const props = defineProps<{
  badge?: TxDetailsRiskBadge | null;
  /** A scan is running: a spinner stands in until there is a badge. */
  loading?: boolean;
  /** Why Cardano Shield flagged the transaction (`shieldReasons()`). */
  reasons?: readonly ShieldReason[];
  /** A CIP-45 peer named the requesting website itself, so the tooltip says it can't be verified. */
  siteUnverified?: boolean;
}>();

const tooltipKey = computed(() => {
  const badge = props.badge;
  if (badge?.source === 'gero') return `signTx.risk.${badge.label}OwnTooltip`;
  return badge?.label === 'high' ? highRiskTextKey(props.reasons) : `signTx.risk.${badge?.label}Tooltip`;
});
</script>

<style scoped>
.risk-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: var(--g-r-control);
  border: 1px solid;
  background: transparent;
  height: 20px;
}
</style>
