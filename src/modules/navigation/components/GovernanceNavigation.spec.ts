import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: vi.fn(), sendToBackground: vi.fn() },
}));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/plugins/changeLog', () => ({ default: { setEnabled: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
vi.mock('@/db/wallet-db', () => ({ getDb: vi.fn() }));

import GovernanceNavigation from './GovernanceNavigation.vue';
import { walletStore } from '@/stores/walletStore';
import featureFlagsStore from '@/stores/featureFlagsStore';
import blockchainApi from '@/api/blockchain-api';
import { resetOwnDRepForTests, useOwnDRep } from '@/modules/governance/composables/useOwnDRep';

enableAutoUnmount(afterEach);

async function mountNavigation(initialPath = '/governance/me') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<main />' } }],
  });
  await router.push(initialPath);
  const wrapper = mount(defineComponent({
    setup: () => () => h(GovernanceNavigation, { path: router.currentRoute.value.path }),
  }), {
    global: {
      plugins: [createTestVuetify(), router],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    },
  });
  return { wrapper, router };
}

beforeEach(() => {
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', baseAddress: null } as never;
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(true);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('Governance navigation', () => {
  it('keeps all three destinations reachable from a profile, action detail and registration', async () => {
    const { wrapper, router } = await mountNavigation('/governance/dreps/drep1example');
    const selected = () => wrapper.get('nav a[aria-current]').attributes('href');
    expect(wrapper.findAll('nav a').map(link => link.attributes('href'))).toEqual([
      '/governance/me', '/governance/dreps', '/governance/actions',
    ]);
    expect(selected()).toBe('/governance/dreps');
    expect(wrapper.get('nav a[aria-current]').attributes('aria-current')).toBe('location');
    await wrapper.get('a[href="/governance/actions"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/governance/actions');
    const proposals = wrapper.get('nav a[aria-current="page"]');
    expect(proposals.get('.governance-nav__label').text()).toBe('governance.actionsTitle');
    expect(proposals.get('.governance-nav__compact').text()).toBe('governance.actionsTitle');
    await router.push('/governance/actions/abc/0');
    expect(selected()).toBe('/governance/actions');
    await wrapper.get('a[href="/governance/register"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/governance/register');
    expect(selected()).toBe('/governance/me');
    expect(wrapper.find('a[href="/governance/register"]').exists()).toBe(false);
    await wrapper.get('a[href="/governance/dreps"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('nav a[aria-current="page"]').text()).toContain('governance.browseDReps');
  });
});

describe('Governance registration', () => {
  const OWN_HEX = 'ab'.repeat(28);
  const OWN_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
  const labelOf = (w: VueWrapper, link: string) => w.get('a[href="' + link + '"]').text();
  const registration = {
    id: '1'.repeat(64), pending: false, isValid: true, block_height: 10, tx_timestamp: 1,
    body: { certificates: [{
      __typename: 'RegisterDelegateRepresentativeCertificate', dRepCredential: { type: 0, hash: OWN_HEX }, anchor: null,
    }] },
  };

  beforeEach(() => {
    resetOwnDRepForTests();
    walletStore.keys = { drep129: [{ cred: OWN_HEX, address: OWN_ID }] } as never;
    walletStore.transactions = [] as never;
  });
  afterEach(() => {
    walletStore.keys = null as never;
    walletStore.transactions = [] as never;
    resetOwnDRepForTests();
  });

  it.each([
    ['navigation.becomeDRep', false],
    ['navigation.myDRep', true],
  ] as const)('shows %s only outside the My governance tab', async (label, registered) => {
    if (registered) walletStore.transactions = [registration] as never;
    const { wrapper, router } = await mountNavigation();
    expect(wrapper.find('a[href="/governance/register"]').exists()).toBe(false);
    expect(wrapper.findAll('nav a')).toHaveLength(3);
    expect(labelOf(wrapper, '/governance/me')).toContain('navigation.governanceMe');
    for (const path of ['/governance/dreps', '/governance/dreps/drep1example', '/governance/actions', '/governance/actions/abc/0']) {
      await router.push(path);
      expect(labelOf(wrapper, '/governance/register')).toBe(label);
    }
    await router.push('/governance/me');
    expect(wrapper.find('a[href="/governance/register"]').exists()).toBe(false);
  });

  it('reads "My DRep" from what a governance page learned, and never asks the directory itself', async () => {
    const lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue({ registered: true, drep_id: OWN_ID } as never);
    const { wrapper } = await mountNavigation('/governance/dreps');
    await nextTick();
    expect(lookup).not.toHaveBeenCalled();
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.becomeDRep');

    // A governance page asks; the menu follows without a request of its own.
    await useOwnDRep().refresh();
    await nextTick();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.myDRep');
  });

  it('stays behind the voting gate, registered or not', async () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(false);
    walletStore.transactions = [registration] as never;
    const { wrapper } = await mountNavigation('/governance/actions');
    expect(wrapper.find('a[href="/governance/register"]').exists()).toBe(false);
    expect(wrapper.findAll('nav a')).toHaveLength(3);
  });
});
