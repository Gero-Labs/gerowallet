import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestVuetify } from '@test/helpers/vuetify';
import { Blockchain, Network } from '@/models/types';
import networks from '@/utils/networks';
import { walletStore } from '@/stores/walletStore';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import QuickActionsBox from './QuickActionsBox.vue';
import EmptyStateHero from '@/modules/dashboard/components/EmptyStateHero.vue';

vi.mock('@/utils/musashi', async original => ({
  ...await original<typeof import('@/utils/musashi')>(), MUSASHI_ENABLED: true,
}));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: {} }) };
});
vi.mock('@/stores/featureFlagsStore', () => ({
  default: { state: {}, isSwapEnabled: () => false },
}));
vi.mock('@/stores/priceStore', () => ({ priceStore: {} }));
vi.mock('vue-router', () => ({ useRouter: () => ({}) }));
vi.mock('@/modules/dashboard/dialogs/SendDialog.vue', () => ({
  default: { template: '<div class="send-dialog"/>' },
}));
vi.mock('@/modules/dashboard/dialogs/ReceiveDialog.vue', () => ({
  default: { template: '<div class="receive-dialog"/>' },
}));
vi.mock('@/modules/dashboard/dialogs/SwapDialog.vue', () => ({ default: {} }));
vi.mock('@/modules/dashboard/dialogs/BuyDialog.vue', () => ({ default: { template: '<div/>' } }));
vi.mock('@/modules/dashboard/dialogs/PerpetualsDialog.vue', () => ({ default: {} }));
vi.mock('@/modules/transactions/dialogs/BitcoinSendDialog.vue', () => ({ default: {} }));
vi.mock('@/modules/transactions/dialogs/SolanaSendDialog.vue', () => ({ default: {} }));

const select = (network: string) => Object.assign(walletStore.loggedWallet!, { chain: Blockchain.CARDANO, network });
const options = () => ({
  global: { plugins: [createTestVuetify()], mocks: { $t: (key: string) => key } },
});
afterEach(() => useQuickActionDialogs().closeDialog());

it('makes read-only history available without enabling transactions', () => {
  expect(networks.resolveTransactionHistorySupport(Blockchain.CARDANO, Network.MUSASHI)).toBe(true);
  expect(networks.resolveTransactionsSupport(Blockchain.CARDANO, Network.MUSASHI)).toBe(false);
  expect(networks.resolveTransactionHistorySupport(Blockchain.BITCOIN, Network.MUSASHI)).toBe(false);
});

it('replaces exchange guidance and perks with testnet watch instructions on Musashi', async () => {
  select(Network.MUSASHI);
  const hero = mount(EmptyStateHero, options());
  try {
    expect(hero.text()).toContain('dashboard.musashiWatch');
    expect(hero.text()).not.toContain('dashboard.fundExchangeTitle');
    expect(hero.text()).not.toContain('dashboard.onceFundedTitle');
    await hero.get('.es-cta--ghost').trigger('click');
    expect(hero.emitted('show-receive')).toHaveLength(1);
    select(Network.MAINNET);
    await nextTick();
    expect(hero.text()).toContain('dashboard.fundExchangeTitle');
    expect(hero.text()).not.toContain('dashboard.musashiWatch');
  } finally {
    hero.unmount();
  }
});

it('keeps Receive and removes the Send action and dialog on switching to Musashi', async () => {
  select(Network.PREPROD);
  const quick = mount(QuickActionsBox, options());
  try {
    await quick.get('.send-button').trigger('click');
    expect(useQuickActionDialogs().state.activeDialog).toBe('SEND');
    select(Network.MUSASHI);
    await nextTick();
    expect(quick.find('.send-button').exists()).toBe(false);
    expect(quick.find('.send-dialog').exists()).toBe(false);
    expect(useQuickActionDialogs().state.activeDialog).toBeNull();
    useQuickActionDialogs().openSendDialog('recipient');
    await nextTick();
    expect(useQuickActionDialogs().state.sendAddress).toBeNull();
    await quick.get('.receive-button').trigger('click');
    expect(useQuickActionDialogs().state.activeDialog).toBe('RECEIVE');
  } finally {
    quick.unmount();
  }
});
