import { computed, onScopeDispose, ref, watch } from 'vue';
import type { ConfirmingFunds } from '@/chrome/utxoProofGate';
import { walletStore } from '@/stores/walletStore';
import { formatAda } from '@/shared/utils/format';
import { isConfirmingOverdue } from '@/shared/utils/confirmingFunds';
import { useTranslation } from '@/shared/composables/useTranslation';

const NONE: ConfirmingFunds = { count: 0, lovelace: '0', units: [], since: 0 };
/** How often "unanswered for long" is looked at again, and only while something is confirming. */
export const CONFIRMING_TICK_MS = 15_000;

/**
 * Funds in the balance whose check against the chain is still running (utxoProofGate.ts,
 * issue 1515), in words. They are shown and spendable, so this is a status and nothing more:
 * the network status tooltip and the dot on its icon say it (ContentLayout), and Mini Gero's
 * dot. Never a line on the page.
 */
export function useConfirmingFunds() {
  const { t } = useTranslation();
  const confirming = computed<ConfirmingFunds>(() => walletStore.unconfirmedFunds?.confirming ?? NONE);
  const active = computed(() => confirming.value.count > 0);
  const hideBalances = computed(() => walletStore.config?.hideBalances || false);

  const amount = computed(() => {
    try {
      return formatAda(BigInt(confirming.value.lovelace || '0'));
    } catch {
      return formatAda(0);
    }
  });
  /** Never the figure while balances are hidden. */
  const shownAmount = computed(() => (hideBalances.value ? '••••••' : amount.value));

  // The check usually ends within moments. When it has stayed unanswered for long the words and
  // the tone change; the funds stay where they are.
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;
  function stopClock(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }
  watch(active, (isActive) => {
    stopClock();
    if (!isActive) return;
    now.value = Date.now();
    timer = setInterval(() => { now.value = Date.now(); }, CONFIRMING_TICK_MS);
  }, { immediate: true });
  onScopeDispose(stopClock);

  const overdue = computed(() => isConfirmingOverdue(confirming.value.since, now.value));
  const hasTokens = computed(() => confirming.value.units.length > 0);

  /** "Confirming ₳25", or the words alone while balances are hidden. */
  const label = computed(() => {
    if (overdue.value) {
      return hideBalances.value
        ? t('wallet.unconfirmedFunds.overdueShort')
        : t('wallet.unconfirmedFunds.overdue', { amount: shownAmount.value });
    }
    return hideBalances.value
      ? t('wallet.unconfirmedFunds.confirmingShort')
      : t('wallet.unconfirmedFunds.confirming', { amount: shownAmount.value });
  });
  /** The sentence that says the funds are in the balance and usable. */
  const hint = computed(() => {
    const key = overdue.value
      ? (hasTokens.value ? 'wallet.unconfirmedFunds.overdueHintTokens' : 'wallet.unconfirmedFunds.overdueHint')
      : (hasTokens.value ? 'wallet.unconfirmedFunds.confirmingHintTokens' : 'wallet.unconfirmedFunds.confirmingHint');
    return t(key, { amount: shownAmount.value });
  });

  return { active, overdue, label, hint };
}
