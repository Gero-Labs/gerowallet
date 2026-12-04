// GV-153 screens, part 3b: the page of a vault this wallet holds no key of, and a proposer's new
// request. A viewer sees who made each request and which owners acted, never what it pays; a
// proposer sees its own requests and prepares new ones, built here from the vault's read context.
// Template text shows its keys; text composed in script is the English message.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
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

async function mountPage(record: KeylessVaultRecord, client: ProposalClient, reader: VaultChainReader = mockReader()) {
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
  const store = { list: vi.fn(async () => [record]), get: vi.fn(async (_w: number, id: string) => (id === record.vaultId ? record : undefined)) };
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t }) },
      provide: {
        [GEROVAULT_KEYLESS_STORE as symbol]: store,
        [GEROVAULT_PROPOSAL_CLIENT as symbol]: client,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
        [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
      },
    },
  });
  await flushPromises();
  return { wrapper, store };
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
    const own = { proposalId: 'r1', status: 'open', memo: 'Rent', signed: [], cancelled: false, submitted: false };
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
    const open = Array.from({ length: 5 }, (_, i) => ({ proposalId: `r${i}`, status: 'open', memo: '', signed: [], cancelled: false, submitted: false }));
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
