// A Bitcoin wallet's receive dialog offers only the wallet's own address type. Its xpub is
// the account key of that type's purpose alone, so a Legacy or Taproot address derived
// from a SegWit wallet's key sits off the path shown, unknown to other wallets and never
// synced (issue 1338).
import * as Vue from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { deriveBitcoinAddress } = vi.hoisted(() => ({
  deriveBitcoinAddress: vi.fn((_xpub: string, _network: string, type: string, chain: number, index: number) => `tb-${type}-${chain}-${index}`),
}));
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({ deriveBitcoinAddress, DEFAULT_BITCOIN_GAP_LIMIT: 20 }));
vi.mock('qr-code-styling', () => ({
  default: class {
    append(): void {}
    update(): void {}
    download(): Promise<void> {
      return Promise.resolve();
    }
  },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: null as unknown, keys: null, transactions: [] as unknown[], utxos: [] as unknown[] }) }));
vi.mock('@/stores/midnightStore', () => ({ midnightStore: Vue.reactive({ addresses: {} }) }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'tBTC', resolveGovernanceSupport: () => false } }));
vi.mock('@/utils/assets', () => ({ default: { qrCodeSvg: '', geroLogo: '', geroNoTextBitcoin: '', geroNoTextMidnight: '', geroNoTextSolana: '' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { render: () => null } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { template: '<button type="button"><slot /></button>' } }));

import ReceiveDialog from './ReceiveDialog.vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';

function render(addressType: string) {
  walletStore.loggedWallet = { id: 1, chain: Blockchain.BITCOIN, network: Network.TESTNET, addressType, publicKey: `xpub-${addressType}`, accountIndex: 0 } as never;
  return mount(ReceiveDialog as unknown as Parameters<typeof mount>[0], {
    props: { isOpen: true },
    global: { plugins: [createTestVuetify()] },
  });
}

/** The Bitcoin code loads on first use, so wait for an address rather than a tick. */
async function shown(wrapper: ReturnType<typeof render>) {
  await vi.waitFor(() => expect(wrapper.text()).toMatch(/tb-\w+-0-\d+/), { timeout: 5000 });
}

enableAutoUnmount(afterEach);
afterEach(() => {
  deriveBitcoinAddress.mockClear();
  walletStore.transactions = [] as never;
  walletStore.utxos = [] as never;
});

describe('ReceiveDialog on a Bitcoin wallet', () => {
  it.each([
    ['segwit', 84],
    ['legacy', 44],
    ['taproot', 86],
  ])('shows only the %s address, at that type’s own path', async (addressType, purpose) => {
    const wrapper = render(addressType);
    await shown(wrapper);

    expect(wrapper.findAll('[role="tab"]')).toHaveLength(0);
    expect(wrapper.text()).not.toMatch(new RegExp(`tb-(?!${addressType}-)`));
    expect(wrapper.text()).toContain(`tb-${addressType}-0-0`);
    expect(wrapper.text()).toContain(`m/${purpose}'/1'/0'/0/0`);
  });

  it('follows a wallet switch while it is open, so the address matches the path shown', async () => {
    const wrapper = render('segwit');
    await shown(wrapper);

    walletStore.loggedWallet = { id: 2, chain: Blockchain.BITCOIN, network: Network.TESTNET, addressType: 'taproot', publicKey: 'xpub-taproot', accountIndex: 0 } as never;
    await flushPromises();

    expect(wrapper.text()).toContain('tb-taproot-0-0');
    expect(wrapper.text()).toContain("m/86'/1'/0'/0/0");
  });

  const paid = (...indices: number[]) => indices.map((index) => ({ inputs: [], outputs: [{ address: `tb-segwit-0-${index}` }] })) as never;
  const button = (wrapper: ReturnType<typeof render>, label: string) => wrapper.find(`button[aria-label="${label}"]`);

  it('opens on the first address after the last one used, with its own path', async () => {
    walletStore.transactions = paid(0, 3);
    const wrapper = render('segwit');
    await shown(wrapper);

    expect(wrapper.text()).toContain('tb-segwit-0-4');
    expect(wrapper.text()).toContain("m/84'/1'/0'/0/4");
  });

  it('moves on when the address shown is paid, but not away from one the user picked', async () => {
    const wrapper = render('segwit');
    await shown(wrapper);
    walletStore.transactions = paid(0);
    await flushPromises();
    expect(wrapper.text()).toContain('tb-segwit-0-1');

    await button(wrapper, 'common.previous').trigger('click');
    walletStore.transactions = paid(0, 1);
    await flushPromises();
    expect(wrapper.text()).toContain('tb-segwit-0-0');
  });

  it('stops where the worker surely watches, when many addresses were used one by one', async () => {
    walletStore.transactions = paid(...Array.from({ length: 16 }, (_, i) => i));
    const wrapper = render('segwit');
    await shown(wrapper);
    for (let i = 0; i < 25; i++) await button(wrapper, 'common.next').trigger('click');

    // Growing at index 10 took the worker to 31; a fresh count over all 16 would say 36
    expect(wrapper.text()).toContain('tb-segwit-0-25');
  });

  it('never steps past the addresses the wallet watches', async () => {
    const wrapper = render('segwit');
    await shown(wrapper);
    for (let i = 0; i < 25; i++) await button(wrapper, 'common.next').trigger('click');
    await flushPromises();

    expect(wrapper.text()).toContain('tb-segwit-0-19');
    expect(button(wrapper, 'common.next').attributes('disabled')).toBeDefined();
  });
});
