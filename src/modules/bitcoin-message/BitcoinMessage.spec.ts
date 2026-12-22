// The Sign and verify screen: signs only with the wallet's own addresses through the worker,
// checks the password first, drops a late answer, and verifies in the page with wording that
// never calls a signature it cannot check invalid.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { MessageTypes } from '@/models/MessageTypes';

// bitcoinjs-lib is externalized to Node by Vitest and checks its arguments against Node's
// Buffer, while the sources get the polyfill: hand the sources Node's Buffer too.
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
const store = vi.hoisted(() => ({ wallet: null as Record<string, unknown> | null }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  const state = reactive({ loggedWallet: null as Record<string, unknown> | null });
  store.wallet = null;
  return { walletStore: state };
});
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({
  default: {
    props: ['disabled', 'loading', 'tier'],
    emits: ['click'],
    setup(props: { disabled?: boolean }, { slots, emit }: { slots: Vue.Slots; emit: (event: string) => void }) {
      return () => Vue.h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots['default']?.());
    },
  },
}));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({
  default: {
    props: ['modelValue', 'errorMessages'],
    emits: ['update:modelValue', 'enter'],
    setup(props: { modelValue: string; errorMessages?: string }, { emit }: { emit: (e: string, v?: unknown) => void }) {
      return () => Vue.h('label', [
        Vue.h('input', { 'data-test': 'password', value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value) }),
        props.errorMessages ? Vue.h('span', { 'data-test': 'password-error' }, props.errorMessages) : null,
      ]);
    },
  },
}));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({
  default: {
    emits: ['prf-output', 'success', 'error'],
    setup(_p: unknown, { emit }: { emit: (e: string, v?: unknown) => void }) {
      return () => Vue.h('button', {
        'data-test': 'passkey',
        onClick: () => { emit('prf-output', new Uint8Array([7, 7, 7])); emit('success', new Uint8Array([1])); },
      }, 'passkey');
    },
  },
}));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinMessage from './BitcoinMessage.vue';
import { Messaging } from '@/chrome/messaging';
import { walletStore } from '@/stores/walletStore';
import { deriveBitcoinAccountXpub } from '@/chains/bitcoin/bitcoinKeyManager';
import { signingAddresses, verdictView } from './bitcoinMessageView';

const send = vi.mocked(Messaging.sendToBackgroundFromOptions);
// Fixed test vector, never used to hold funds.
const PHRASE = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const XPUB = deriveBitcoinAccountXpub(PHRASE, 'Testnet', 'segwit');
const ADDRESSES = signingAddresses(XPUB, 'segwit', 'Testnet');

let wrapper: VueWrapper;

const modelStub = (tag: 'input' | 'textarea') => Vue.defineComponent({
  inheritAttrs: false,
  props: { modelValue: { type: String, default: '' }, errorMessages: { type: String, default: undefined } },
  emits: ['update:modelValue'],
  setup(props, { emit, attrs }) {
    return () => Vue.h('div', [
      Vue.h(tag, { 'data-test': attrs['data-test'], value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value) }),
      props.errorMessages ? Vue.h('span', props.errorMessages) : null,
    ]);
  },
});

function mountPage(wallet: Record<string, unknown>) {
  (walletStore as unknown as { loggedWallet: unknown }).loggedWallet = wallet;
  wrapper = mount(BitcoinMessage, {
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string, p?: { format?: string }) => (p?.format ? `${key}:${p.format}` : key) }) },
      stubs: {
        'v-icon': true,
        'v-select': Vue.defineComponent({
          inheritAttrs: false,
          props: { modelValue: { type: String, default: '' }, items: { type: Array as Vue.PropType<{ value: string; title: string }[]>, default: () => [] } },
          emits: ['update:modelValue'],
          setup(props, { emit }) {
            return () => Vue.h('select', { 'data-test': 'sign-address', value: props.modelValue, onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value) },
              props.items.map(i => Vue.h('option', { value: i.value }, i.title)));
          },
        }),
        'v-text-field': modelStub('input'),
        'v-textarea': modelStub('textarea'),
        'v-btn-toggle': {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          setup(_p: unknown, { slots, emit }: { slots: Vue.Slots; emit: (e: string, v: string) => void }) {
            return () => Vue.h('div', { onClick: (e: Event) => emit('update:modelValue', (e.target as HTMLElement).dataset['value'] ?? '') }, slots['default']?.());
          },
        },
        'v-btn': Vue.defineComponent({
          props: { value: { type: String, default: '' } },
          setup(props, { slots }) {
            return () => Vue.h('button', { 'data-value': props.value }, slots['default']?.());
          },
        }),
      },
    },
  });
}

const softwareWallet = (extra: Record<string, unknown> = {}) => ({
  id: 1, chain: 'Bitcoin', network: 'Testnet', type: 'Normal', addressType: 'segwit', publicKey: XPUB, encryptionMethod: 'password', ...extra,
});

async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await Vue.nextTick();
}

beforeEach(() => { send.mockReset(); });
afterEach(() => wrapper?.unmount());

describe('signingAddresses', () => {
  it('lists receive addresses, then change, the first receive address first', () => {
    expect(ADDRESSES).toHaveLength(40);
    expect(ADDRESSES[0]).toMatchObject({ chain: 0, index: 0 });
    expect(ADDRESSES[20]).toMatchObject({ chain: 1, index: 0 });
  });
});

describe('verdictView', () => {
  it('never words a signature it cannot check as invalid', () => {
    expect(verdictView({ status: 'unsupported', reason: 'full' })).toEqual({ key: 'bitcoinMessage.verdict.unsupportedFull', tone: 'neutral' });
    expect(verdictView({ status: 'unsupported', reason: 'script' }).tone).toBe('neutral');
    expect(verdictView({ status: 'invalid', reason: 'signature' }).tone).toBe('error');
  });
});

describe('Sign', () => {
  it('signs with the chosen address after checking the password', async () => {
    send.mockImplementation(async (request) => ((request as { method?: string } | undefined)?.method === MessageTypes.VERIFY_SPENDING_PASSWORD
      ? { data: { success: true } }
      : { data: { success: true, result: { signature: 'SIG', format: 'bip322-simple' } } }) as never);
    mountPage(softwareWallet());
    await wrapper.find('[data-test="sign-address"]').setValue(ADDRESSES[21].address);
    await wrapper.find('[data-test="sign-message"]').setValue('hello');
    await wrapper.find('[data-test="password"]').setValue('pw');
    await wrapper.find('[data-test="sign-submit"]').trigger('click');
    await settle();

    expect(send).toHaveBeenLastCalledWith({
      method: MessageTypes.BITCOIN_SIGN_MESSAGE,
      data: { address: ADDRESSES[21].address, message: 'hello', password: 'pw' },
    });
    expect(wrapper.find('[data-test="signature"]').text()).toBe('SIG');
    expect(wrapper.find('[data-test="sign-result"]').text()).toContain('BIP-322');
  });

  it('says the password is wrong and asks for no signature', async () => {
    send.mockResolvedValue({ data: { success: false } } as never);
    mountPage(softwareWallet());
    await wrapper.find('[data-test="sign-message"]').setValue('hello');
    await wrapper.find('[data-test="password"]').setValue('bad');
    await wrapper.find('[data-test="sign-submit"]').trigger('click');
    await settle();

    expect(send).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="password-error"]').text()).toBe('errors.wrongPassword');
  });

  it('drops a signature that arrives after the message changed', async () => {
    let answer!: (v: unknown) => void;
    send.mockImplementation(async (request) => ((request as { method?: string } | undefined)?.method === MessageTypes.VERIFY_SPENDING_PASSWORD
      ? { data: { success: true } }
      : new Promise(r => { answer = r; })) as never);
    mountPage(softwareWallet());
    await wrapper.find('[data-test="sign-message"]').setValue('hello');
    await wrapper.find('[data-test="password"]').setValue('pw');
    await wrapper.find('[data-test="sign-submit"]').trigger('click');
    await settle();
    await wrapper.find('[data-test="sign-message"]').setValue('hello again');
    answer({ data: { success: true, result: { signature: 'LATE', format: 'bip322-simple' } } });
    await settle();

    expect(wrapper.find('[data-test="sign-result"]').exists()).toBe(false);
  });

  it('signs with the PassKey output and no password', async () => {
    send.mockResolvedValue({ data: { success: true, result: { signature: 'SIG', format: 'bip137' } } } as never);
    mountPage(softwareWallet({ encryptionMethod: 'prf' }));
    await wrapper.find('[data-test="sign-message"]').setValue('hello');
    await wrapper.find('[data-test="passkey"]').trigger('click');
    await settle();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ method: MessageTypes.BITCOIN_SIGN_MESSAGE, data: { privateKeyBytes: [7, 7, 7] } });
    expect(wrapper.find('[data-test="sign-result"]').text()).toContain('BIP-137');
  });

  it('offers no signing to a hardware wallet', () => {
    mountPage(softwareWallet({ type: 'Ledger' }));
    expect(wrapper.find('[data-test="sign-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sign-submit"]').exists()).toBe(false);
  });
});

describe('Verify', () => {
  it('checks a signature in the page, with no message to the worker', async () => {
    const { signBitcoinMessage } = await import('@/chains/bitcoin/bitcoinMessage');
    const { deriveBitcoinRootKey } = await import('@/chains/bitcoin/bitcoinKeyManager');
    const node = deriveBitcoinRootKey(PHRASE).derive(`m/84'/1'/0'/0/0`);
    const sig = signBitcoinMessage('proof', { privateKey: node.privateKey!, publicKey: node.publicKey! }, 'segwit');
    mountPage(softwareWallet({ type: 'Ledger' }));
    await wrapper.find('[data-value="verify"]').trigger('click');
    await wrapper.find('[data-test="verify-address"]').setValue(ADDRESSES[0].address);
    await wrapper.find('[data-test="verify-message"]').setValue('proof');
    await wrapper.find('[data-test="verify-signature"]').setValue(sig);
    await wrapper.find('[data-test="verify-submit"]').trigger('click');
    await settle();

    expect(wrapper.find('[data-test="verdict"]').text()).toContain('bitcoinMessage.verdict.valid:BIP-322');
    expect(send).not.toHaveBeenCalled();

    await wrapper.find('[data-test="verify-message"]').setValue('proof!');
    expect(wrapper.find('[data-test="verdict"]').exists()).toBe(false);
    await wrapper.find('[data-test="verify-submit"]').trigger('click');
    await settle();
    expect(wrapper.find('[data-test="verdict"]').text()).toContain('bitcoinMessage.verdict.invalid');
  });
});
