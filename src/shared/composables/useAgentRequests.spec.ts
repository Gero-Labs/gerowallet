import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

interface OpenWallet { loggedWallet: { id: number; chain: string } | null; isLocked: boolean }
const env = vi.hoisted(() => ({ access: true, proposalsFlag: true, served: true, wallet: null as unknown as OpenWallet }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  env.wallet = reactive({ loggedWallet: { id: 7, chain: 'Cardano' }, isLocked: false });
  return { walletStore: env.wallet };
});
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: { isAgentAccessEnabled: () => env.access, isAgentProposalsEnabled: () => env.proposalsFlag },
}));
vi.mock('@/utils/networks', () => ({ default: { resolveAgentAccessChain: () => env.served } }));
vi.mock('@/modules/dashboard/agentAccess/agentAccessClient', () => ({ createAgentAccessClient: () => ({}) }));

import { AGENT_REQUEST_LINGER_MS, AGENT_REQUESTS_MISSES, AGENT_REQUESTS_POLL_MS, AGENT_REQUESTS_RETRY_MS, useAgentRequests } from './useAgentRequests';

const NOW = 1_800_000_000_000;
/** What the page's client throws: an error that carries the worker's code. */
const refusal = (code: string) => Object.assign(new Error(code), { code });
const request = (id: string, changes: Record<string, unknown> = {}) => ({ id, pairingId: '0a0b0c0d', walletId: 7, state: 'awaiting', createdAt: NOW, ...changes });

let view: ReturnType<typeof mount> | undefined;
function use(list: () => unknown[], status = async () => ({ pairings: [{ id: '0a0b0c0d', name: 'Claude Code' }, { id: 'ffff0000', name: null }] })) {
  const proposals = vi.fn(async (_walletId: number, _action: string) => ({ proposals: list() }));
  const statusCall = vi.fn(status);
  let api!: ReturnType<typeof useAgentRequests>;
  view = mount(defineComponent({
    setup() {
      api = useAgentRequests({ proposals, status: statusCall } as never);
      return () => h('div');
    },
  }));
  return { api, proposals, status: statusCall };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  Object.assign(env, { access: true, proposalsFlag: true, served: true });
  env.wallet.loggedWallet = { id: 7, chain: 'Cardano' };
  env.wallet.isLocked = false;
});
afterEach(() => {
  view?.unmount();
  view = undefined;
  vi.useRealTimers();
});

describe('the waiting payment requests of the open wallet', () => {
  it('reads the list at once and again while the page shows, and names the apps that asked', async () => {
    let list = [request('p1')];
    const t = use(() => list);
    await flushPromises();
    expect(t.proposals).toHaveBeenCalledWith(7, 'list');
    expect(t.api.waiting.value.map(p => p.id)).toEqual(['p1']);
    expect(t.api.names.value).toEqual({ '0a0b0c0d': 'Claude Code' });
    list = [request('p1'), request('p2')];
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(t.api.waiting.value.map(p => p.id)).toEqual(['p1', 'p2']);
    // A new request: the names are read again, since its app may have been renamed meanwhile.
    expect(t.status).toHaveBeenCalledTimes(2);
    // The same requests, read again: the names are not.
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * 2);
    expect(t.status).toHaveBeenCalledTimes(2);
  });

  it('keeps a request that was just answered for a moment, then lets it go', async () => {
    const t = use(() => [request('p1', { state: 'rejected', settledAt: NOW })]);
    await flushPromises();
    expect(t.api.waiting.value).toEqual([]);
    expect(t.api.justAnswered.value.map(p => p.id)).toEqual(['p1']);
    await vi.advanceTimersByTimeAsync(AGENT_REQUEST_LINGER_MS + 1_000);
    expect(t.api.justAnswered.value).toEqual([]);
  });

  it('asks nothing where the connector cannot serve: flags off, an unserved chain, a locked wallet', async () => {
    env.proposalsFlag = false;
    let t = use(() => [request('p1')]);
    await flushPromises();
    expect(t.proposals).not.toHaveBeenCalled();
    view?.unmount();

    Object.assign(env, { proposalsFlag: true, served: false });
    t = use(() => [request('p1')]);
    await flushPromises();
    expect(t.proposals).not.toHaveBeenCalled();
    view?.unmount();

    env.served = true;
    env.wallet.isLocked = true;
    t = use(() => [request('p1')]);
    await flushPromises();
    expect(t.proposals).not.toHaveBeenCalled();
    expect(t.api.walletId.value).toBeNull();
  });

  it('shows nothing after a refusal and waits before asking again', async () => {
    const proposals = vi.fn().mockRejectedValue(refusal('NOT_ENABLED'));
    let api!: ReturnType<typeof useAgentRequests>;
    view = mount(defineComponent({ setup() { api = useAgentRequests({ proposals, status: vi.fn() } as never); return () => h('div'); } }));
    await flushPromises();
    expect(api.waiting.value).toEqual([]);
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * 3);
    expect(proposals).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_RETRY_MS);
    expect(proposals.mock.calls.length).toBeGreaterThan(1);
  });

  // A dropped message port or a restarting worker answers nothing for a moment. The owner may be
  // typing the spending password under a request just then: it must not vanish.
  it('keeps the requests through a read that got no answer, and drops them only after several in a row', async () => {
    let answers = true;
    const proposals = vi.fn(async () => {
      if (!answers) throw refusal('UNAVAILABLE');
      return { proposals: [request('p1')] };
    });
    let api!: ReturnType<typeof useAgentRequests>;
    view = mount(defineComponent({ setup() { api = useAgentRequests({ proposals, status: vi.fn(async () => ({ pairings: [] })) } as never); return () => h('div'); } }));
    await flushPromises();
    expect(api.waiting.value.map(p => p.id)).toEqual(['p1']);
    expect(api.failed.value).toBe(false);
    answers = false;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(api.waiting.value.map(p => p.id)).toEqual(['p1']);
    // Asked again at the next read, not after the long wait a refusal gets.
    const calls = proposals.mock.calls.length;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(proposals.mock.calls.length).toBe(calls + 1);
    // One answer, and the count of misses starts again.
    answers = true;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(api.failed.value).toBe(false);
    answers = false;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * (AGENT_REQUESTS_MISSES - 1));
    expect(api.waiting.value.map(p => p.id)).toEqual(['p1']);
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(api.waiting.value).toEqual([]);
    // Lost, not answered: whoever shows them can tell the two apart.
    expect(api.failed.value).toBe(true);
  });

  it('says so when the connector was switched off, which is a refusal and no lost read', async () => {
    let on = true;
    const proposals = vi.fn(async () => {
      if (!on) throw refusal('NOT_ENABLED');
      return { proposals: [request('p1')] };
    });
    let api!: ReturnType<typeof useAgentRequests>;
    view = mount(defineComponent({ setup() { api = useAgentRequests({ proposals, status: vi.fn(async () => ({ pairings: [] })) } as never); return () => h('div'); } }));
    await flushPromises();
    on = false;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(api.waiting.value).toEqual([]);
    expect(api.failed.value).toBe(true);
  });

  // The worker marks a request approved before it sends it. Sending can take longer than an
  // outcome is shown for, and the outcome must still be seen afterwards.
  it('counts a request that is being sent as not finished, and shows its outcome from when this page saw it', async () => {
    let list = [request('p1')];
    const t = use(() => list);
    await flushPromises();
    list = [request('p1', { state: 'submitting', approvedAt: NOW })];
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    await vi.advanceTimersByTimeAsync(AGENT_REQUEST_LINGER_MS + AGENT_REQUESTS_POLL_MS);
    expect(t.api.justAnswered.value.map(p => p.id)).toEqual(['p1']);
    list = [request('p1', { state: 'submitted', approvedAt: NOW })];
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
    expect(t.api.justAnswered.value.map(p => p.id)).toEqual(['p1']);
    await vi.advanceTimersByTimeAsync(AGENT_REQUEST_LINGER_MS + 1_000);
    expect(t.api.justAnswered.value).toEqual([]);
  });

  it('drops one wallet\'s requests when another wallet is opened, and asks for the new one', async () => {
    const t = use(() => [request('p1')]);
    await flushPromises();
    expect(t.api.waiting.value).toHaveLength(1);
    env.wallet.loggedWallet = { id: 8, chain: 'Cardano' };
    await flushPromises();
    expect(t.proposals).toHaveBeenLastCalledWith(8, 'list');
  });

  it('stops reading once the page is gone', async () => {
    const t = use(() => []);
    await flushPromises();
    const calls = t.proposals.mock.calls.length;
    view?.unmount();
    view = undefined;
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * 3);
    expect(t.proposals.mock.calls.length).toBe(calls);
  });

  // The worker brings the window of an open Gero Mini forward for a request: the request has to
  // be there when the window is, not at the next read.
  it('reads nothing while the page is hidden, and at once when it shows again', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const t = use(() => [request('p1')]);
      await flushPromises();
      await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS);
      expect(t.proposals).not.toHaveBeenCalled();
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(t.proposals).not.toHaveBeenCalled();
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(t.proposals).toHaveBeenCalledTimes(1);
      expect(t.api.waiting.value.map(p => p.id)).toEqual(['p1']);
      view?.unmount();
      view = undefined;
      document.dispatchEvent(new Event('visibilitychange'));
      await flushPromises();
      expect(t.proposals).toHaveBeenCalledTimes(1);
    } finally {
      hidden.mockRestore();
    }
  });
});

it('uses the current pairing name for the next request in an open panel', async () => {
  let name = 'First name';
  let id = 'p1';
  const t = use(() => [request(id)], async () => ({ pairings: [{ id: '0a0b0c0d', name }] }));
  await flushPromises();
  expect(t.api.names.value['0a0b0c0d']).toBe('First name');
  name = 'Updated name';
  id = 'p2';
  await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * 2);
  expect(t.api.waiting.value[0].id).toBe('p2');
  expect(t.api.names.value['0a0b0c0d']).toBe('Updated name');
});
