// The panel's Market page lists Cardano tokens, so a Bitcoin wallet never lands or stays on it.
import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({ walletStore: reactive({ loggedWallet: null }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isCopilotEnabled: () => false } }));
vi.mock('@/modules/earn/earnAvailability', () => ({ earnAvailable: () => false }));
vi.mock('@/services/usageCounters/usageSource', () => ({ installUsageSource: () => {} }));
vi.mock('./pages/HomePage.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./pages/MarketPage.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./pages/ActivityPage.vue', () => ({ default: { template: '<div />' } }));

import router from './router';
import { walletStore } from '@/stores/walletStore';

const open = (chain: string) => {
  walletStore.loggedWallet = { chain, network: 'Mainnet' } as typeof walletStore.loggedWallet;
};

describe('side panel Market page', () => {
  beforeEach(async () => {
    open('Cardano');
    await router.push('/');
  });

  it('opens for a Cardano wallet', async () => {
    await router.push('/market');
    expect(router.currentRoute.value.name).toBe('market');
  });

  it('sends a Bitcoin wallet home', async () => {
    open('Bitcoin');
    await router.push('/activity');
    await router.push('/market');
    expect(router.currentRoute.value.name).toBe('home');
  });

  it('goes home when the wallet is switched to Bitcoin while it is open', async () => {
    await router.push('/market');
    open('Bitcoin');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe('home');
  });

  it('leaves any other page alone on that switch', async () => {
    await router.push('/activity');
    open('Bitcoin');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe('activity');
  });
});
