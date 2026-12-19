import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';
import { dripdropzApi } from './dripdropzApi';
import { paidTxIdFor, rememberPaid } from './paidClaims';
import {
  MAX_CLAIM_TOKENS,
  claimRefusal,
  parseCheck,
  parseClaim,
  type CheckResult,
  type Claim,
} from './dripdropzModel';

export type DripView =
  | 'loading'
  /** The wallet has no stake address, so it can have no drops. */
  | 'noStake'
  /** gero-backend has no DripDropz credentials, or DripDropz is down. */
  | 'unavailable'
  | 'error'
  | 'list'
  | 'review'
  | 'paid';

/** Why a claim was not offered for payment. */
export type ClaimProblem = 'TOKENS' | 'EXPIRED' | 'STATUS' | 'INVALID' | 'FAILED' | 'CHANGED';

const STATUS_POLL_MS = 15_000;
const STATUS_POLL_MAX = 40; // ten minutes

function networkId(): Cardano.NetworkId | null {
  const base = walletStore.loggedWallet?.baseAddress;
  try {
    return base ? Cardano.Address.fromBech32(base).getNetworkId() : null;
  } catch {
    return null;
  }
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/**
 * The DripDropz claim flow: check the logged wallet's stake address, choose tokens, have
 * DripDropz open a claim, pay it with an ordinary Send (the page builds and signs it), then follow
 * the claim until the tokens are sent. Every answer goes through `dripdropzModel.ts` first.
 */
export function useDripDropz() {
  const view = ref<DripView>('loading');
  const result = shallowRef<CheckResult | null>(null);
  const selected = ref<string[]>([]);
  const claim = shallowRef<Claim | null>(null);
  const problem = ref<ClaimProblem | null>(null);
  const starting = ref(false);
  const paidTxId = ref<string | null>(null);
  /** Bumped by every load and reset: an answer for an older one is dropped. */
  let epoch = 0;
  let poll: ReturnType<typeof setInterval> | null = null;

  const stakeAddress = computed(() => walletStore.loggedWallet?.stakeAddress ?? null);
  const canClaim = computed(() => selected.value.length > 0 && selected.value.length <= MAX_CLAIM_TOKENS && !starting.value);

  function stopPolling(): void {
    if (poll) clearInterval(poll);
    poll = null;
  }

  function reset(): void {
    epoch++;
    stopPolling();
    result.value = null;
    selected.value = [];
    claim.value = null;
    problem.value = null;
    starting.value = false;
    paidTxId.value = null;
  }

  async function load(): Promise<void> {
    reset();
    const current = epoch;
    const stake = stakeAddress.value;
    const network = networkId();
    if (!stake || network === null) {
      view.value = 'noStake';
      return;
    }
    view.value = 'loading';
    try {
      const response = await dripdropzApi.check(stake);
      if (current !== epoch) return;
      if (response.status === 503 || response.status === 502) {
        view.value = 'unavailable';
        return;
      }
      if (response.status !== 200 && response.status !== 202) {
        debugLog('DripDropz check failed', response.status);
        view.value = 'error';
        return;
      }
      const checked = parseCheck(response.body, response.status, network);
      result.value = checked;
      if (checked.openClaim) {
        claim.value = checked.openClaim;
        // A claim this browser already paid stays on its progress, never back on the review,
        // while DripDropz has not seen the payment yet: paying it again would pay twice.
        const alreadyPaid = paidTxIdFor(checked.openClaim.uuid);
        if (checked.openClaim.status === 'pending' && !alreadyPaid) {
          view.value = 'review';
        } else {
          paidTxId.value = alreadyPaid;
          view.value = 'paid';
          watchClaim();
        }
        return;
      }
      view.value = response.status === 202 ? 'error' : 'list';
    } catch (error) {
      if (current !== epoch) return;
      debugLog('DripDropz check error', error);
      view.value = 'unavailable';
    }
  }

  function toggle(id: string): void {
    if (selected.value.includes(id)) {
      selected.value = selected.value.filter((s) => s !== id);
    } else if (selected.value.length < MAX_CLAIM_TOKENS) {
      selected.value = [...selected.value, id];
    }
  }

  /** Has DripDropz open a claim for the chosen tokens; on success the review shows it. */
  async function startClaim(): Promise<void> {
    const stake = stakeAddress.value;
    const network = networkId();
    if (!stake || network === null || !canClaim.value) return;
    const current = epoch;
    const chosen = [...selected.value];
    starting.value = true;
    problem.value = null;
    try {
      const response = await dripdropzApi.claim(stake, chosen);
      if (current !== epoch) return;
      if (response.status !== 200 && response.status !== 202) {
        problem.value = 'FAILED';
        return;
      }
      const opened = parseClaim(response.body, network);
      if (!opened) {
        problem.value = 'INVALID';
        return;
      }
      const refusal = claimRefusal(opened, chosen, nowSeconds());
      if (refusal) {
        problem.value = refusal;
        return;
      }
      claim.value = opened;
      view.value = 'review';
    } catch (error) {
      if (current !== epoch) return;
      debugLog('DripDropz claim error', error);
      problem.value = 'FAILED';
    } finally {
      if (current === epoch) starting.value = false;
    }
  }

  /**
   * The claim as DripDropz has it now, re-read right before signing. Throws a ClaimProblem code
   * when it may no longer be paid as shown: its address, amount or tokens moved (the review then
   * shows the new figures), its time is up, or it is not waiting for payment any more.
   */
  async function confirmBeforePaying(): Promise<Claim> {
    const shown = claim.value;
    const network = networkId();
    if (!shown || network === null) throw new Error('INVALID');
    if (paidTxIdFor(shown.uuid)) throw new Error('STATUS');
    const response = await dripdropzApi.status(shown.uuid);
    if (response.status !== 200) throw new Error('FAILED');
    const fresh = parseClaim(response.body, network);
    if (!fresh || fresh.uuid !== shown.uuid) throw new Error('INVALID');
    const chosen = shown.tokens.map((t) => t.id);
    const refusal = claimRefusal(fresh, chosen, nowSeconds());
    if (refusal) throw new Error(refusal);
    if (fresh.paymentAddress !== shown.paymentAddress || fresh.paymentLovelace !== shown.paymentLovelace
      || fresh.returnLovelace !== shown.returnLovelace || fresh.tokens.length !== shown.tokens.length) {
      claim.value = fresh;
      throw new Error('CHANGED');
    }
    return fresh;
  }

  function paid(txId: string): void {
    if (claim.value) rememberPaid(claim.value.uuid, txId);
    paidTxId.value = txId;
    view.value = 'paid';
    watchClaim();
  }

  /** Reads the claim's status until DripDropz finishes it, or ten minutes pass. */
  function watchClaim(): void {
    stopPolling();
    const current = epoch;
    let polls = 0;
    let inFlight = false;
    poll = setInterval(async () => {
      if (inFlight) return;
      polls += 1;
      const shown = claim.value;
      const network = networkId();
      if (current !== epoch || !shown || network === null || polls > STATUS_POLL_MAX) {
        stopPolling();
        return;
      }
      inFlight = true;
      try {
        const response = await dripdropzApi.status(shown.uuid);
        if (current !== epoch || response.status !== 200) return;
        const fresh = parseClaim(response.body, network);
        if (fresh && fresh.uuid === shown.uuid) {
          claim.value = fresh;
          if (fresh.status === 'completed' || fresh.status === 'timeout' || fresh.status === 'blocked') stopPolling();
        }
      } catch {
        // Asked again on the next tick.
      } finally {
        inFlight = false;
      }
    }, STATUS_POLL_MS);
  }

  /** Leaves the review for the list (the claim stays open at DripDropz until it expires). */
  function backToList(): void {
    claim.value = null;
    problem.value = null;
    view.value = result.value ? 'list' : 'loading';
  }

  onBeforeUnmount(() => {
    epoch++;
    stopPolling();
  });

  return {
    view, result, selected, claim, problem, starting, paidTxId, stakeAddress, canClaim,
    load, toggle, startClaim, confirmBeforePaying, paid, backToList, reset,
  };
}
