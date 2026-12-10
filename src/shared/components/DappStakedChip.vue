<template>
  <!-- Under a holdings row's quantity: how much of it is staked in an allowlisted dApp, and where.
       The quantity above is available + staked; only the available part can be sent.
       By default it names the amount and the dApp, truncating if it must. `compact` (a table
       column) shows only the lock and the amount, without the chip's box; the dApp is in the
       title and label, and in the token's detail. -->
  <span
    class="dapp-staked-chip t-caption g-num"
    :class="compact ? 'dapp-staked-chip--compact' : 'glass-tier'"
    role="note"
    :aria-label="label"
    :title="label"
    data-test="dapp-staked-chip"
  >
    <v-icon size="x-small" class="dapp-staked-chip__icon" aria-hidden="true">mdi-lock-outline</v-icon>
    <span class="text-truncate">{{ text }}</span>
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
  /** Only the lock and the amount, no box (a table column); the dApp stays in the title. */
  compact?: boolean;
}>();
const { t } = useTranslation();

// Balances show two decimals (house rule).
const amount = computed(() => formatAmount2(props.balance));
const text = computed(() => (props.compact
  ? t('dappStaked.chipShort', { amount: amount.value })
  : t('dappStaked.chip', { amount: amount.value, dapp: props.dappName })));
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

// Compact: a caption line under the quantity, no box.
.dapp-staked-chip--compact {
  padding: 0;
}

.dapp-staked-chip__icon {
  color: var(--g-warning);
}
</style>
