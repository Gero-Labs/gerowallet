import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { createSharedComposable, useIntervalFn, useLocalStorage } from '@vueuse/core';
import cashbackApi, { type CashbackClaimable } from '@/api/cashback-api';
import { readBringOptOut } from '@/chrome/bringAddressSharing';
import { useDropsClaimable } from '@/modules/drops/useDropsClaimable';
import { resolveRealFiReadClient } from '@/modules/realfi/services/realfiClient';
import { isClaimable, type RealFiOrder } from '@/modules/realfi/types';
import { hasPendingPoolDelegation } from '@/shared/utils/stakeCertificates';
import NetworkStore from '@/stores/networkStore';
import { walletStore, withdrawableRewards } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';
import { cashbackAvailable, realFiAvailable, stakingAvailable } from './earnAvailability';
import { MIN_REWARDS_LOVELACE, stakingAction } from './earnActions';
import { hasNews, rewardsMark, settleRead, type ClaimMarks } from './earnSeen';

/** A product with something to claim or withdraw. */
export type EarnClaimId = 'staking' | 'cashback' | 'realfi' | 'drops';
export interface EarnClaim {
  id: EarnClaimId;
  /** What is waiting, for telling a new claim from one the user has read about (`earnSeen.ts`). */
  marks: ClaimMarks;
  unread: boolean;
}
/** What the user has read, by wallet id. */
type ReadClaims = Record<string, Partial<Record<EarnClaimId, ClaimMarks>>>;

/** How often an open page asks again, and how old an answer must be before a visit asks again. */
const REFRESH_MS = 30 * 60_000;
const VISIT_REFRESH_MS = 15_000;

/**
 * One read that belongs to a wallet. A new key empties it at once, so a wallet never shows another
 * one's answer; a failed refresh keeps what is known, and a late answer for an older key is dropped.
 * `answered` runs for each answer that is kept.
 */
function useWalletRead<T>(key: ComputedRef<string | null>, read: () => Promise<T[]>, answered?: (items: T[]) => void): { items: Ref<T[]>; load: () => Promise<void> } {
  const items = ref([]) as Ref<T[]>;
  let request = 0;
  async function load(): Promise<void> {
    const mine = ++request;
    const asked = key.value;
    if (!asked) return;
    try {
      const answer = await read();
      if (mine !== request || key.value !== asked) return;
      items.value = answer;
      answered?.(answer);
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

function cashbackMarks(rows: CashbackClaimable[]): ClaimMarks {
  const marks: Record<string, number> = {};
  for (const { symbol, amount } of rows) marks[symbol] = (marks[symbol] ?? 0) + amount;
  return marks;
}

function useEarnActionsState() {
  const wallet = computed(() => walletStore.loggedWallet);
  /** The wallet's address when `offered` holds for it, else null: nothing is asked then. */
  const addressIf = (offered: (chain?: string, network?: string) => boolean) => computed<string | null>(() => {
    const w = wallet.value;
    return w && offered(w.chain, w.network) && typeof w.baseAddress === 'string' ? w.baseAddress : null;
  });

  /** Kept in the extension's own storage, so the dashboard and the side panel agree. */
  const read = useLocalStorage<ReadClaims>('gero.earn.readClaims', {}, { writeDefaults: false });
  function setRead(id: EarnClaimId, marks: ClaimMarks): void {
    const walletId = wallet.value?.id;
    if (walletId == null) return;
    read.value = { ...read.value, [walletId]: { ...read.value[walletId], [id]: marks } };
  }
  /** A claim changed or was made: what comes after it counts as new. */
  function settle(id: EarnClaimId, now: ClaimMarks, gone: 'forget' | 'keep'): void {
    const before = read.value[wallet.value?.id]?.[id];
    if (!before) return;
    const after = settleRead(before, now, gone);
    if (after !== before) setRead(id, after);
  }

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
  const realFiClaims = computed(() => orders.value.filter((order) => isClaimable(order, NetworkStore.getCurrentSlot())));
  const realFiReady = computed(() => realFiClaims.value.length > 0);

  const cashbackAddress = addressIf(cashbackAvailable);
  // The "Shop & Earn popups" switch is the user's say on sharing the address with Bring: off, nothing is asked.
  const { items: cashback, load: loadCashback } = useWalletRead<CashbackClaimable>(cashbackAddress, async () =>
    (await readBringOptOut()) ? [] : cashbackApi.claimable(cashbackAddress.value as string),
  (rows) => settle('cashback', cashbackMarks(rows), 'forget'));

  const drops = useDropsClaimable();
  const dropsMarks = computed<ClaimMarks>(() => Object.fromEntries(drops.rows.value.map((row) => [row.id, 0])));
  watch([drops.status, dropsMarks], ([status, marks]) => {
    if (status === 'ready' || status === 'none') settle('drops', marks, 'forget');
  }, { immediate: true });

  const stakingMarks = computed<ClaimMarks | null>(() => {
    const action = staking.value;
    // One name for both kinds: gaining or losing a vote delegate brings no new rewards.
    return action && action.kind !== 'start' ? { rewards: rewardsMark(action.lovelace) } : null;
  });
  /**
   * This wallet earned rewards and holds none worth a badge: they were withdrawn. A placeholder
   * account also reads as no rewards, but its lifetime total is zero too.
   */
  const rewardsWithdrawn = computed(() => {
    const account = walletStore.account;
    return !!account && account.walletId === wallet.value?.id && withdrawableRewards(account.rewards_sum) > 0n
      && withdrawableRewards(account.withdrawable_amount) < MIN_REWARDS_LOVELACE;
  });
  // At a wallet switch the account may still be the last wallet's.
  watch([stakingMarks, rewardsWithdrawn, () => wallet.value?.id], ([marks, withdrawn, id]) => {
    const owner = walletStore.account?.walletId;
    if (withdrawn) settle('staking', {}, 'forget');
    else if (marks && (owner == null || owner === id)) settle('staking', marks, 'keep');
  }, { immediate: true });

  /** What can be claimed or withdrawn now, read or not. */
  const claims = computed<EarnClaim[]>(() => {
    const waiting: [EarnClaimId, ClaimMarks | null][] = [
      ['staking', stakingMarks.value],
      ['cashback', cashback.value.length > 0 ? cashbackMarks(cashback.value) : null],
      ['realfi', realFiReady.value ? Object.fromEntries(realFiClaims.value.map((o) => [`${o.txHash}#${o.outputIndex}`, 0])) : null],
      ['drops', drops.status.value === 'ready' ? dropsMarks.value : null],
    ];
    const known = read.value[wallet.value?.id];
    return waiting.flatMap(([id, marks]) => (marks ? [{ id, marks, unread: hasNews(marks, known?.[id]) }] : []));
  });
  const unreadClaims = computed(() => claims.value.filter((claim) => claim.unread).length);
  /** The user read about this claim (all of them without an id): Earn stops counting it until there is a new one. */
  function markRead(id?: EarnClaimId): void {
    for (const claim of claims.value) {
      if (claim.unread && (id === undefined || claim.id === id)) setRead(claim.id, claim.marks);
    }
  }

  /** Wallets that have seen the hub since they had nothing staked: the invitation to stake is badged once. */
  const stakeInviteSeen = useLocalStorage<number[]>('gero.earn.stakeInviteSeen', [], { writeDefaults: false });
  function markSeen(): void {
    const id = wallet.value?.id;
    if (staking.value?.kind === 'start' && id != null && !stakeInviteSeen.value.includes(id)) {
      stakeInviteSeen.value = [...stakeInviteSeen.value, id];
    }
  }

  /** Unread claims, and the invitation to stake until the hub was seen: the number on the Earn menu item. */
  const count = computed(() => {
    const invited = staking.value?.kind === 'start' && !stakeInviteSeen.value.includes(wallet.value?.id);
    return unreadClaims.value + (invited ? 1 : 0);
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

  return {
    staking, realFiReady, cashback, dropsStatus: drops.status, dropsRows: drops.rows,
    claims, unreadClaims, markRead, count, markSeen, refreshIfOld,
  };
}

/**
 * What a wallet can claim or do on the Earn page. One state per page, shared by the menu's count, the
 * bell and the hub's cards, so all always say the same and each source is read once.
 */
export const useEarnActions = createSharedComposable(useEarnActionsState);
