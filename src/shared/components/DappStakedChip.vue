<template>
  <!-- Under a holdings row's quantity: how much of it is staked in an allowlisted dApp, and where.
       The quantity above is available + staked; only the available part can be sent.
       By default the text truncates (the full text is in the title and label); with `wrap` it
       breaks onto more lines instead, for a column sized to its number. -->
  <span
    class="dapp-staked-chip glass-tier t-caption g-num"
    :class="{ 'dapp-staked-chip--wrap': wrap }"
    role="note"
    :aria-label="label"
    :title="label"
    data-test="dapp-staked-chip"
  >
    <v-icon size="x-small" class="dapp-staked-chip__icon" aria-hidden="true">mdi-lock-outline</v-icon>
    <span :class="wrap ? 'dapp-staked-chip__text' : 'text-truncate'">{{ text }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatAmount2 } from '@/shared/utils/format';

const props = defineProps<{
  dappName: string;
  balance: number;
  ticker: string;
  /** Break onto more lines instead of truncating (a narrow table column). */
  wrap?: boolean;
}>();
const { t } = useTranslation();

// Balances show two decimals (house rule).
const amount = computed(() => formatAmount2(props.balance));
const text = computed(() => t('dappStaked.chip', { amount: amount.value, dapp: props.dappName }));
const label = computed(() => t('dappStaked.chip', { amount: `${amount.value} ${props.ticker}`.trim(), dapp: props.dappName }));
</script>

<style scoped lang="scss">
// A glass-tier chip nested in a row: the material from liquid-glass.css, a chip's radius.
.dapp-staked-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  max-width: 100%;
  padding: 0 var(--g-s-2);
  border-radius: var(--g-r-chip);
  color: var(--g-text-2);
  line-height: 18px;
  white-space: nowrap;
}

// Wrapped: the lock stays on the first line, beside the start of the text.
.dapp-staked-chip--wrap {
  align-items: flex-start;
  white-space: normal;
}

.dapp-staked-chip--wrap .dapp-staked-chip__icon {
  height: 18px;
}

.dapp-staked-chip__text {
  min-width: 0;
}

.dapp-staked-chip__icon {
  color: var(--g-warning);
}
</style>
