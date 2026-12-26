// A row with a wallet type icon (hardware device or Google) names the type with that icon only:
// the line under the name says the chain and the network, and does not repeat it.
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';

const state = vi.hoisted(() => ({
  wallets: [] as unknown[],
}));
vi.mock('@/shared/composables/useWalletLibrary', async () => {
  const { computed: vueComputed, ref: vueRef } = await import('vue');
  return {
    useWalletLibrary: () => ({
      preferences: vueRef({ categories: [], uncategorizedCollapsed: false }),
      query: vueRef(''), favoritesOnly: vueRef(false), sort: vueRef('custom'), ready: vueRef(true), saving: vueRef(false),
      error: vueRef(''), indexing: vueRef(false), pendingCount: vueRef(0), favoriteCount: vueRef(0),
      wallets: vueComputed(() => state.wallets), filtered: vueComputed(() => state.wallets), filtering: vueRef(false), reorderable: vueRef(false),
      groups: vueComputed(() => [{ key: 'none', id: null, name: '', favorites: false, expanded: true, collapsed: false, total: state.wallets.length, wallets: state.wallets }]),
      run: vi.fn(), toggleFavorite: vi.fn(), moveWallet: vi.fn(), markSeen: vi.fn(),
      accountsFor: () => [],
    }),
  };
});
vi.mock('@/shared/composables/useWalletValues', () => ({
  useWalletValues: () => ({ valueOf: () => undefined, isPending: () => false }),
}));
vi.mock('@/db/wallet-library', () => ({ walletLibraryRepository: {} }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isMultiAccountEnabled: () => false } }));
vi.mock('@/stores/geroStore', async () => ({ geroStore: (await import('vue')).reactive({ config: {} as Record<string, unknown>, wallets: {} }) }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ config: {} as Record<string, unknown> }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, tc: (key: string) => key }) }));
vi.mock('vuedraggable', async () => {
  const vue = await import('vue');
  return {
    default: vue.defineComponent({
      props: { modelValue: { type: Array, default: () => [] } },
      setup(props, { slots }) {
        return () => vue.h('ul', (props.modelValue as unknown[]).map((element, index) => slots['item']?.({ element, index })));
      },
    }),
  };
});

import WalletLibrary from './WalletLibrary.vue';
import { Blockchain, Network, WalletType } from '@/models/types';

const record = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, chain: Blockchain.CARDANO, network: Network.MAINNET, type: WalletType.Normal, icon: 'blue',
  addresses: [`addr1q${String(id).repeat(40)}`], stakeAddress: `stake1u${id}`, ...extra,
});
const mountRow = (type: string, extra: Record<string, unknown> = {}) => {
  state.wallets = [record(1, 'Savings', { type, ...extra })];
  return mount(WalletLibrary, { props: { availableWallets: [] }, global: { plugins: [createTestVuetify()] } }).get('[data-wallet-id="1"]');
};
const NETWORK_LINE = `${Blockchain.CARDANO} · ${Network.MAINNET}`;

describe('WalletLibrary wallet type', () => {
  it.each([WalletType.Ledger, WalletType.Trezor, WalletType.Keystone])('shows %s as an icon, not in the network line', type => {
    const row = mountRow(type);
    expect(row.get('.wallet-network').text()).toBe(NETWORK_LINE);
    expect(row.get('.wallet-hardware').attributes()).toMatchObject({ alt: type, title: type });
  });

  it('shows a Google wallet that has an icon the same way', () => {
    const row = mountRow(WalletType.Google, { encryptionMethod: 'mpc' });
    expect(row.get('.wallet-network').text()).toBe(NETWORK_LINE);
    expect(row.get('.wallet-hardware').attributes()).toMatchObject({ alt: WalletType.Google, title: WalletType.Google });
  });

  it('still names a Google wallet that has no icon', () => {
    const row = mountRow(WalletType.Google);
    expect(row.find('.wallet-hardware').exists()).toBe(false);
    expect(row.get('.wallet-network').text()).toBe(`${NETWORK_LINE} · ${WalletType.Google}`);
  });
});
