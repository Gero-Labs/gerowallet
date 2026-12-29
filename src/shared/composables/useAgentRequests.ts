// Payment requests of paired AI apps that wait for the open wallet's owner, for the places
// outside the Agentic Wallet page that show them: Gero Mini, where one is approved, and the
// dashboard's bell. It only reads the worker's list (`AGENT_PROPOSALS`, `list`), which is also
// one of the reads that lets the worker look again at where a waiting request asks.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { ProposalView } from '@/chrome/agentBridge/proposals';
import { createAgentAccessClient } from '@/modules/dashboard/agentAccess/agentAccessClient';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';

/** How often the list is read while the page shows. */
export const AGENT_REQUESTS_POLL_MS = 4_000;
/** After the worker refused the read (the connector is off for this wallet), it is asked this much later. */
export const AGENT_REQUESTS_RETRY_MS = 30_000;
/** How long a request that was just answered is still shown, so its outcome can be read. */
export const AGENT_REQUEST_LINGER_MS = 8_000;
/** Reads in a row that got no answer before what was shown is dropped as too old to act on. */
export const AGENT_REQUESTS_MISSES = 3;

/** The worker's word that the connector does not serve this wallet now. Anything else is a read that got no usable answer. */
const REFUSALS = ['NOT_AVAILABLE', 'NOT_ENABLED'];
/** Still the owner's or the worker's to finish: waiting for an answer, or approved and being sent. */
const unfinished = (state: ProposalView['state']) => state === 'awaiting' || state === 'submitting';

type Client = Pick<ReturnType<typeof createAgentAccessClient>, 'proposals' | 'status'>;

export function useAgentRequests(client: Client = createAgentAccessClient()) {
  const proposals = shallowRef<ProposalView[]>([]);
  /** What each paired app is called, by pairing id (the name its owner gave it). */
  const names = shallowRef<Record<string, string>>({});
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let reading = false;
  let retryAt = 0;
  let disposed = false;
  /** The waiting requests the names were last read for. */
  let namedFor = '';
  /** Reads in a row that got no answer. */
  let misses = 0;
  /**
   * The list was dropped because it could not be read (the connector was switched off, or several
   * reads got no answer), not because its requests were answered. Whoever shows them tells the two
   * apart: nothing that was opened for a request is closed for this.
   */
  const failed = ref(false);
  /** The requests this page showed as unfinished, and when it first saw each of them finished. */
  const shownOpen = new Set<string>();
  const outcomeAt = new Map<string, number>();

  const walletId = computed(() => {
    const id = walletStore.loggedWallet?.id;
    return !walletStore.isLocked && typeof id === 'number' ? id : null;
  });
  // Asked of the worker only where the connector can serve the open wallet at all.
  const offered = computed(() => walletId.value !== null
    && featureFlagsStore.isAgentAccessEnabled() === true
    && featureFlagsStore.isAgentProposalsEnabled() === true
    && networks.resolveAgentAccessChain(walletStore.loggedWallet?.chain ?? ''));

  const waiting = computed(() => proposals.value.filter(p => p.state === 'awaiting'));
  /**
   * Answered a moment ago: shown a little longer, with what became of it. One that is being sent
   * stays for as long as that takes, and its outcome is then shown from when this page first saw
   * it: the worker's own times start before the sending, which can outlast the moment.
   */
  const justAnswered = computed(() => proposals.value.filter(p => p.state !== 'awaiting'
    && (p.state === 'submitting'
      || now.value - (outcomeAt.get(p.id) ?? p.settledAt ?? p.approvedAt ?? p.createdAt) < AGENT_REQUEST_LINGER_MS)));

  function clear() {
    proposals.value = [];
    namedFor = '';
    shownOpen.clear();
    outcomeAt.clear();
  }

  // The owner may rename an app between two of its requests, so the names are read again for
  // every new set of waiting requests, not kept for as long as the page lives.
  async function nameApps(): Promise<void> {
    const asked = waiting.value.map(p => p.id).join(',');
    if (asked === namedFor) return;
    const id = walletId.value;
    try {
      const status = await client.status();
      // An answer for a wallet that is no longer the open one names nothing here.
      if (disposed || walletId.value !== id) return;
      names.value = Object.fromEntries(status.pairings.filter(p => p.name).map(p => [p.id, p.name as string]));
      namedFor = asked;
    } catch {
      // Without names a request says which pairing asked by its id.
    }
  }

  async function refresh(): Promise<void> {
    const id = walletId.value;
    if (!offered.value || id === null) return clear();
    if (reading || Date.now() < retryAt || (typeof document !== 'undefined' && document.hidden)) return;
    reading = true;
    try {
      const state = await client.proposals(id, 'list');
      if (disposed || walletId.value !== id) return;
      misses = 0;
      failed.value = false;
      for (const p of state.proposals) {
        if (unfinished(p.state)) shownOpen.add(p.id);
        else if (shownOpen.has(p.id) && !outcomeAt.has(p.id)) outcomeAt.set(p.id, Date.now());
      }
      now.value = Date.now();
      proposals.value = state.proposals;
      if (waiting.value.length) void nameApps();
    } catch (caught) {
      if (disposed || walletId.value !== id) return;
      const code = (caught as { code?: unknown } | null)?.code;
      misses += 1;
      // One read that got no answer (a dropped port, a worker that is starting) changes nothing:
      // the owner may be approving a request right now. It is asked again at the next read.
      if (!(typeof code === 'string' && REFUSALS.includes(code)) && misses < AGENT_REQUESTS_MISSES) return;
      // Switched off, or no answer for too long: nothing waits that this page can show.
      failed.value = true;
      clear();
      retryAt = Date.now() + AGENT_REQUESTS_RETRY_MS;
    } finally {
      reading = false;
    }
  }

  // Another wallet's requests are never shown under this one; the new wallet is asked at once.
  watch([walletId, offered], () => {
    clear();
    misses = 0;
    failed.value = false;
    retryAt = 0;
    void refresh();
  });

  // A hidden page reads nothing, and its timers are slowed. The worker brings the window of an
  // open Gero Mini forward for a request, so the list is read the moment the page shows again.
  const onShown = () => {
    if (!document.hidden) void refresh();
  };

  onMounted(() => {
    void refresh();
    timer = setInterval(() => void refresh(), AGENT_REQUESTS_POLL_MS);
    clock = setInterval(() => { now.value = Date.now(); }, 1_000);
    document.addEventListener('visibilitychange', onShown);
  });
  onBeforeUnmount(() => {
    disposed = true;
    if (timer) clearInterval(timer);
    if (clock) clearInterval(clock);
    document.removeEventListener('visibilitychange', onShown);
  });

  return { walletId, waiting, justAnswered, failed, names, now, refresh };
}
