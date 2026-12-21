/**
 * The DRep Gero suggests to someone who is choosing one: its own (utils/recommendedDRep.ts, where
 * the rules are).
 *
 * This decides WHETHER there is a suggestion to show to this wallet right now. It answers with the
 * DRep's own directory record or with nothing, and everything that could make the suggestion wrong
 * or unwelcome ends in nothing:
 *
 *  - the kill switch or governance itself is off, the wallet is not a Cardano wallet, or the network has no entry;
 *  - the record could not be read, is another DRep's, or says the DRep is retired or inactive (a suggestion to
 *    delegate to a DRep whose votes do not count would be a bad one, whoever runs it);
 *  - the wallet already delegates to it, or IS it (its own DRep key);
 *  - the user hid it. Hiding is offered wherever it is shown and honoured everywhere, on this
 *    device, for every wallet: someone who said no once is not asked again on another screen.
 *
 * It never delegates and never picks: the host shows the card, and the user presses Delegate, or
 * does not.
 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import blockchainApi from '@/api/blockchain-api';
import { Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { recommendedDRepId } from '@/utils/recommendedDRep';
import { parseDRepId, sameDRep } from '@/shared/utils/drepId';
import { drepStats, type DRepRecord } from '@/shared/utils/drepStats';
import { drepDisplayName } from '@/shared/utils/drepView';
import { drepImageSource } from '@/modules/governance/utils/govAnchor';
import type { DelegateTarget } from '@/modules/governance/composables/useDRepDelegation';
import { debugLog } from '@/utils/debug';

/** Per device, not per wallet: someone who hid the suggestion does not want it back with the next wallet. */
const HIDDEN_KEY = 'gero.recommendedDRep.hidden.v1';

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

const hidden = ref(readHidden());

// Closing it in one open page closes it in the others at once, not at their next reload: the
// dashboard and the side panel share this storage, and a `storage` event reaches every OTHER open
// page of the extension (the page that made the change has set `hidden` itself). A cleared
// storage arrives with no key.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === HIDDEN_KEY) hidden.value = readHidden();
  });
}

/**
 * Wallets that signed a delegation to this DRep on this page. The account can still name the old
 * one for a while after the transaction is confirmed, and they must not be asked again.
 */
const accepted = ref<string[]>([]);

/** One read per network for the page's life, shared by every screen that asks, once it found the record. */
const lookups = new Map<string, Promise<DRepRecord | null>>();

function lookup(id: string, chain: string, network: string): Promise<DRepRecord | null> {
  const key = `${network}|${id}`;
  let pending = lookups.get(key);
  if (!pending) {
    // Inside the chain, so that a client that throws before it returns a promise ends in "no
    // suggestion" like any other failed read, and never in a broken page.
    pending = Promise.resolve()
      .then(() => blockchainApi.getDRepById(id, chain, network))
      .then((record) => {
        const found = underReviewedId(id, (record as DRepRecord | null) ?? null);
        // "No such DRep" for a reviewed id is the directory behind the chain, not a fact to keep
        // for the page's life: like a failed read, the next screen that asks may get the record.
        if (!found) lookups.delete(key);
        return found;
      })
      .catch((error: unknown) => {
        debugLog('useRecommendedDRep: lookup failed', error);
        // Not remembered: the next screen that asks may reach the directory.
        lookups.delete(key);
        return null;
      });
    lookups.set(key, pending);
  }
  return pending;
}

/**
 * The record under the reviewed id, or null when the directory answered with another DRep. What
 * gets signed comes from the reviewed id alone: the record's own `hex` and `has_script` are
 * replaced, so an answer that is wrong about them cannot point the vote at someone else.
 */
function underReviewedId(id: string, record: DRepRecord | null): DRepRecord | null {
  const reviewed = parseDRepId(id);
  if (!record || !reviewed || !sameDRep(record.drep_id, id)) return null;
  return { ...record, drep_id: id, hex: reviewed.credentialHex, has_script: reviewed.credentialType === 'scriptHash' };
}

/** Registered and counting. Anything else, an unreadable flag included, is not worth suggesting. */
function inGoodStanding(record: DRepRecord | null): record is DRepRecord {
  return !!record && record.registered !== false && record.active === true;
}

/**
 * Who the suggestion is being made to: a wallet with no DRep at all, or one that has made a
 * choice already (another DRep, abstain or no confidence) and is asked to consider this one.
 */
export type RecommendedDRepAudience = 'none' | 'other';

export interface UseRecommendedDRep {
  /** The record to show, or null when there is nothing to suggest to this wallet. */
  suggestion: ComputedRef<DRepRecord | null>;
  /**
   * Who is being asked, for the screens that word it differently (RecommendedDRepNudge.vue).
   * Null with no suggestion, and while the wallet's account is not loaded: "you have no DRep"
   * said to a wallet that has one is worse than saying nothing for a moment.
   */
  audience: ComputedRef<RecommendedDRepAudience | null>;
  /** The record is still being read. */
  loading: ComputedRef<boolean>;
  /** The user signed a delegation to it: do not ask this wallet again on this page. */
  accept: () => void;
  /** Hide the suggestion on every screen, on this device, for good. */
  hide: () => void;
  hidden: Ref<boolean>;
}

export function useRecommendedDRep(): UseRecommendedDRep {
  const record = ref<DRepRecord | null>(null);
  const reading = ref(false);

  const id = computed(() => {
    // With governance off, every page the suggestion leads to redirects home.
    if (!featureFlagsStore.isRecommendedDRepEnabled() || !featureFlagsStore.isGovernanceEnabled()) return null;
    const wallet = walletStore.loggedWallet;
    if (!wallet || wallet.chain !== Blockchain.CARDANO) return null;
    return recommendedDRepId(wallet.network);
  });

  watch(
    id,
    async (next) => {
      record.value = null;
      const wallet = walletStore.loggedWallet;
      reading.value = !!next && !!wallet;
      if (!next || !wallet) return;
      const found = await lookup(next, wallet.chain, wallet.network);
      // A wallet switch while the read was out must not show the old network's record.
      if (id.value !== next) return;
      record.value = found;
      reading.value = false;
    },
    { immediate: true }
  );

  const suggestion = computed(() => {
    if (!id.value || !inGoodStanding(record.value)) return null;
    if (hidden.value) return null;
    if (accepted.value.includes(String(walletStore.loggedWallet?.id))) return null;
    if (sameDRep(walletStore.account?.drep_id, id.value)) return null;
    const own = walletStore.keys?.drep129 ?? [];
    if (own.some((key) => sameDRep(key?.address, id.value))) return null;
    return record.value;
  });

  const audience = computed<RecommendedDRepAudience | null>(() => {
    if (!suggestion.value) return null;
    const account = walletStore.account;
    if (!account) return null;
    return account.drep_id ? 'other' : 'none';
  });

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

  return { suggestion, audience, loading: computed(() => reading.value && !hidden.value), accept, hide, hidden };
}

/** What the delegation dialog needs to know about a directory record. */
export function delegateTargetOf(record: DRepRecord): DelegateTarget {
  const id = String(record?.drep_id ?? '');
  return {
    id,
    name: drepDisplayName(record) ?? id,
    image: drepImageSource(record),
    delegators: Array.isArray(record?.delegators) ? record.delegators.length : 0,
    votes: Array.isArray(record?.votes) ? record.votes.length : 0,
    voting_power: drepStats(record)?.votingPower ?? 0n,
    hex: record?.hex ?? undefined,
    has_script: record?.has_script ?? false,
    links: record?.metadata?.meta_json?.body?.['references'],
  };
}

/** Test seam: forget what was read and what was hidden. */
export function resetRecommendedDRepForTests(): void {
  lookups.clear();
  accepted.value = [];
  hidden.value = readHidden();
}
