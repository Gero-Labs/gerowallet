/**
 * The DRep Gero suggests to someone who is choosing one: its own (utils/recommendedDRep.ts, where
 * the rules are).
 *
 * This decides WHETHER there is a suggestion to show to this wallet right now. It answers with the
 * DRep's own directory record or with nothing, and everything that could make the suggestion wrong
 * or unwelcome ends in nothing:
 *
 *  - the kill switch is off, the wallet is not a Cardano wallet, or the network has no entry;
 *  - the record could not be read, or says the DRep is retired or inactive (a suggestion to
 *    delegate to a DRep whose votes do not count would be a bad one, whoever runs it);
 *  - the wallet already delegates to it, or IS it (its own DRep key);
 *  - the user hid it. Hiding is offered in the directory and honoured everywhere, on this device,
 *    for every wallet: someone who said no once is not asked again on another screen.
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
import { sameDRep } from '@/shared/utils/drepId';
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

/** One read per network for the page's life, shared by every screen that asks. */
const lookups = new Map<string, Promise<DRepRecord | null>>();

function lookup(id: string, chain: string, network: string): Promise<DRepRecord | null> {
  const key = `${network}|${id}`;
  let pending = lookups.get(key);
  if (!pending) {
    // Inside the chain, so that a client that throws before it returns a promise ends in "no
    // suggestion" like any other failed read, and never in a broken page.
    pending = Promise.resolve()
      .then(() => blockchainApi.getDRepById(id, chain, network))
      .then((record) => (record as DRepRecord | null) ?? null)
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

/** Registered and counting. Anything else, an unreadable flag included, is not worth suggesting. */
function inGoodStanding(record: DRepRecord | null): record is DRepRecord {
  return !!record && record.registered !== false && record.active === true;
}

export interface UseRecommendedDRep {
  /** The record to show, or null when there is nothing to suggest to this wallet. */
  suggestion: ComputedRef<DRepRecord | null>;
  /** Hide the suggestion on every screen, on this device, for good. */
  hide: () => void;
  hidden: Ref<boolean>;
}

export function useRecommendedDRep(): UseRecommendedDRep {
  const record = ref<DRepRecord | null>(null);

  const id = computed(() => {
    if (!featureFlagsStore.isRecommendedDRepEnabled()) return null;
    const wallet = walletStore.loggedWallet;
    if (!wallet || wallet.chain !== Blockchain.CARDANO) return null;
    return recommendedDRepId(wallet.network);
  });

  watch(
    id,
    async (next) => {
      record.value = null;
      const wallet = walletStore.loggedWallet;
      if (!next || !wallet) return;
      const found = await lookup(next, wallet.chain, wallet.network);
      // A wallet switch while the read was out must not show the old network's record.
      if (id.value === next) record.value = found;
    },
    { immediate: true }
  );

  const suggestion = computed(() => {
    if (!id.value || !inGoodStanding(record.value)) return null;
    if (hidden.value) return null;
    if (sameDRep(walletStore.account?.drep_id, id.value)) return null;
    const own = walletStore.keys?.drep129 ?? [];
    if (own.some((key) => sameDRep(key?.address, id.value))) return null;
    return record.value;
  });

  function hide(): void {
    hidden.value = true;
    try {
      localStorage.setItem(HIDDEN_KEY, '1');
    } catch {
      // Hidden for this page at least.
    }
  }

  return { suggestion, hide, hidden };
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
  hidden.value = readHidden();
}
