// Receive in the side panel shows the Bitcoin address the dashboard shows: the first one after the
// last used. It showed the first of all, so every payment went to the same address.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const toCanvas = vi.hoisted(() => vi.fn());
vi.mock('qrcode', () => ({ toCanvas }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: {} as unknown, keys: {} as unknown, transactions: [] as unknown[], utxos: [] as unknown[] }) };
});
vi.mock('@/stores/midnightStore', () => ({ midnightStore: { addresses: {} } }));
vi.mock('@/services/usageCounters/trackFunnel', () => ({ trackFunnel: vi.fn() }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../composables/useChainContext', async () => {
  const { computed } = await import('vue');
  const { walletStore: store } = await import('@/stores/walletStore');
  const is = (chain: string) => computed(() => (store.loggedWallet as { chain?: string }).chain === chain);
  return { useChainContext: () => ({ themeColors: computed(() => ({ primary: '' })), isBitcoin: is('Bitcoin'), isMidnight: is('Midnight'), isSolana: is('Solana') }) };
});
// Which address is picked is the real code's; only the key derivation is stood in for (jsdom's byte
// arrays fail bitcoinjs-lib's checks).
vi.mock('@/chains/bitcoin/bitcoinKeyManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/chains/bitcoin/bitcoinKeyManager')>()),
  deriveBitcoinAddress: (_xpub: string, _network: string, _type: string, chain: number, index: number) => `bc1q${chain}x${index}`,
}));
vi.mock('../BottomSheet.vue', () => ({ default: { props: ['modelValue'], template: '<div><slot /></div>' } }));

import ReceiveSheet from './ReceiveSheet.vue';
import { walletStore } from '@/stores/walletStore';

const address = (index: number) => `bc1q0x${index}`;

let wrapper: VueWrapper;
function open(state: Record<string, unknown>) {
  Object.assign(walletStore, { transactions: [], utxos: [], ...state });
  wrapper = mount(ReceiveSheet, {
    props: { modelValue: true },
    global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: { 'v-icon': true, 'v-btn': true, 'v-tabs': true, 'v-tab': true } },
  });
}
const shown = () => wrapper.get('.address-text').text();
afterEach(() => { wrapper.unmount(); toCanvas.mockClear(); });

describe('side-panel Receive', () => {
  const bitcoin = { loggedWallet: { id: 1, chain: 'Bitcoin', network: 'Mainnet', addressType: 'segwit', publicKey: 'xpub' }, keys: { payment: [{ address: address(0) }] } };

  it('shows the first Bitcoin address after the last used one, in the text and the QR', async () => {
    open({ ...bitcoin, utxos: [{ address: address(2), value: 1n }] });
    await vi.waitFor(() => expect(shown()).toBe(address(3)));
    // It said "Share this address to receive ADA and tokens"
    expect(wrapper.text()).toContain('receive.segwitDescription');
    expect(wrapper.text()).not.toContain('miniGero.shareAddress');
    await vi.waitFor(() => expect(toCanvas.mock.calls.at(-1)?.[1]).toBe(address(3)));
    // Never the reused one, not even while the next is worked out
    expect(toCanvas.mock.calls.some((call) => call[1] === address(0))).toBe(false);
  });

  it('moves on when the address shown is paid', async () => {
    open(bitcoin);
    await vi.waitFor(() => expect(shown()).toBe(address(0)));
    walletStore.utxos = [{ address: address(0), value: 1n }] as never;
    await vi.waitFor(() => expect(shown()).toBe(address(1)));
  });

  it("keeps a Cardano wallet's payment address", async () => {
    open({ loggedWallet: { id: 2, chain: 'Cardano', network: 'Mainnet' }, keys: { payment: [{ address: 'addr1first' }] } });
    expect(shown()).toBe('addr1first');
  });
});
