// GV-153 screens, part 3b: the page of a vault this wallet holds no key of, and a proposer's new
// request. A viewer sees who made each request and which owners acted, never what it pays; a
// proposer sees its own requests and prepares new ones, built here from the vault's read context.
// Template text shows its keys; text composed in script is the English message.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, ref, type Ref } from 'vue';
import { Serialization } from '@cardano-sdk/core';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { KeylessVaultRecord, UnsignedTxBundle, VaultChainReader } from '@/modules/gerovault/contracts';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { GEROVAULT_CREATE_ROUTE, GEROVAULT_KEYLESS_ROUTE, GEROVAULT_OVERVIEW_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, type ProposalClient, type ProposalListing, type SealedRequestView } from '@/modules/gerovault/proposals/proposalClient';
import { keylessReadContextOf, type VaultReadContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { memoryStore, mockReader } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { networkStore } from '@/stores/networkStore';
import GerovaultOverview from '@/modules/gerovault/views/GerovaultOverview.vue';
import GerovaultKeylessVault from '@/modules/gerovault/views/GerovaultKeylessVault.vue';
import { TIP, keylessRecordFor } from '@/services/vaultProposals/__fixtures__/proposalHarness';
import { testRoom, type TestRoom } from '@/shared/gerovault/proposals/__fixtures__/room';
import KeylessNewRequest from './KeylessNewRequest.vue';
import { GEROVAULT_KEYLESS_STORE } from './useKeylessVault';

enableAutoUnmount(afterEach);

const $t = (k: string, p?: Record<string, unknown>) => (p ? `${k} ${JSON.stringify(p)}` : k);
const q = (sel: string) => document.querySelector(sel) as HTMLElement | null;

let room: TestRoom;
beforeAll(async () => {
  room = await testRoom(2, 2, [], [{ n: 9 }], [{ n: 8 }]);
}, 60_000);

function listing(extra: Partial<ProposalListing> = {}): ProposalListing {
  return { room: { available: true }, proposals: [], records: [], ...extra } as ProposalListing;
}

function sealed(extra: Partial<SealedRequestView> = {}): SealedRequestView {
  return {
    vaultId: room.id, proposalId: 'p1', state: 'collecting', proposer: room.people[0].vaultKeys.payment.hash,
    signed: [], rejected: [], threshold: 2, createdAt: 1, updatedAt: 1, ...extra,
  } as SealedRequestView;
}

function fakeClient(answer: ProposalListing): ProposalClient {
  return {
    sync: vi.fn(async () => answer),
    list: vi.fn(async () => answer),
    cancel: vi.fn(async () => ({}) as never),
    propose: vi.fn(async () => ({}) as never),
  } as unknown as ProposalClient;
}

interface PageOptions {
  /** Every keyless record the wallet holds; the page opens the first. */
  readonly records?: readonly KeylessVaultRecord[];
  readonly reader?: VaultChainReader;
  /** The open wallet, read reactively: a switch is a new value. */
  readonly wallet?: Ref<{ walletId: number; network: string } | undefined>;
}

async function mountPage(record: KeylessVaultRecord, client: ProposalClient, readerOrOptions: VaultChainReader | PageOptions = {}) {
  const options: PageOptions = 'utxos' in readerOrOptions ? { reader: readerOrOptions as VaultChainReader } : readerOrOptions as PageOptions;
  const records = options.records ?? [record];
  const reader = options.reader ?? mockReader();
  const wallet = options.wallet ?? ref({ walletId: 7, network: 'preprod' });
  const blank = defineComponent({ render: () => null });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/vaults', name: GEROVAULT_OVERVIEW_ROUTE, component: blank },
      { path: '/vaults/following/:vaultId', name: GEROVAULT_KEYLESS_ROUTE, component: GerovaultKeylessVault },
    ],
  });
  await router.push(`/vaults/following/${record.vaultId}`);
  await router.isReady();
  // Records are this test's wallet 7's; any other wallet holds none.
  const store = {
    list: vi.fn(async (w: number) => (w === 7 ? [...records] : [])),
    get: vi.fn(async (w: number, id: string) => (w === 7 ? records.find(r => r.vaultId === id) : undefined)),
  };
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      provide: {
        [GEROVAULT_STORE as symbol]: memoryStore([]),
        [GEROVAULT_KEYLESS_STORE as symbol]: store,
        [GEROVAULT_PROPOSAL_CLIENT as symbol]: client,
        [GEROVAULT_WALLET as symbol]: () => wallet.value,
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
      },
    },
  });
  await flushPromises();
  return { wrapper, store, router, wallet };
}

describe('the keyless vault page', () => {
  it('a viewer: its role said first, who made each request and who signed, never contents, and no New request', async () => {
    const owner = room.people[1].vaultKeys.payment.hash;
    const client = fakeClient(listing({
      room: { available: true, viewerDevice: true },
      sealed: [
        sealed({ proposalId: 'p1', signed: [{ credential: owner, at: 5 }] }),
        sealed({ proposalId: 'p2', state: 'sent', preparedBy: { deviceId: 'd'.repeat(32), label: 'Bookkeeper', standing: 'bound' }, proposer: undefined }),
      ],
    }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0]), client);
    expect(wrapper.get('[data-test="keyless-vault-role"]').text()).toBe('gerovault.keyless.page.role.viewer');
    expect(wrapper.get('[data-test="keyless-vault-banner"]').text()).toContain('gerovault.keyless.page.banner.viewer');
    expect(wrapper.find('[data-test="keyless-new-request"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="keyless-vault-unverified"]').exists()).toBe(false);
    expect(client.sync).toHaveBeenCalledWith(7, room.id);
    // Two requests, one still collecting: the open count says so.
    expect(wrapper.get('[data-test="keyless-vault-open"]').text()).toBe('1');

    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    const first = wrapper.get('[data-test="keyless-sealed-p1"]');
    expect(first.text()).toContain('gerovault.keyless.page.state.collecting');
    expect(first.text()).toContain('"count":1');
    const second = wrapper.get('[data-test="keyless-sealed-p2"]');
    expect(second.text()).toContain('Bookkeeper');
    expect(second.text()).toContain('gerovault.keyless.page.state.sent');
    // Nothing on a viewer's page names an amount, an address or a memo.
    expect(wrapper.text()).not.toMatch(/addr_test1|ADA\b.*pay/);
  });

  it('a viewer whose number is not read yet: the page says so and the requests wait for it', async () => {
    const client = fakeClient(listing({ room: { available: false, reason: 'not_verified' } }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0], { verified: false }), client);
    expect(wrapper.find('[data-test="keyless-vault-unverified"]').exists()).toBe(true);
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.get('[data-test="keyless-requests-unavailable"]').text()).toBe('gerovault.keyless.page.checkFirst');
  });

  it('a proposer: its own requests with Cancel, the open limit, and New request', async () => {
    const own = { proposalId: 'r1', status: 'open', memo: 'Rent', signed: [], cancelled: false, submitted: false, proposedHere: true };
    const client = fakeClient(listing({ room: { available: true, proposerDevice: true }, proposals: [own] as never }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'proposer', room.proposers[0]), client);
    const button = wrapper.get('[data-test="keyless-new-request"]');
    expect(button.attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.get('[data-test="keyless-requests-left"]').text()).toContain('"left":4');
    expect(wrapper.get('[data-test="keyless-own-r1"]').text()).toContain('Rent');
    await wrapper.get('[data-test="keyless-own-cancel"]').trigger('click');
    await flushPromises();
    expect(client.cancel).toHaveBeenCalledWith(7, room.id, 'r1');
    expect(client.sync).toHaveBeenCalledTimes(2);
  });

  it('a proposer at its open limit cannot make another request', async () => {
    const open = Array.from({ length: 5 }, (_, i) => ({ proposalId: `r${i}`, status: 'open', memo: '', signed: [], cancelled: false, submitted: false, proposedHere: true }));
    const client = fakeClient(listing({ room: { available: true, proposerDevice: true }, proposals: open as never }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'proposer', room.proposers[0]), client);
    expect(wrapper.get('[data-test="keyless-new-request"]').attributes('disabled')).toBeDefined();
  });

  it('the policy lists the owners; a vault that is not this wallet\'s shows nothing of it', async () => {
    const client = fakeClient(listing());
    const { wrapper } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0]), client);
    await wrapper.get('[data-test="keyless-tab-policy"]').trigger('click');
    expect(wrapper.findAll('[data-test="keyless-policy-owner"]')).toHaveLength(2);

    const other = await mountPage({ ...keylessRecordFor(room, 'viewer', room.viewers[0]), vaultId: 'f'.repeat(64) }, fakeClient(listing()));
    // The route names this room's vault; the store holds only another one.
    await other.wrapper.vm.$router.push(`/vaults/following/${'e'.repeat(64)}`);
    await flushPromises();
    expect(other.wrapper.find('[data-test="keyless-vault-unavailable"]').exists()).toBe(true);
  });
});

describe('the keyless vault page, what it shows and when', () => {
  const ownRow = (proposalId: string, extra: Record<string, unknown> = {}) => ({ proposalId, status: 'open', memo: '', signed: [], cancelled: false, submitted: false, proposedHere: true, ...extra });
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
  };

  it('counts open requests as the worker does: expired, invalid and conflicting ones never hold the limit', async () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const rows = [
      ...Array.from({ length: 4 }, (_, i) => ownRow(`x${i}`, { expiresAt: past })),
      ownRow('bad', { status: 'invalid' }),
      ownRow('two', { status: 'conflict' }),
      // Another device's request in the room is not this proposer's.
      ownRow('theirs', { proposedHere: false }),
    ];
    const client = fakeClient(listing({ room: { available: true, proposerDevice: true }, proposals: rows as never }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'proposer', room.proposers[0]), client);
    expect(wrapper.get('[data-test="keyless-new-request"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-test="keyless-request-blocked"]').exists()).toBe(false);
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.get('[data-test="keyless-requests-left"]').text()).toContain('"left":5');
    expect(wrapper.get('[data-test="keyless-own-x0"]').text()).toContain('gerovault.proposals.state.expired');
    expect(wrapper.get('[data-test="keyless-own-bad"]').text()).toContain('gerovault.proposals.state.invalid');
    expect(wrapper.get('[data-test="keyless-own-two"]').text()).toContain('gerovault.keyless.page.state.conflict');
    expect(wrapper.find('[data-test="keyless-own-theirs"]').exists()).toBe(false);
    // Nothing left to withdraw: none of them counts or can be cancelled.
    expect(wrapper.find('[data-test="keyless-own-cancel"]').exists()).toBe(false);
  });

  it('says why New request is off: the number not read yet, another network, or the limit', async () => {
    const record = keylessRecordFor(room, 'proposer', room.proposers[0]);
    const notVerified = await mountPage(record, fakeClient(listing({ room: { available: false, reason: 'not_verified' } })));
    expect(notVerified.wrapper.get('[data-test="keyless-new-request"]').attributes('disabled')).toBeDefined();
    expect(notVerified.wrapper.get('[data-test="keyless-request-blocked"]').text()).toContain('this device will receive the vault’s requests');
    // On every tab, not only Requests.
    expect(notVerified.wrapper.get('[data-test="keyless-requests-unavailable"]').text()).toBe('gerovault.keyless.page.checkFirst');
    notVerified.wrapper.unmount();

    const mainnet = await mountPage(record, fakeClient(listing({ room: { available: true } })), { wallet: ref({ walletId: 7, network: 'mainnet' }) });
    expect(mainnet.wrapper.get('[data-test="keyless-new-request"]').attributes('disabled')).toBeDefined();
    expect(mainnet.wrapper.get('[data-test="keyless-request-blocked"]').text()).toContain('network');
    mainnet.wrapper.unmount();

    const full = Array.from({ length: 5 }, (_, i) => ownRow(`r${i}`));
    const limit = await mountPage(record, fakeClient(listing({ room: { available: true }, proposals: full as never })));
    expect(limit.wrapper.get('[data-test="keyless-request-blocked"]').text()).toContain('You have 5 requests open');
  });

  it('another vault shows nothing of the last one, and a late answer for the last one never lands', async () => {
    const other = await testRoom(3, 2, [], [{ n: 9 }]);
    const a = keylessRecordFor(room, 'proposer', room.proposers[0]);
    const b = keylessRecordFor(other, 'proposer', other.proposers[0]);
    const lateA = deferred<ProposalListing>();
    const forB = deferred<ProposalListing>();
    let callsA = 0;
    const client = fakeClient(listing());
    (client.sync as ReturnType<typeof vi.fn>).mockImplementation(async (_w: number, id: string) => {
      if (id === b.vaultId) return forB.promise;
      callsA += 1;
      return callsA === 1 ? listing({ proposals: [ownRow('fromA', { memo: 'A memo' })] as never }) : lateA.promise;
    });
    const { wrapper, router } = await mountPage(a, client, { records: [a, b] });
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.find('[data-test="keyless-own-fromA"]').exists()).toBe(true);
    // Withdrawing A's request reads A's room again; that answer is still out when the user opens B.
    await wrapper.get('[data-test="keyless-own-cancel"]').trigger('click');
    await flushPromises();
    expect(callsA).toBe(2);
    await router.push(`/vaults/following/${b.vaultId}`);
    await flushPromises();
    expect(wrapper.text()).not.toContain('A memo');
    expect(wrapper.find('[data-test="keyless-own-fromA"]').exists()).toBe(false);
    // B's room is not read yet: New request waits, whatever A's room allowed.
    expect(wrapper.get('[data-test="keyless-new-request"]').attributes('disabled')).toBeDefined();
    // Back on the Overview tab for the new vault.
    expect(wrapper.get('[data-test="keyless-tab-overview"]').attributes('aria-selected')).toBe('true');
    forB.resolve(listing({ proposals: [ownRow('fromB', { memo: 'B memo' })] as never }));
    await flushPromises();
    // A's answer comes after B's: it must not replace B's requests.
    lateA.resolve(listing({ proposals: [ownRow('lateA', { memo: 'late A' })] as never }));
    await flushPromises();
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.find('[data-test="keyless-own-fromB"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('late A');
  }, 60_000);

  it('a wallet switch reads the new wallet\'s records: a vault it does not follow is not shown', async () => {
    const wallet = ref<{ walletId: number; network: string } | undefined>({ walletId: 7, network: 'preprod' });
    const { wrapper, store } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0]), fakeClient(listing()), { wallet });
    expect(wrapper.find('[data-test="keyless-vault-banner"]').exists()).toBe(true);
    wallet.value = { walletId: 8, network: 'preprod' };
    await flushPromises();
    expect(store.get).toHaveBeenLastCalledWith(8, room.id);
    expect(wrapper.find('[data-test="keyless-vault-unavailable"]').exists()).toBe(true);
  });

  it('a chain that cannot be read says so, and History offers to read it again', async () => {
    const reader = mockReader({ utxos: new Error('down'), history: new Error('down') });
    const { wrapper } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0]), fakeClient(listing()), { reader });
    expect(wrapper.get('[data-test="keyless-vault-balance"]').text()).toBe('gerovault.keyless.page.chainError');
    expect(wrapper.get('[data-test="keyless-vault-last"]').text()).toContain('could not be read');
    await wrapper.get('[data-test="keyless-tab-history"]').trigger('click');
    expect(wrapper.find('[data-test="keyless-history-error"]').exists()).toBe(true);
    const before = (reader.history as ReturnType<typeof vi.fn>).mock.calls.length;
    await wrapper.get('[data-test="keyless-history-retry"]').trigger('click');
    await flushPromises();
    expect((reader.history as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before);
  });

  it('a viewer never shows a request\'s contents, even when the listing holds some', async () => {
    const leaked = { proposalId: 'p9', status: 'open', memo: 'Secret memo', reference: 'INV-SECRET', txId: 'ab'.repeat(32), signed: [], cancelled: false, submitted: false, proposedHere: true };
    const owner = room.people[1].vaultKeys.payment.hash;
    const client = fakeClient(listing({ proposals: [leaked] as never, sealed: [sealed({ rejected: [{ credential: owner, at: 3 }] })] }));
    const { wrapper } = await mountPage(keylessRecordFor(room, 'viewer', room.viewers[0]), client);
    for (const tab of ['overview', 'requests', 'history', 'policy']) {
      await wrapper.get(`[data-test="keyless-tab-${tab}"]`).trigger('click');
      expect(wrapper.text()).not.toContain('Secret memo');
      expect(wrapper.text()).not.toContain('INV-SECRET');
      expect(wrapper.text()).not.toContain('abababab');
    }
    // A rejection is metadata a viewer may see.
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    expect(wrapper.get('[data-test="keyless-sealed-rejected"]').text()).toContain('Rejected by');
  });

  it('a failed read and a failed cancel are said on every tab, and a later read clears them', async () => {
    const client = fakeClient(listing());
    (client.sync as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SERVER' }));
    const record = keylessRecordFor(room, 'proposer', room.proposers[0]);
    const { wrapper } = await mountPage(record, client);
    expect(wrapper.find('[data-test="keyless-vault-problem"]').exists()).toBe(true);
    await wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    // No listing read: not "no requests".
    expect(wrapper.find('[data-test="keyless-requests-empty"]').exists()).toBe(false);
    wrapper.unmount();

    const cancelling = fakeClient(listing({ proposals: [ownRow('r1')] as never }));
    (cancelling.cancel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'NOT_READY' }));
    const second = await mountPage(record, cancelling);
    await second.wrapper.get('[data-test="keyless-tab-requests"]').trigger('click');
    await second.wrapper.get('[data-test="keyless-own-cancel"]').trigger('click');
    await flushPromises();
    expect(second.wrapper.find('[data-test="keyless-vault-problem"]').exists()).toBe(true);
    await second.wrapper.get('[data-test="keyless-own-cancel"]').trigger('click');
    await flushPromises();
    expect(second.wrapper.find('[data-test="keyless-vault-problem"]').exists()).toBe(false);
  });

  it('New request on the page: built with the network\'s tip and parameters, held to the cap, and sent for this vault', async () => {
    const record = keylessRecordFor(room, 'proposer', room.proposers[0]);
    const context = await keylessReadContextOf(record);
    const { reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 60_000_000n)])]);
    networkStore.epochParams = { ...TEST_PARAMS } as never;
    networkStore.tip = { slot: TIP + 60, time: 0, epoch: 1, epoch_slot: 0 } as never;
    const client = fakeClient(listing({ room: { available: true, proposerDevice: true } }));
    const { wrapper } = await mountPage(record, client, { reader });
    await wrapper.get('[data-test="keyless-new-request"]').trigger('click');
    await flushPromises();
    const set = async (test: string, value: string) => {
      const input = q(`[data-test="${test}"] input`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await flushPromises();
    };
    await set('keyless-request-to', payeeAddress());
    await set('keyless-request-amount', '12');
    await set('keyless-request-memo', 'Invoice 7');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    expect(q('[data-test="keyless-request-problem"]')).toBeNull();
    q('[data-test="keyless-request-send"]')!.click();
    await flushPromises();
    expect(client.propose).toHaveBeenCalledWith(7, room.id, expect.objectContaining({ memo: 'Invoice 7' }));
    const [, , input] = (client.propose as ReturnType<typeof vi.fn>).mock.calls[0] as [number, string, { bundle: UnsignedTxBundle }];
    expect(input.bundle.vaultId).toBe(room.id);
    // Sent: the room is read again.
    expect((client.sync as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('the vaults overview', () => {
  it('lists the vaults this wallet follows under their own heading, each opening its own page', async () => {
    const record = keylessRecordFor(room, 'proposer', room.proposers[0]);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/vaults', name: GEROVAULT_OVERVIEW_ROUTE, component: GerovaultOverview },
        { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: defineComponent({ render: () => null }) },
        { path: '/vaults/following/:vaultId', name: GEROVAULT_KEYLESS_ROUTE, component: defineComponent({ render: () => null }) },
      ],
    });
    await router.push('/vaults');
    await router.isReady();
    const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify(), router],
        config: { globalProperties: mockGlobalProperties({ $t }) },
        provide: {
          [GEROVAULT_STORE as symbol]: memoryStore([]),
          [GEROVAULT_KEYLESS_STORE as symbol]: { list: async () => [record], get: async () => record },
          [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
          [GEROVAULT_CHAIN_READER as symbol]: () => mockReader(),
          [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
        },
      },
    });
    await flushPromises();
    // No vault of its own, one followed: not the empty state.
    expect(wrapper.find('[data-test="overview-empty"]').exists()).toBe(false);
    const link = wrapper.get(`[data-test="overview-following-${room.id}"]`);
    expect(link.text()).toContain('gerovault.keyless.page.role.proposer');
    await link.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_KEYLESS_ROUTE);
    expect(router.currentRoute.value.params['vaultId']).toBe(room.id);
  });
});

describe('the vaults overview, keyless store unreadable', () => {
  it('says the followed vaults could not be read instead of showing no vaults', async () => {
    const list = vi.fn(async () => { throw new Error('db'); });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/vaults', name: GEROVAULT_OVERVIEW_ROUTE, component: GerovaultOverview },
        { path: '/vaults/create', name: GEROVAULT_CREATE_ROUTE, component: defineComponent({ render: () => null }) },
        { path: '/vaults/following/:vaultId', name: GEROVAULT_KEYLESS_ROUTE, component: defineComponent({ render: () => null }) },
      ],
    });
    await router.push('/vaults');
    await router.isReady();
    const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify(), router],
        config: { globalProperties: mockGlobalProperties({ $t }) },
        provide: {
          [GEROVAULT_STORE as symbol]: memoryStore([]),
          [GEROVAULT_KEYLESS_STORE as symbol]: { list, get: async () => undefined },
          [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
          [GEROVAULT_CHAIN_READER as symbol]: () => mockReader(),
          [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
        },
      },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="overview-empty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="overview-following-error"]').exists()).toBe(true);
  });
});

describe('a proposer\'s new request', () => {
  let context: VaultReadContext;
  let reader: VaultChainReader;
  beforeAll(async () => {
    context = await keylessReadContextOf(keylessRecordFor(room, 'proposer', room.proposers[0]));
    reader = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 60_000_000n)])]).reader;
  });

  async function mountRequest(extra: Record<string, unknown> = {}) {
    const propose = vi.fn(async (_input: { bundle: UnsignedTxBundle; memo: string; reference?: string }) => ({}));
    const w = mount(KeylessNewRequest, {
      attachTo: document.body,
      props: {
        isOpen: true,
        context,
        vaultName: 'Ops treasury',
        utxos: await reader.utxos(context.baseAddress),
        txCbor: reader.txCbor,
        protocolParameters: TEST_PARAMS,
        currentSlot: TIP,
        propose,
        errorText: (e: unknown) => `failed: ${(e as { code?: string })?.code ?? String(e)}`,
        ...extra,
      },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    });
    await flushPromises();
    return { w, propose };
  }

  async function fill(to: string, amount: string, memo = '', reference = '') {
    const set = async (test: string, value: string) => {
      const input = q(`[data-test="${test}"] input`) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await flushPromises();
    };
    await set('keyless-request-to', to);
    await set('keyless-request-amount', amount);
    if (memo) await set('keyless-request-memo', memo);
    if (reference) await set('keyless-request-reference', reference);
  }

  it('builds the payment from the vault\'s read context, shows the review, and sends the bundle to the owners', async () => {
    const { w, propose } = await mountRequest();
    await fill(payeeAddress(), '12', 'Invoice 7', 'INV-7');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    expect(q('[data-test="keyless-request-problem"]')).toBeNull();
    const review = q('[data-test="keyless-request-review"]')!;
    expect(review.textContent).toContain('12');
    q('[data-test="keyless-request-send"]')!.click();
    await flushPromises();
    expect(propose).toHaveBeenCalledTimes(1);
    const input = propose.mock.calls[0][0];
    expect(input.memo).toBe('Invoice 7');
    expect(input.reference).toBe('INV-7');
    // The bundle pays the payee from the vault, for this vault: an unsigned body, no witness file.
    expect(input.bundle.vaultId).toBe(room.id);
    const body = Serialization.TransactionBody.fromCbor(input.bundle.bodyCbor as never);
    const outs = body.outputs().map(o => String(o.address().toBech32()));
    expect(outs).toContain(payeeAddress());
    expect(w.emitted('sent')).toHaveLength(1);
  });

  it('a request over the release cap is held before review', async () => {
    const capCheck = vi.fn(async () => 'Over the cap');
    const { propose } = await mountRequest({ capCheck });
    await fill(payeeAddress(), '12');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    expect(capCheck).toHaveBeenCalledTimes(1);
    expect(q('[data-test="keyless-request-problem"]')!.textContent).toContain('Over the cap');
    expect(q('[data-test="keyless-request-review"]')).toBeNull();
    expect(propose).not.toHaveBeenCalled();
  });

  it('a bad address, a bad reference or no chain parameters never reach the owners', async () => {
    const first = await mountRequest();
    await fill('not an address', '12');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    expect(q('[data-test="keyless-request-problem"]')!.textContent).toContain('failed:');
    first.w.unmount();

    const second = await mountRequest();
    await fill(payeeAddress(), '12', '', 'bad‮ref');
    expect(q('[data-test="keyless-request-review-button"]')!.hasAttribute('disabled')).toBe(true);
    second.w.unmount();

    const third = await mountRequest({ protocolParameters: null });
    await fill(payeeAddress(), '12');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    expect(q('[data-test="keyless-request-problem"]')!.textContent).toContain('PARAMS_UNAVAILABLE');
    expect(third.propose).not.toHaveBeenCalled();
  });

  describe('tokens and NFTs (GV-156)', () => {
    const TOKEN = `${'cc'.repeat(28)}534e454b`;
    const NFT = `${'dd'.repeat(28)}4b6579`;
    let held: VaultChainReader;
    beforeAll(() => {
      held = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 40_000_000n, new Map([[TOKEN as never, 1_000n], [NFT as never, 1n]]))])]).reader;
    });

    const click = async (selector: string) => {
      const element = q(selector);
      if (!element) throw new Error(`nothing matches ${selector}`);
      element.click();
      await flushPromises();
    };
    const setLine = async (value: string) => {
      const input = q('[data-test="keyless-request-asset-amount"] input') as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await flushPromises();
    };
    async function addToken(): Promise<void> {
      await click('[data-test="keyless-request-add-assets"]');
      await click('[data-test="asset-picker-token"] input');
      await click('[data-test="asset-picker-add"]');
    }

    it('pays the vault\'s token and NFT with the minimum ADA, and the owners\' bundle carries exactly those', async () => {
      const { w, propose } = await mountRequest({ utxos: await held.utxos(context.baseAddress), txCbor: held.txCbor });
      await fill(payeeAddress(), '');
      await addToken();
      await click('[data-test="keyless-request-add-assets"]');
      await click('[data-test="asset-picker-view-nfts"]');
      await click('[data-test="asset-picker-nft"]');
      await click('[data-test="asset-picker-add"]');
      expect(document.body.querySelectorAll('[data-test="keyless-request-asset"]')).toHaveLength(2);
      await setLine('250');
      await click('[data-test="keyless-request-review-button"]');
      expect(q('[data-test="keyless-request-problem"]')).toBeNull();
      // The review is read back from the bundle, as each owner's sheet reads it.
      expect(document.body.querySelectorAll('[data-test="keyless-request-leaves"] [data-test="vault-asset-line"]')).toHaveLength(2);
      await click('[data-test="keyless-request-send"]');
      expect(propose).toHaveBeenCalledTimes(1);
      const body = Serialization.TransactionBody.fromCbor(propose.mock.calls[0][0].bundle.bodyCbor as never);
      const paid = body.outputs().find(o => String(o.address().toBech32()) === payeeAddress())!;
      const assets = paid.amount().multiasset();
      expect(assets?.get(TOKEN as never)).toBe(250n);
      expect(assets?.get(NFT as never)).toBe(1n);
      expect(paid.amount().coin()).toBeGreaterThan(0n);
      w.unmount();
    });

    it('more of a token than the vault holds, or a token it no longer holds, is refused before anything is built', async () => {
      const { w, propose } = await mountRequest({ utxos: await held.utxos(context.baseAddress), txCbor: held.txCbor });
      await fill(payeeAddress(), '2');
      await addToken();
      await setLine('1001');
      await click('[data-test="keyless-request-review-button"]');
      expect(q('[data-test="keyless-request-asset-amount"]')!.classList.contains('v-input--error')).toBe(true);
      expect(q('[data-test="keyless-request-review"]')).toBeNull();

      // The coins move on after the line was added: the vault holds none of the token any more.
      await w.setProps({ utxos: await reader.utxos(context.baseAddress), txCbor: reader.txCbor });
      await click('[data-test="keyless-request-review-button"]');
      expect(q('[data-test="keyless-request-asset-error"]')!.textContent).toContain('The vault only holds 0');
      expect(q('[data-test="keyless-request-review"]')).toBeNull();
      expect(propose).not.toHaveBeenCalled();
      w.unmount();
    });

    it('holds a token request to the release cap on its ADA', async () => {
      const capCheck = vi.fn(async (_bundle: UnsignedTxBundle) => 'Over the cap');
      const { w, propose } = await mountRequest({ capCheck, utxos: await held.utxos(context.baseAddress), txCbor: held.txCbor });
      await fill(payeeAddress(), '30');
      await addToken();
      await setLine('5');
      await click('[data-test="keyless-request-review-button"]');
      expect(capCheck).toHaveBeenCalledTimes(1);
      expect(Serialization.TransactionBody.fromCbor(capCheck.mock.calls[0][0].bodyCbor as never).outputs().some(o => o.amount().multiasset()?.get(TOKEN as never) === 5n)).toBe(true);
      expect(q('[data-test="keyless-request-problem"]')!.textContent).toContain('Over the cap');
      expect(propose).not.toHaveBeenCalled();
      w.unmount();
    });
  });

  it('a refused send keeps the review and says why', async () => {
    const propose = vi.fn(async () => { throw Object.assign(new Error('limit'), { code: 'PROPOSER_LIMIT' }); });
    const { w } = await mountRequest({ propose });
    await fill(payeeAddress(), '12');
    q('[data-test="keyless-request-review-button"]')!.click();
    await flushPromises();
    q('[data-test="keyless-request-send"]')!.click();
    await flushPromises();
    expect(q('[data-test="keyless-request-problem"]')!.textContent).toContain('PROPOSER_LIMIT');
    expect(q('[data-test="keyless-request-review"]')).not.toBeNull();
    expect(w.emitted('sent')).toBeUndefined();
  });
});
