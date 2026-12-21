/**
 * Gero's own stake pool (`geroPool` in utils/networks.ts), suggested to a wallet that is not
 * staking, or that stakes with another pool. The counterpart of the DRep suggestion, under the
 * same rules (utils/recommendedDRep.ts): it says it is Gero's own, it is one closable line,
 * nothing is chosen or signed until the user does it, and closing it anywhere closes it
 * everywhere, on this device, for good.
 *
 * One rule of its own: it never claims or implies better rewards, and it shows the pool's real
 * return with the reasons (RecommendedPoolNudge.vue). A user who moves for the team should not
 * find out afterwards what the move costs.
 *
 * Everything that could make the suggestion wrong ends in no suggestion: the kill switch, another
 * chain, a network with no Gero pool, an account that is not loaded, a pool that cannot be read,
 * is retiring or is saturated, and a wallet that stakes with it already.
 */
import { computed, ref, watch, type ComputedRef } from 'vue';
import blockchainApi from '@/api/blockchain-api';
import { Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { debugLog } from '@/utils/debug';

/** The fields of the backend's pool record that are read here. The delegation dialog gets it whole. */
export interface RecommendedPool {
  pool_id_bech32: string;
  ros?: number | null;
  live_saturation?: number | null;
  retiring_epoch?: number | null;
  pool_status?: string | null;
}

/** `none`: the wallet is not staking. `other`: it stakes with another pool. */
export type RecommendedPoolAudience = 'none' | 'other';

const HIDDEN_KEY = 'gero.recommendedPool.hidden.v1';

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

const hidden = ref(readHidden());

// The dashboard and the side panel share this storage: closed in one, closed in the other.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === HIDDEN_KEY) hidden.value = readHidden();
  });
}

/**
 * Wallets that signed a delegation to this pool on this page. The account can still name the old
 * pool for a while after the transaction is confirmed, and they must not be asked again.
 */
const accepted = ref<string[]>([]);

/** One read per network for the page's life, once it found the pool. */
const lookups = new Map<string, Promise<RecommendedPool | null>>();

function lookup(id: string, chain: string, network: string): Promise<RecommendedPool | null> {
  const key = `${network}|${id}`;
  let pending = lookups.get(key);
  if (!pending) {
    pending = Promise.resolve()
      // Not through stakingStore: its `currentPool` is the pool the staking card shows as the user's.
      .then(() => blockchainApi.getPoolById(id, chain, network))
      .then((pool) => {
        const answer = pool as RecommendedPool | null;
        // Another pool under Gero's name is no answer: the delegation is built from this record's id.
        const found = answer?.pool_id_bech32 === id ? answer : null;
        if (!found) lookups.delete(key);
        return found;
      })
      .catch((error: unknown) => {
        debugLog('useRecommendedPool: lookup failed', error);
        lookups.delete(key);
        return null;
      });
    lookups.set(key, pending);
  }
  return pending;
}

function inGoodStanding(pool: RecommendedPool): boolean {
  return pool.retiring_epoch == null
    && !/^retir/i.test(pool.pool_status ?? '')
    && Number(pool.live_saturation ?? 0) < 100;
}

export interface UseRecommendedPool {
  /** The pool to suggest to this wallet, or null. */
  suggestion: ComputedRef<RecommendedPool | null>;
  /** Who is being asked. Null exactly when there is no suggestion. */
  audience: ComputedRef<RecommendedPoolAudience | null>;
  /** The pool is still being read. */
  loading: ComputedRef<boolean>;
  /** The user signed a delegation to it: do not ask this wallet again on this page. */
  accept: () => void;
  /** Hide the suggestion on every screen, on this device, for good. */
  hide: () => void;
}

export function useRecommendedPool(): UseRecommendedPool {
  const pool = ref<RecommendedPool | null>(null);
  const reading = ref(false);

  const id = computed(() => {
    if (!featureFlagsStore.isRecommendedPoolEnabled()) return null;
    const wallet = walletStore.loggedWallet;
    if (!wallet || wallet.chain !== Blockchain.CARDANO) return null;
    return networks.resolvePool(wallet.chain, wallet.network) || null;
  });

  /** Who would be asked, before the pool itself is known: nobody else causes a read. */
  const candidate = computed<RecommendedPoolAudience | null>(() => {
    const account = walletStore.account;
    if (!id.value || hidden.value || !account || account.pool_id === id.value) return null;
    if (accepted.value.includes(String(walletStore.loggedWallet?.id))) return null;
    return account.pool_id ? 'other' : 'none';
  });

  watch(
    () => (candidate.value ? id.value : null),
    async (next) => {
      pool.value = null;
      const wallet = walletStore.loggedWallet;
      reading.value = !!next && !!wallet;
      if (!next || !wallet) return;
      const found = await lookup(next, wallet.chain, wallet.network);
      if (id.value !== next) return;
      pool.value = found;
      reading.value = false;
    },
    { immediate: true }
  );

  const suggestion = computed(() =>
    candidate.value && pool.value && inGoodStanding(pool.value) ? pool.value : null
  );
  const audience = computed(() => (suggestion.value ? candidate.value : null));

  function accept(): void {
    accepted.value = [...accepted.value, String(walletStore.loggedWallet?.id)];
  }

  function hide(): void {
    hidden.value = true;
    try {
      localStorage.setItem(HIDDEN_KEY, '1');
    } catch {
      // Hidden for this page at least.
    }
  }

  return { suggestion, audience, loading: computed(() => !!candidate.value && reading.value), accept, hide };
}

/** Specs only: what this module remembers for the page's life. */
export function resetRecommendedPoolForTests(): void {
  lookups.clear();
  accepted.value = [];
  hidden.value = readHidden();
}
