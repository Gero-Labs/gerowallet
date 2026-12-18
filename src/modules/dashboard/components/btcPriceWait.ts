import { computed, onMounted, onUnmounted, ref, type ComputedRef } from 'vue';
import { priceStore } from '@/stores/priceStore';

/** How long a card shimmers for the BTC price before it shows that there is none. */
export const BTC_PRICE_WAIT_MS = 10_000;

/**
 * Whether a card should still show its loading placeholder for the BTC price, and whether it
 * has given up. The placeholder holds the card's height while the price loads; with no price
 * after BTC_PRICE_WAIT_MS (offline, the feed down) the card shows a static dash in the same
 * place instead of shimmering for ever.
 */
export function useBtcPriceWait(): { waiting: ComputedRef<boolean>; gaveUp: ComputedRef<boolean> } {
  const timedOut = ref(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  onMounted(() => { timer = setTimeout(() => { timedOut.value = true; }, BTC_PRICE_WAIT_MS); });
  onUnmounted(() => { if (timer) clearTimeout(timer); });
  const hasPrice = computed(() => !!priceStore.btcUsd);
  return {
    waiting: computed(() => !hasPrice.value && !timedOut.value),
    gaveUp: computed(() => !hasPrice.value && timedOut.value),
  };
}
