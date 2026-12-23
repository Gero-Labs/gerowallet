/**
 * This wallet's own DRep, for the three places that show it: Become a DRep, My governance and the
 * menu row. The rule for "registered" is `ownDRep.ts`; this holds the state that rule reads.
 *
 * One state per page context (module level), keyed by wallet: the directory row is fetched by the
 * governance pages (`refresh`) and only READ by the menu, so the menu costs no request. So that the
 * menu is still right after a reload, before any governance page has asked, the directory's last
 * answer is kept in `localStorage` beside the notes of the wallet's own DRep transactions. Both are
 * public facts (a transaction id, a yes or no); neither is a secret, and neither is trusted for
 * anything that signs: the screens that build a transaction read `standing`, never `registeredHint`.
 */
import { computed, reactive, watch, type ComputedRef } from 'vue';
import blockchainApi from '@/api/blockchain-api';
import { Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { isRegisteredDRep } from '@/modules/governance/views/becomeDRep.state';
import {
  ownDRepFromHistory,
  ownDRepStanding,
  readSubmissions,
  withSubmission,
  type OwnDRepHistory,
  type OwnDRepStanding,
  type OwnDRepSubmission,
} from '@/modules/governance/utils/ownDRep';
import type { DRepRecord } from '@/shared/utils/drepStats';
import { debugLog } from '@/utils/debug';

const STORAGE_KEY = 'gero.ownDRep.v1';
/** Wallets remembered at most; the oldest written goes first. */
const MAX_WALLETS = 24;

interface Remembered {
  submissions: OwnDRepSubmission[];
  /** The directory's last answer to "is this DRep registered". */
  listed?: boolean;
}

const state = reactive({
  /** `chain|network|credential` of the wallet this state belongs to. */
  key: '',
  loaded: false,
  failed: false,
  loading: false,
  record: null as DRepRecord | null,
  submissions: [] as OwnDRepSubmission[],
  listed: null as boolean | null,
});
let inFlight: { key: string; done: Promise<void> } | null = null;

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readAll(): Record<string, Remembered> {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(STORAGE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, Remembered>) : {};
  } catch {
    return {};
  }
}

function remember(key: string): void {
  if (!key) return;
  try {
    const all = readAll();
    delete all[key];
    all[key] = { submissions: state.submissions, ...(state.listed === null ? {} : { listed: state.listed }) };
    const keys = Object.keys(all);
    for (const old of keys.slice(0, Math.max(0, keys.length - MAX_WALLETS))) delete all[old];
    storage()?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (error) {
    // Private mode or a full quota: the state still holds for this page.
    debugLog('useOwnDRep: could not remember', error);
  }
}

/** Point the shared state at `key`, forgetting what belonged to another wallet. */
function adopt(key: string): void {
  if (state.key === key) return;
  const remembered = key ? readAll()[key] : undefined;
  state.key = key;
  state.loaded = false;
  state.failed = false;
  state.loading = false;
  state.record = null;
  state.submissions = withSubmission(readSubmissions(remembered?.submissions), null, Date.now());
  state.listed = typeof remembered?.listed === 'boolean' ? remembered.listed : null;
}

export interface OwnDRep {
  /** The 28-byte key hash, 56 hex characters. Empty for a wallet with no DRep key, or not on Cardano. */
  credentialHex: ComputedRef<string>;
  drepId: ComputedRef<string>;
  /** What the wallet's own confirmed transactions say, or null. */
  history: ComputedRef<OwnDRepHistory | null>;
  /** Registered or not, from the wallet's own evidence and THIS page's directory answer. Null while neither says. */
  standing: ComputedRef<OwnDRepStanding>;
  /**
   * `standing.registered`, or the directory's last remembered answer while that is null. For labels
   * only (the menu row, a card that is still loading): never the gate of a transaction flow.
   */
  registeredHint: ComputedRef<boolean | null>;
  /** The directory row of the last successful lookup, or null. */
  record: ComputedRef<DRepRecord | null>;
  lookup: ComputedRef<{ loaded: boolean; failed: boolean; loading: boolean }>;
  /** Ask the directory again. Keeps what is shown while it runs; never throws. */
  refresh: () => Promise<void>;
  /** Record a DRep transaction this wallet just submitted. */
  noteSubmission: (submission: OwnDRepSubmission) => void;
}

export function useOwnDRep(): OwnDRep {
  const onCardano = computed(() => walletStore.loggedWallet?.chain === Blockchain.CARDANO);
  const credentialHex = computed(() => (onCardano.value ? String(walletStore.keys?.drep129?.[0]?.cred ?? '').toLowerCase() : ''));
  const drepId = computed(() => (onCardano.value ? String(walletStore.keys?.drep129?.[0]?.address ?? '') : ''));
  const key = computed(() => {
    const wallet = walletStore.loggedWallet;
    return wallet && credentialHex.value && drepId.value ? `${wallet.chain}|${wallet.network}|${credentialHex.value}` : '';
  });
  watch(key, adopt, { immediate: true, flush: 'sync' });

  const current = computed(() => state.key === key.value && !!key.value);
  const history = computed(() =>
    current.value ? ownDRepFromHistory(walletStore.transactions, credentialHex.value, state.submissions) : null
  );
  const standing = computed(() =>
    ownDRepStanding(history.value, { loaded: current.value && state.loaded, record: current.value ? state.record : null })
  );
  const registeredHint = computed(() => standing.value.registered ?? (current.value ? state.listed : null));

  async function refresh(): Promise<void> {
    const wanted = key.value;
    const wallet = walletStore.loggedWallet;
    if (!wanted || !wallet) return;
    adopt(wanted);
    if (inFlight?.key === wanted) return inFlight.done;
    state.loading = true;
    // A retry after a failure is "asking", not "failed": what was loaded before still stands meanwhile.
    state.failed = false;
    const done = (async () => {
      try {
        const record = await blockchainApi.getDRepById(drepId.value, wallet.chain, wallet.network);
        if (state.key !== wanted) return;
        state.record = (record ?? null) as DRepRecord | null;
        state.loaded = true;
        state.failed = false;
        state.listed = isRegisteredDRep(state.record);
        remember(wanted);
      } catch (error) {
        // Unknown is neither registered nor unregistered: what was loaded before stays, flagged.
        debugLog('useOwnDRep: DRep lookup failed', error);
        if (state.key === wanted) state.failed = true;
      } finally {
        if (state.key === wanted) state.loading = false;
        if (inFlight?.key === wanted) inFlight = null;
      }
    })();
    inFlight = { key: wanted, done };
    return done;
  }

  function noteSubmission(submission: OwnDRepSubmission): void {
    if (!key.value) return;
    adopt(key.value);
    state.submissions = withSubmission(state.submissions, { ...submission, txId: submission.txId.toLowerCase() }, Date.now());
    remember(key.value);
  }

  return {
    credentialHex,
    drepId,
    history,
    standing,
    registeredHint,
    record: computed(() => (current.value ? state.record : null)),
    lookup: computed(() => ({
      loaded: current.value && state.loaded,
      failed: current.value && state.failed,
      loading: current.value && state.loading,
    })),
    refresh,
    noteSubmission,
  };
}

/** For specs: the shared state and what it remembered. */
export function resetOwnDRepForTests(): void {
  state.key = 'reset';
  adopt('');
  inFlight = null;
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    /* nothing to clear */
  }
}
