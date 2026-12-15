<template>
  <!-- Funds in the balance whose check against the chain is still running (utxoProofGate.ts,
       issue 1515). They are shown and spendable; this only says so, quietly, and it is mounted
       where it moves nothing (the dashboard header, a corner of the panel's balance). Never a
       banner: the first version put one above the page and took the funds out of the balance and
       the token table meanwhile, which read as funds gone missing. -->
  <span
    v-if="confirming.count > 0"
    class="confirming-chip t-caption"
    :class="{ 'confirming-chip--overdue': overdue }"
    role="status"
    :aria-label="$t(hintKey, { amount: shownAmount })"
    :title="$t(hintKey, { amount: shownAmount })"
    :data-test="overdue ? 'confirming-chip-overdue' : 'confirming-chip'"
  >
    <v-icon size="x-small" class="confirming-chip__icon" aria-hidden="true">
      {{ overdue ? 'mdi-clock-alert-outline' : 'mdi-clock-check-outline' }}
    </v-icon>
    <span class="text-truncate">{{ $t(textKey, { amount: shownAmount }) }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { ConfirmingFunds } from '@/chrome/utxoProofGate';
import { walletStore } from '@/stores/walletStore';
import { formatAda } from '@/shared/utils/format';
import { isConfirmingOverdue } from '@/shared/utils/confirmingFunds';

const props = defineProps<{
  /** No amount: the word alone, for a narrow place. */
  compact?: boolean;
}>();

const NONE: ConfirmingFunds = { count: 0, lovelace: '0', units: [], since: 0 };
const confirming = computed<ConfirmingFunds>(() => walletStore.unconfirmedFunds?.confirming ?? NONE);
const hideBalances = computed(() => walletStore.config?.hideBalances || false);

const amount = computed(() => {
  try {
    return formatAda(BigInt(confirming.value.lovelace || '0'));
  } catch {
    return formatAda(0);
  }
});
/** What the hint and the long text name: never the figure while balances are hidden. */
const shownAmount = computed(() => (hideBalances.value ? '••••••' : amount.value));

// The check usually ends within moments. When it has stayed unanswered for long, the words and
// the tone change; the funds stay where they are. `now` only moves while something is confirming.
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
function stopClock(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
watch(() => confirming.value.count > 0, (active) => {
  stopClock();
  if (!active) return;
  now.value = Date.now();
  timer = setInterval(() => { now.value = Date.now(); }, 15_000);
}, { immediate: true });
onBeforeUnmount(stopClock);

const overdue = computed(() => isConfirmingOverdue(confirming.value.since, now.value));
const short = computed(() => props.compact || hideBalances.value);
const hasTokens = computed(() => confirming.value.units.length > 0);

const textKey = computed(() => {
  if (overdue.value) return short.value ? 'wallet.unconfirmedFunds.overdueShort' : 'wallet.unconfirmedFunds.overdue';
  return short.value ? 'wallet.unconfirmedFunds.confirmingShort' : 'wallet.unconfirmedFunds.confirming';
});
const hintKey = computed(() => {
  if (overdue.value) return hasTokens.value ? 'wallet.unconfirmedFunds.overdueHintTokens' : 'wallet.unconfirmedFunds.overdueHint';
  return hasTokens.value ? 'wallet.unconfirmedFunds.confirmingHintTokens' : 'wallet.unconfirmedFunds.confirmingHint';
});
</script>

<style scoped lang="scss">
// A quiet line of text, not a box: nothing here should read as a warning.
.confirming-chip {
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

.confirming-chip__icon {
  color: var(--g-text-3);
}

// Unanswered for long: the warning pair, as GNote uses it.
.confirming-chip--overdue {
  color: var(--g-warning);
  background: var(--g-warning-fill);
}

.confirming-chip--overdue .confirming-chip__icon {
  color: inherit;
}
</style>
