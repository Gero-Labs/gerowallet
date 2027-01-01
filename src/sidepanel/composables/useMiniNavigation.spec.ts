// The panel's bottom tabs per chain: Solana, like Midnight, has Home and Activity only, and
// Bitcoin has no Market: that page lists Cardano tokens.
import { computed } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';

const chain = vi.hoisted(() => ({ isMidnight: false, isSolana: false, isBitcoin: false }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/' }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isCopilotEnabled: () => true } }));
vi.mock('./useChainContext', () => ({
  useChainContext: () => ({
    isMidnight: computed(() => chain.isMidnight),
    isSolana: computed(() => chain.isSolana),
    isBitcoin: computed(() => chain.isBitcoin),
    networkInfo: computed(() => ({ stakingSupport: !chain.isSolana && !chain.isBitcoin, swapSupport: !chain.isSolana && !chain.isBitcoin })),
  }),
}));

vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Mainnet' } } }));
vi.mock('@/modules/earn/earnAvailability', () => ({ earnAvailable: () => !chain.isSolana && !chain.isBitcoin }));
vi.mock('@/modules/earn/useEarnActions', () => ({ useEarnActions: () => ({ count: computed(() => 2) }) }));

import { useMiniNavigation } from './useMiniNavigation';

const names = () => useMiniNavigation().navTabs.value.map((tab) => tab.name);

describe('useMiniNavigation', () => {
  afterEach(() => {
    chain.isSolana = false;
    chain.isBitcoin = false;
  });

  it('gives a Bitcoin wallet no Market tab', () => {
    chain.isBitcoin = true;
    expect(names()).toEqual(['home', 'activity', 'feed']);
  });

  it('gives a Solana wallet Home and Activity only', () => {
    chain.isSolana = true;
    expect(names()).toEqual(['home', 'activity']);
  });

  it('keeps the Cardano tabs for Cardano', () => {
    expect(names()).toEqual(['home', 'earn', 'swap', 'market', 'activity', 'feed']);
  });

  it('puts what there is to claim or do on Earn, which stays current on the Staking page', () => {
    const earn = useMiniNavigation().navTabs.value.find((tab) => tab.name === 'earn');
    expect(earn).toMatchObject({ route: '/earn', count: 2, within: ['/staking'] });
  });
});
