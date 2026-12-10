<template>
  <!-- A token detail's holding, split: what can be sent, what each dApp holds, and how to get it
       back. Shown only where something is staked. -->
  <div class="dapp-staked-breakdown" data-test="dapp-staked-breakdown">
    <dl class="dapp-staked-breakdown__rows glass-tier">
      <div v-if="available !== null" class="dapp-staked-breakdown__row">
        <dt class="t-caption">{{ $t('common.available') }}</dt>
        <dd class="t-body-sm g-num" data-test="dapp-staked-available">{{ amount(available ?? 0) }}</dd>
      </div>
      <div v-for="part in parts" :key="part.dappName" class="dapp-staked-breakdown__row">
        <dt class="t-caption">
          <v-icon size="x-small" class="dapp-staked-breakdown__lock" aria-hidden="true">mdi-lock-outline</v-icon>
          {{ $t('dappStaked.stakedIn', { dapp: part.dappName }) }}
        </dt>
        <dd class="t-body-sm g-num">{{ amount(part.balance) }}</dd>
      </div>
    </dl>
    <p v-for="dapp in dappNames" :key="dapp" class="dapp-staked-breakdown__hint t-caption">
      {{ $t(ada ? 'dappStaked.adaUnstakeHint' : 'dappStaked.unstakeHint', { dapp }) }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatAmount2 } from '@/shared/utils/format';

const props = defineProps<{
  /** The spendable part, in whole units; null for a row with no spendable part of its own. */
  available: number | null;
  /** Each dApp's part, in whole units. */
  parts: { dappName: string; balance: number }[];
  ticker: string;
  /** The wallet hides its balances: the lines keep their labels, the amounts are masked. */
  hideAmounts?: boolean;
  /** What is staked is ADA (a staked-ADA row), not tokens: the hint says so. */
  ada?: boolean;
}>();

const amount = (value: number) => (props.hideAmounts ? '••••••' : `${formatAmount2(value)} ${props.ticker}`.trim());

const dappNames = computed(() => [...new Set(props.parts.map(part => part.dappName))]);
</script>

<style scoped lang="scss">
.dapp-staked-breakdown__rows {
  margin: 0;
  padding: var(--g-s-1) var(--g-s-3);
}

.dapp-staked-breakdown__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) 0;

  & + & {
    border-top: 1px solid var(--g-hairline-1);
  }

  dt {
    display: inline-flex;
    align-items: center;
    gap: var(--g-s-1);
    color: var(--g-text-2);
  }

  // The amount and its ticker stay on one line; a long dApp name wraps on the left instead.
  dd {
    margin: 0;
    color: var(--g-text-1);
    text-align: right;
    white-space: nowrap;
  }
}

.dapp-staked-breakdown__lock {
  color: var(--g-warning);
}

.dapp-staked-breakdown__hint {
  margin: var(--g-s-2) 0 0;
  color: var(--g-text-2);
}
</style>
