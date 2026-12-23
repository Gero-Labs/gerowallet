import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { createSharedComposable, useIntervalFn, useLocalStorage } from '@vueuse/core';
import cashbackApi, { type CashbackClaimable } from '@/api/cashback-api';
import { readBringOptOut } from '@/chrome/bringAddressSharing';
import { useDropsClaimable } from '@/modules/drops/useDropsClaimable';
import { resolveRealFiReadClient } from '@/modules/realfi/services/realfiClient';
import { isClaimable, type RealFiOrder } from '@/modules/realfi/types';
import { hasPendingPoolDelegation } from '@/shared/utils/stakeCertificates';
import NetworkStore from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';
import { cashbackAvailable, realFiAvailable, stakingAvailable } from './earnAvailability';
import { stakingAction } from './earnActions';

/** How often an open page asks again, and how old an answer must be before a visit asks again. */
const REFRESH_MS = 30 * 60_000;
const VISIT_REFRESH_MS = 15_000;

/**
 * One read that belongs to a wallet. A new key empties it at once, so a wallet never shows another
 * one's answer; a failed refresh keeps what is known, and a late answer for an older key is dropped.
 */
function useWalletRead<T>(key: ComputedRef<string | null>, read: () => Promise<T[]>): { items: Ref<T[]>; load: () => Promise<void> } {
  const items = ref([]) as Ref<T[]>;
  let request = 0;
  async function load(): Promise<void> {
    const mine = ++request;
    if (!key.value) return;
    try {
      const answer = await read();
      if (mine === request) items.value = answer;
    } catch (error) {
      debugLog('[Earn] claimable read failed', error);
    }
  }
  watch(key, () => {
    items.value = [];
    void load();
  }, { immediate: true });
  return { items, load };
}

function useEarnActionsState() {
  const wallet = computed(() => walletStore.loggedWallet);
  /** The wallet's address when `offered` holds for it, else null: nothing is asked then. */
  const addressIf = (offered: (chain?: string, network?: string) => boolean) => computed<string | null>(() => {
    const w = wallet.value;
    return w && offered(w.chain, w.network) && typeof w.baseAddress === 'string' ? w.baseAddress : null;
  });

  const staking = computed(() => {
    const w = wallet.value;
    if (!stakingAvailable(w?.chain, w?.network, w?.baseAddress)) return null;
    return stakingAction({
      account: walletStore.account,
      autoWithdraw: walletStore.config?.autoWithdrawRewards === true,
      delegationPending: hasPendingPoolDelegation(walletStore.transactions),
    });
  });

  const realFiAddress = addressIf(realFiAvailable);
  const { items: orders, load: loadOrders } = useWalletRead<RealFiOrder>(realFiAddress, async () => {
    const resolved = await resolveRealFiReadClient(wallet.value.network);
    return resolved.status === 'ok' ? resolved.client.getOrders(realFiAddress.value as string) : [];
  });
  /** Follows the chain tip, so an unstake turns claimable without another read. */
  const realFiReady = computed(() => orders.value.some((order) => isClaimable(order, NetworkStore.getCurrentSlot())));

  const cashbackAddress = addressIf(cashbackAvailable);
  // The "Shop & Earn popups" switch is the user's say on sharing the address with Bring: off, nothing is asked.
  const { items: cashback, load: loadCashback } = useWalletRead<CashbackClaimable>(cashbackAddress, async () =>
    (await readBringOptOut()) ? [] : cashbackApi.claimable(cashbackAddress.value as string));

  const drops = useDropsClaimable();

  /** Wallets that have seen the hub since they had nothing staked: the invitation to stake is badged once. */
  const stakeInviteSeen = useLocalStorage<number[]>('gero.earn.stakeInviteSeen', [], { writeDefaults: false });
  function markSeen(): void {
    const id = wallet.value?.id;
    if (staking.value?.kind === 'start' && id != null && !stakeInviteSeen.value.includes(id)) {
      stakeInviteSeen.value = [...stakeInviteSeen.value, id];
    }
  }

  /** Products with something to claim or do: the number on the Earn menu item. */
  const count = computed(() => {
    const stakingCounts = !!staking.value
      && (staking.value.kind !== 'start' || !stakeInviteSeen.value.includes(wallet.value?.id));
    return [stakingCounts, realFiReady.value, cashback.value.length > 0, drops.status.value === 'ready'].filter(Boolean).length;
  });

  let readAt = Date.now();
  function refresh(): void {
    readAt = Date.now();
    void loadOrders();
    void loadCashback();
    void drops.load({ quiet: true });
  }
  /** On a visit to Earn, or on leaving it after a claim. The first read of a wallet is recent enough. */
  function refreshIfOld(): void {
    if (Date.now() - readAt >= VISIT_REFRESH_MS) refresh();
  }
  useIntervalFn(() => { if (!document.hidden) refresh(); }, REFRESH_MS);

  return { staking, realFiReady, cashback, dropsStatus: drops.status, dropsRows: drops.rows, count, markSeen, refreshIfOld };
}

/**
 * What a wallet can claim or do on the Earn page. One state per page, shared by the menu's count and
 * the hub's cards, so both always say the same and each source is read once.
 */
export const useEarnActions = createSharedComposable(useEarnActionsState);
