// The BIP-329 label export row: built in the page from the logged account and its
// contacts, written to a file on the device, hidden when the account key does not read.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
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

const addMissingContacts = vi.hoisted(() => vi.fn());
vi.mock('@/db/wallet-db', () => ({ addMissingContacts }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinLabelsRow from './BitcoinLabelsRow.vue';
import { deriveBitcoinAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';

// BIP-84 test phrase, never used to hold funds; master fingerprint 73c5da0a.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const XPUB = deriveBitcoinAccountXpub(PHRASE, 'Mainnet', 'segwit');
const ADDR = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const WALLET = { id: 7, name: 'Savings', publicKey: XPUB, network: 'Mainnet', addressType: 'segwit', accountIndex: 0, xfp: '73c5da0a', chain: 'BITCOIN', type: 'Mnemonic' };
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

afterEach(() => {
  vi.restoreAllMocks();
  addMissingContacts.mockReset();
});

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

  describe('import', () => {
    const BOB = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
    // The account's second receive address (BIP-84 vector m/84'/0'/0'/0/1)
    const OWN = 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g';
    const label = (ref: string, name: string) => JSON.stringify({ type: 'addr', ref, label: name });

    async function choose(text: string, contacts: Record<string, unknown> = CONTACTS) {
      const wrapper = mountRow(WALLET, contacts);
      await wrapper.find('[data-test="btc-labels-row"]').trigger('click');
      const field = wrapper.find<HTMLInputElement>('[data-test="btc-labels-import-file"]');
      Object.defineProperty(field.element, 'files', { configurable: true, value: [new File([text], 'labels.jsonl')] });
      await field.trigger('change');
      await flushPromises();
      return wrapper;
    }

    it('shows each new name with its whole address, and saves only when asked', async () => {
      const wrapper = await choose([label(BOB, 'Bob'), label(ADDR, 'Not Alice'), label(OWN, 'Salary')].join('\n'));
      const list = wrapper.find('[data-test="btc-labels-import-list"]');
      expect(list.text()).toContain('Bob');
      expect(list.text()).toContain(BOB);
      expect(list.text()).not.toContain('Salary');
      expect(addMissingContacts).not.toHaveBeenCalled();

      addMissingContacts.mockResolvedValue([{ name: 'Bob', address: BOB }]);
      await wrapper.find('[data-test="btc-labels-import-add"]').trigger('click');
      await flushPromises();
      expect(addMissingContacts).toHaveBeenCalledWith(7, [{ name: 'Bob', address: BOB }]);
      expect(wrapper.emitted('added')).toEqual([[7, [{ name: 'Bob', address: BOB }]]]);
      expect(wrapper.find('[data-test="btc-labels-import-done"]').exists()).toBe(true);
    });

    it('says why a file cannot be read, and when saving failed', async () => {
      const wrong = await choose('not a label file');
      expect(wrong.find('[data-test="btc-labels-import-error"]').text()).toContain('settings.labels.import.error.notLabels');

      const wrapper = await choose(label(BOB, 'Bob'));
      addMissingContacts.mockRejectedValue(new Error('db'));
      await wrapper.find('[data-test="btc-labels-import-add"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[data-test="btc-labels-import-error"]').text()).toContain('settings.labels.import.error.save');
      expect(wrapper.emitted('added')).toBeUndefined();
    });

    it('drops what was read when another wallet logs in', async () => {
      const wrapper = await choose(label(BOB, 'Bob'));
      await wrapper.setProps({ wallet: { ...WALLET, id: 8 } });
      await wrapper.find('[data-test="btc-labels-row"]').trigger('click');
      expect(wrapper.find('[data-test="btc-labels-import-list"]').exists()).toBe(false);
    });
  });
});
