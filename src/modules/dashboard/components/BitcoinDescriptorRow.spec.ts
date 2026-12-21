// The watch-only descriptor row: built in the page from the logged account's public key,
// shown only when the key reads, and saying so when the master fingerprint is unknown.
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
vi.mock('@/modules/gerovault/detail/components/VaultQr.vue', () => ({
  default: { props: ['value', 'label'], setup: (p: { value: string }) => () => Vue.h('div', { 'data-test': 'qr', 'data-value': p.value }) },
}));
vi.mock('@/shared/components/CopyButton.vue', () => ({
  default: { props: ['value'], setup: (p: { value: string }) => () => Vue.h('button', { 'data-test': 'copy', 'data-value': p.value }) },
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
import BitcoinDescriptorRow from './BitcoinDescriptorRow.vue';
import { deriveBitcoinAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';

// BIP-84 test phrase, never used to hold funds; master fingerprint 73c5da0a.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const XPUB = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');

const slot = (tag: string) => ({ setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h(tag, slots['default']?.()) });

function mountRow(wallet: Record<string, unknown> | null) {
  return mount(BitcoinDescriptorRow, {
    props: { wallet },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: {
        'v-icon': true,
        'v-avatar': slot('span'),
        'v-list-item': { emits: ['click'], setup: (_p: unknown, { slots, emit }: { slots: Vue.Slots; emit: (e: string) => void }) => () => Vue.h('div', { 'data-test': 'row', onClick: () => emit('click') }, slots['default']?.()) },
        'v-list-item-title': slot('div'),
        'v-list-item-subtitle': slot('div'),
        'v-card-text': slot('div'),
        'v-expansion-panels': slot('div'),
        'v-expansion-panel': slot('div'),
        'v-expansion-panel-title': slot('div'),
        'v-expansion-panel-text': slot('div'),
      },
    },
  });
}

describe('BitcoinDescriptorRow', () => {
  it('opens the account descriptor with its QR, copy and both chains', async () => {
    const wrapper = mountRow({ publicKey: XPUB, network: 'Mainnet', addressType: 'segwit', accountIndex: 0, xfp: '73c5da0a' });
    expect(wrapper.find('[data-test="btc-descriptor-dialog"]').exists()).toBe(false);

    await wrapper.find('[data-test="btc-descriptor-row"]').trigger('click');

    const multipath = wrapper.find('[data-test="btc-descriptor-multipath"]').text();
    expect(multipath).toMatch(/^wpkh\(\[73c5da0a\/84h\/0h\/0h\]xpub6CatWdiZ.*\/<0;1>\/\*\)#qf45pmyh$/);
    expect(wrapper.find('[data-test="qr"]').attributes('data-value')).toBe(multipath);
    expect(wrapper.findAll('[data-test="copy"]').map((b) => b.attributes('data-value'))).toEqual([
      multipath,
      wrapper.find('[data-test="btc-descriptor-receive"]').text(),
      wrapper.find('[data-test="btc-descriptor-change"]').text(),
    ]);
    expect(wrapper.find('[data-test="btc-descriptor-receive"]').text()).toMatch(/\/0\/\*\)#afwvtk2s$/);
    expect(wrapper.find('[data-test="btc-descriptor-no-origin"]').exists()).toBe(false);
  });

  it('says the key origin is left out when the master fingerprint is unknown', async () => {
    const wrapper = mountRow({ publicKey: XPUB, network: 'Mainnet', addressType: 'segwit' });
    await wrapper.find('[data-test="btc-descriptor-row"]').trigger('click');

    expect(wrapper.find('[data-test="btc-descriptor-multipath"]').text()).toMatch(/^wpkh\(xpub6CatWdiZ/);
    expect(wrapper.find('[data-test="btc-descriptor-no-origin"]').text()).toBe('settings.descriptor.noOrigin');
  });

  it('shows nothing without a readable account key', () => {
    for (const wallet of [null, { network: 'Mainnet' }, { publicKey: 'not a key', network: 'Mainnet' }, { publicKey: XPUB }, { publicKey: XPUB, network: 'Mainnet', accountIndex: 1.5 }]) {
      expect(mountRow(wallet).find('[data-test="btc-descriptor-row"]').exists()).toBe(false);
    }
  });
});
