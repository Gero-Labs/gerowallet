// A wallet added from an import is listed with a dot until the user points at it (or reaches it
// by keyboard); pointing at it marks it seen, with the accounts listed inside its row.
import { describe, expect, it, vi, beforeEach, type Mock } from 'vitest';
import { mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';

const state = vi.hoisted(() => ({
  wallets: [] as unknown[],
  children: {} as Record<number, unknown[]>,
  markSeen: undefined as unknown as Mock<(id: number) => Promise<boolean>>,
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
      run: vi.fn(), toggleFavorite: vi.fn(), moveWallet: vi.fn(), markSeen: (id: number) => state.markSeen(id),
      accountsFor: (wallet: { id: number }) => state.children[wallet.id] ?? [],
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
import NotificationDot from '@/shared/components/NotificationDot.vue';
import { Blockchain, Network, WalletType } from '@/models/types';

const record = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
  id, name, chain: Blockchain.CARDANO, network: Network.MAINNET, type: WalletType.Normal, icon: 'blue',
  addresses: [`addr1q${String(id).repeat(40)}`], stakeAddress: `stake1u${id}`, ...extra,
});
const IMPORTED = record(1, 'Builder DAO', { newlyAdded: true });
const IMPORTED_ACCOUNT = record(2, 'Account #7', { accountIndex: 7, parentWalletId: 1, newlyAdded: true });
const OLD = record(3, 'Cardano Dust');

const mountList = () => mount(WalletLibrary, { props: { availableWallets: [] }, global: { plugins: [createTestVuetify()] } });
const row = (ui: ReturnType<typeof mountList>, id: number) => ui.get(`[data-wallet-id="${id}"]`);
const dotShown = (ui: ReturnType<typeof mountList>, id: number) => row(ui, id).findComponent(NotificationDot).props('show');

beforeEach(() => {
  state.wallets = [IMPORTED, OLD];
  state.children = { 1: [IMPORTED_ACCOUNT] };
  state.markSeen = vi.fn(async () => true);
});

describe('WalletLibrary new-wallet dot', () => {
  it('shows the dot on an imported wallet only, with the word for screen readers', () => {
    const ui = mountList();
    expect(dotShown(ui, 1)).toBe(true);
    expect(dotShown(ui, 3)).toBe(false);
    expect(row(ui, 1).find('.wallet-name .g-sr-only').text()).toBe('miniGero.new');
    expect(row(ui, 3).find('.wallet-name .g-sr-only').exists()).toBe(false);
  });

  it('marks the wallet and its added accounts seen when pointed at, and nothing for a wallet without the dot', async () => {
    const ui = mountList();
    await row(ui, 3).trigger('mouseenter');
    expect(state.markSeen).not.toHaveBeenCalled();
    await row(ui, 1).trigger('mouseenter');
    expect(state.markSeen.mock.calls).toEqual([[1], [2]]);
  });

  it('marks it seen when reached by keyboard too', async () => {
    const ui = mountList();
    await row(ui, 1).trigger('focusin');
    expect(state.markSeen).toHaveBeenCalledWith(1);
  });
});
