// The BIP-329 label export row: built in the page from the logged account and its
// contacts, written to a file on the device, hidden when the account key does not read.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
vi.mock('@/shared/components/GButton/GButton.vue', () => ({
  default: { emits: ['click'], setup: (_p: unknown, { slots, emit, attrs }: { slots: Vue.Slots; emit: (e: 'click') => void; attrs: Record<string, unknown> }) => () => Vue.h('button', { ...attrs, onClick: () => emit('click') }, slots['default']?.()) },
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: {
    props: ['isOpen', 'title', 'subtitle'],
    emits: ['close'],
    setup(p: { isOpen: boolean }, { slots }: { slots: Vue.Slots }) {
      return () => (p.isOpen ? Vue.h('section', slots['default']?.()) : null);
    },
  },
}));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinLabelsRow from './BitcoinLabelsRow.vue';
import { deriveBitcoinAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';

// BIP-84 test phrase, never used to hold funds; master fingerprint 73c5da0a.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const XPUB = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');
const ADDR = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const WALLET = { name: 'Savings', publicKey: XPUB, network: 'Mainnet', addressType: 'segwit', accountIndex: 0, xfp: '73c5da0a', chain: 'BITCOIN', type: 'Mnemonic' };
const CONTACTS = { [ADDR]: { name: 'Alice', address: ADDR }, addr1x: { name: 'Cardano friend', address: 'addr1x' } };

const slot = (tag: string) => ({ setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h(tag, slots['default']?.()) });

function mountRow(wallet: Record<string, unknown> | null, contacts: Record<string, unknown> = CONTACTS) {
  return mount(BitcoinLabelsRow, {
    props: { wallet, contacts },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key) }) },
      stubs: {
        'v-icon': true,
        'v-avatar': slot('span'),
        'v-list-item': { setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', slots['default']?.()) },
        'v-list-item-title': slot('div'),
        'v-list-item-subtitle': slot('div'),
        'v-card-text': slot('div'),
      },
    },
  });
}

afterEach(() => vi.restoreAllMocks());

describe('BitcoinLabelsRow', () => {
  it('saves the wallet name and Bitcoin contacts as a BIP-329 file', async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { blobs.push(blob as Blob); return 'blob:labels'; });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const wrapper = mountRow(WALLET);
    await wrapper.find('[data-test="btc-labels-row"]').trigger('click');
    expect(wrapper.find('[data-test="btc-labels-count"]').text()).toContain('"value":1');
    await wrapper.find('[data-test="btc-labels-save"]').trigger('click');

    expect(click).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(revoke).toHaveBeenCalledWith('blob:labels');
    const lines = (await blobs[0].text()).trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toEqual([
      { type: 'xpub', ref: XPUB, label: 'Savings', origin: "wpkh([73c5da0a/84'/0'/0'])" },
      { type: 'addr', ref: ADDR, label: 'Alice', origin: "wpkh([73c5da0a/84'/0'/0'])" },
    ]);
    expect(wrapper.find('[data-test="btc-labels-dialog"]').exists()).toBe(false);
  });

  it('says so when the file cannot be written', async () => {
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { throw new Error('no'); });
    const wrapper = mountRow(WALLET);
    await wrapper.find('[data-test="btc-labels-row"]').trigger('click');
    await wrapper.find('[data-test="btc-labels-save"]').trigger('click');
    expect(wrapper.find('[data-test="btc-labels-failed"]').exists()).toBe(true);
  });

  it('is hidden without a readable account key', () => {
    expect(mountRow(null).find('[data-test="btc-labels-row"]').exists()).toBe(false);
    expect(mountRow({ ...WALLET, network: undefined }).find('[data-test="btc-labels-row"]').exists()).toBe(false);
    expect(mountRow({ ...WALLET, publicKey: 'nope' }).find('[data-test="btc-labels-row"]').exists()).toBe(false);
    expect(mountRow({ ...WALLET, accountIndex: 1.5 }).find('[data-test="btc-labels-row"]').exists()).toBe(false);
  });
});
