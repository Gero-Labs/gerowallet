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
  /** Answered a moment ago: shown a little longer, with what became of it. */
  const justAnswered = computed(() => proposals.value.filter(p => p.state !== 'awaiting'
    && now.value - (p.settledAt ?? p.approvedAt ?? p.createdAt) < AGENT_REQUEST_LINGER_MS));

  function clear() {
    proposals.value = [];
    namedFor = '';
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
      proposals.value = state.proposals;
      if (waiting.value.length) void nameApps();
    } catch {
      // Refused (switched off, another wallet) or no answer: nothing waits that this page can show.
      clear();
      retryAt = Date.now() + AGENT_REQUESTS_RETRY_MS;
    } finally {
      reading = false;
    }
  }

  // Another wallet's requests are never shown under this one; the new wallet is asked at once.
  watch([walletId, offered], () => {
    clear();
    retryAt = 0;
    void refresh();
  });

  onMounted(() => {
    void refresh();
    timer = setInterval(() => void refresh(), AGENT_REQUESTS_POLL_MS);
    clock = setInterval(() => { now.value = Date.now(); }, 1_000);
  });
  onBeforeUnmount(() => {
    disposed = true;
    if (timer) clearInterval(timer);
    if (clock) clearInterval(clock);
  });

  return { walletId, waiting, justAnswered, names, now, refresh };
}
