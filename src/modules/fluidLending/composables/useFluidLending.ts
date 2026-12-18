import { computed, ref, shallowRef } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { FluidLendingUnavailableError, loadFluidLending, type FluidLendingUnavailable } from '../fluidLendingClient';
import { lendingTotals } from '../lendingMath';
import type { FluidLendingSnapshot } from '../types';

/** The Lending tab's data: one snapshot per load, for the logged wallet's stake address. */
export function useFluidLending() {
  const snapshot = shallowRef<FluidLendingSnapshot | null>(null);
  const isLoading = ref(false);
  const unavailable = ref<FluidLendingUnavailable | null>(null);

  const totals = computed(() => {
    const s = snapshot.value;
    return s ? lendingTotals(s.lending, s.loans, s.markets) : null;
  });

  /** Each load's number: an answer that is not the latest (another wallet, a second Refresh) is dropped. */
  let request = 0;

  async function load(): Promise<void> {
    const mine = ++request;
    isLoading.value = true;
    try {
      const next = await loadFluidLending(walletStore.loggedWallet?.stakeAddress ?? '');
      if (mine !== request) return;
      snapshot.value = next;
      unavailable.value = null;
    } catch (e) {
      if (mine !== request) return;
      snapshot.value = null;
      unavailable.value = e instanceof FluidLendingUnavailableError ? e.reason : 'request-failed';
    } finally {
      if (mine === request) isLoading.value = false;
    }
  }

  return { snapshot, totals, isLoading, unavailable, load };
}
