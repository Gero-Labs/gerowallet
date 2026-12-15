// History › Tax for an account, mounted: nothing is asked before the stake key is proved; the card
// offers the proof and shows how it went (declined, refused, busy, a wallet that cannot sign); a
// proof starts the read with the grant; another account is offered to read together only while a
// grant for it is held, and is read by POST with both grants.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { VSelect } from 'vuetify/components';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { WalletType } from '@/models/types';

const stubs = vi.hoisted(() => ({
  ProofDialog: {
    name: 'TaxProofDialogStub',
    props: ['isOpen', 'stakeAddress', 'transport'],
    emits: ['done', 'close'],
    render() { return null; },
  },
}));
vi.mock('./TaxProofDialog.vue', () => ({ default: stubs.ProofDialog }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: null as unknown, keys: null as unknown, isLocked: false }) }));
vi.mock('@/stores/geroStore', () => ({ geroStore: Vue.reactive({ wallets: {} as Record<number, unknown> }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { state: Vue.reactive({ flags: { isVaultsEnabled: false } }) } }));
vi.mock('@/modules/gerovault/detail/context', () => ({ useGerovaultStore: () => ({ list: vi.fn(async () => []) }) }));
vi.mock('@/chrome/serialization', () => ({ getRewardAddress: vi.fn(() => { throw new Error('no xpub in tests'); }) }));
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: $t }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import AccountTaxPanel from './AccountTaxPanel.vue';
import { walletStore } from '@/stores/walletStore';
import { geroStore } from '@/stores/geroStore';
import type { TaxTransport, TaxTransportRequest, TaxTransportResponse } from './taxClient';
import { clearTaxGrants, heldGrant, rememberGrant } from './taxGrants';
import { clearTaxCache } from './useTax';
import { accountStake, adaLeg, event, hash, ownedBy, page } from './__fixtures__/taxFixtures';

enableAutoUnmount(afterEach);
const ME = accountStake('11');
const OTHER = accountStake('22');
const NOW = Date.parse('2026-12-03T12:00:00Z');
const GRANT = 'cd'.repeat(32);
const one = page([event(1, 'RECEIVE', [adaLeg('in', 5_000_000, '2.00')])]);

function transportOf(answers: TaxTransportResponse[]) {
  const requests: TaxTransportRequest[] = [];
  const transport: TaxTransport = vi.fn(async (request: TaxTransportRequest) => {
    requests.push(request);
    const next = answers.shift();
    if (!next) throw new Error('no answer');
    // The fixtures' own events are answered as this account's.
    return { ...next, data: ownedBy(next.data, ME) };
  });
  return { transport, requests };
}

function mountPanel(wallet: Record<string, unknown> = {}, answers: TaxTransportResponse[] = [{ status: 200, headers: {}, data: one }]) {
  const me = { id: 1, name: 'Main', chain: 'Cardano', network: 'Mainnet', type: WalletType.Normal, stakeAddress: ME, ...wallet };
  walletStore.loggedWallet = me;
  walletStore.keys = {
    payment: [], change: [], script: [], drep105: [], drep129: [], ccCold: [], ccHot: [],
    stake: [{ address: ME, cred: '11'.repeat(28), path: "m/1852'/1815'/0'/2/0" }],
  };
  geroStore.wallets = {
    1: me,
    2: { id: 2, name: 'Savings', chain: 'Cardano', network: 'Mainnet', type: WalletType.Ledger, stakeAddress: OTHER },
    3: { id: 3, name: 'Test', chain: 'Cardano', network: 'Preprod', type: WalletType.Normal, stakeAddress: accountStake('33') },
  };
  const { transport, requests } = transportOf(answers);
  const wrapper = mount(AccountTaxPanel, {
    props: { transport, now: () => NOW, debounceMs: 0 },
    global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    attachTo: document.body,
  });
  return { wrapper, requests };
}

beforeEach(() => {
  // The page's tax session follows the logged wallet: start each test on the one `mountPanel` logs in.
  if ((walletStore.loggedWallet as { id?: number } | null)?.id !== 1) walletStore.loggedWallet = { id: 1 };
  walletStore.isLocked = false;
  walletStore.transactions = [];
  clearTaxGrants();
  clearTaxCache();
  globalThis.localStorage?.clear();
});

describe('AccountTaxPanel', () => {
  it('joins public messages locally to the matching event after proof', async () => {
    const { wrapper, requests } = mountPanel();
    await flushPromises();
    rememberGrant(ME, GRANT, 3600);
    wrapper.findComponent(stubs.ProofDialog).vm.$emit('done', { kind: 'granted' });
    await flushPromises();
    walletStore.transactions = [{ id: hash(1), auxiliaryData: { blob: { 674: { msg: ['December funding'] } } } }];
    await wrapper.get('[data-test="tax-row-received"]').trigger('click');
    expect(wrapper.get('[data-test="public-message"]').text()).toContain('December funding');
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain('December funding');
  });

  it('asks nothing before the stake key is proved, and offers the proof', async () => {
    const { wrapper, requests } = mountPanel();
    await flushPromises();
    expect(wrapper.find('[data-test="tax-needs-proof"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tax-proof-sign"]').exists()).toBe(true);
    expect(requests).toHaveLength(0);
    // The other mainnet account has no proof here yet: not offered, and the hint says why.
    expect(wrapper.find('[data-test="tax-together"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tax-together-hint"]').text()).toBe('tax.account.togetherHint');

    await wrapper.find('[data-test="tax-proof-sign"]').trigger('click');
    const dialog = wrapper.findComponent(stubs.ProofDialog);
    expect(dialog.props()).toMatchObject({ isOpen: true, stakeAddress: ME });
  });

  it('reads with the grant once the proof is made', async () => {
    const { wrapper, requests } = mountPanel();
    await flushPromises();
    rememberGrant(ME, GRANT, 3600);
    wrapper.findComponent(stubs.ProofDialog).vm.$emit('done', { kind: 'granted' });
    await flushPromises();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'GET', headers: { 'X-Tax-Grant': GRANT } });
    expect(requests[0].path).toContain(encodeURIComponent(ME));
    expect(wrapper.find('[data-test="tax-tiles"]').exists()).toBe(true);
  });

  it.each([
    ['declined', { kind: 'declined' }, 'tax.proof.declined', true],
    ['refused', { kind: 'authFailed' }, 'tax.proof.authFailed', true],
    ['failed', { kind: 'failed' }, 'tax.proof.failed', true],
    ['a wallet that cannot name its stake address', { kind: 'badStakeAddress' }, 'tax.proof.unavailableWallet', false],
    ['switched off', { kind: 'unavailable' }, 'tax.stopped.unavailable', false],
  ])('shows a proof %s, and offers it again only when it can work', async (_name, outcome, text, again) => {
    const { wrapper } = mountPanel();
    await flushPromises();
    wrapper.findComponent(stubs.ProofDialog).vm.$emit('done', outcome);
    await flushPromises();
    expect(wrapper.find('[data-test="tax-proof-outcome"]').text()).toBe(text);
    expect(wrapper.find('[data-test="tax-proof-sign"]').exists()).toBe(again);
  });

  it('waits out the rate limit before the proof is offered again', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { wrapper } = mountPanel();
      await flushPromises();
      wrapper.findComponent(stubs.ProofDialog).vm.$emit('done', { kind: 'busy', retryAfterMs: 12_000 });
      await flushPromises();
      expect(wrapper.find('[data-test="tax-proof-outcome"]').text()).toBe('tax.proof.busy {"seconds":12}');
      expect(wrapper.find('[data-test="tax-proof-sign"]').attributes('disabled')).toBeDefined();
      vi.advanceTimersByTime(12_000);
      await flushPromises();
      expect(wrapper.find('[data-test="tax-proof-sign"]').attributes('disabled')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a watch wallet cannot sign, and opens no proof', async () => {
    const { wrapper, requests } = mountPanel({ type: WalletType.Watch });
    await flushPromises();
    expect(wrapper.find('[data-test="tax-proof-outcome"]').text()).toBe('tax.proof.unavailableWallet');
    expect(wrapper.find('[data-test="tax-proof-sign"]').exists()).toBe(false);
    expect(wrapper.findComponent(stubs.ProofDialog).exists()).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it('reads another account together, by POST with both grants, once it holds one', async () => {
    rememberGrant(ME, GRANT, 3600);
    rememberGrant(OTHER, 'ef'.repeat(32), 3600);
    const { wrapper, requests } = mountPanel({}, [{ status: 200, headers: {}, data: one }, { status: 200, headers: {}, data: one }]);
    await flushPromises();
    expect(wrapper.find('[data-test="tax-together-hint"]').exists()).toBe(false);
    const together = wrapper.findAllComponents(VSelect)[3];
    expect(together.attributes('data-test')).toBe('tax-together');
    expect(together.props('items')).toEqual([{ title: 'Savings', value: 'account:2' }]);
    together.vm.$emit('update:modelValue', ['account:2']);
    await flushPromises();
    expect(requests[1]).toMatchObject({ method: 'POST', headers: { 'X-Tax-Grant': `${GRANT},${'ef'.repeat(32)}` } });
    expect((requests[1].body as { stakeAddresses: string[] }).stakeAddresses).toEqual([ME, OTHER]);
  });

  it('forgets the grants and the kept read when another wallet logs in, or the wallet locks', async () => {
    rememberGrant(ME, GRANT, 3600);
    rememberGrant(OTHER, 'ef'.repeat(32), 3600);
    const first = mountPanel();
    await flushPromises();
    expect(first.wrapper.find('[data-test="tax-tiles"]').exists()).toBe(true);
    first.wrapper.unmount();

    // Account 2 logs in in the same tab: it may not read account 1's year on account 1's proof.
    walletStore.loggedWallet = { ...geroStore.wallets[2] };
    expect(heldGrant(ME)).toBeNull();
    expect(heldGrant(OTHER)).toBeNull();

    // Back on account 1: its read is not shown from memory, and a proof is asked for again.
    const again = mountPanel();
    await flushPromises();
    expect(again.wrapper.find('[data-test="tax-needs-proof"]').exists()).toBe(true);
    expect(again.wrapper.find('[data-test="tax-tiles"]').exists()).toBe(false);
    expect(again.requests).toHaveLength(0);
    again.wrapper.unmount();

    rememberGrant(ME, GRANT, 3600);
    walletStore.isLocked = true;
    expect(heldGrant(ME)).toBeNull();
  });

  it('shows the mainnet-only state off mainnet, asking nothing', async () => {
    const { wrapper, requests } = mountPanel({ network: 'Preprod', stakeAddress: undefined });
    await flushPromises();
    expect(wrapper.find('[data-test="tax-mainnet-only"]').exists()).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

afterEach(() => {
  clearTaxGrants();
});
