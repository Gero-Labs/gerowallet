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

import { AGENT_REQUEST_LINGER_MS, AGENT_REQUESTS_POLL_MS, AGENT_REQUESTS_RETRY_MS, useAgentRequests } from './useAgentRequests';

const NOW = 1_800_000_000_000;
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
    const proposals = vi.fn().mockRejectedValue(new Error('NOT_ENABLED'));
    let api!: ReturnType<typeof useAgentRequests>;
    view = mount(defineComponent({ setup() { api = useAgentRequests({ proposals, status: vi.fn() } as never); return () => h('div'); } }));
    await flushPromises();
    expect(api.waiting.value).toEqual([]);
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_POLL_MS * 3);
    expect(proposals).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AGENT_REQUESTS_RETRY_MS);
    expect(proposals.mock.calls.length).toBeGreaterThan(1);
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
