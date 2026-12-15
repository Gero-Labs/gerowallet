// The tax proof's signing, per wallet type: the stake key signs the backend's nonce for the
// account's stake address (never another address or payload), through the extension-only
// SIGN_DATA for software wallets and the device for hardware ones (Trezor asked for the reward
// address header); a wrong password spends no nonce; a device that says no is `declined`, one
// that fails is `failed`. Devices themselves are exercised against real hardware, not here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { WalletType } from '@/models/types';
import { MessageTypes } from '@/models/MessageTypes';
import type { TaxTransport, TaxTransportRequest, TaxTransportResponse } from './taxClient';

const form = vi.hoisted(() => ({ validate: vi.fn(async () => ({ valid: true, errors: [] })) }));
const stubs = vi.hoisted(() => ({
  BaseDialog: {
    name: 'BaseDialogStub',
    props: ['isOpen'],
    render(this: { isOpen: boolean; $slots: Vue.Slots }) {
      return Vue.h('div', { 'data-open': String(this.isOpen) }, [this.$slots['default']?.(), this.$slots['actions']?.()]);
    },
  },
  PasswordField: {
    name: 'PasswordFieldStub',
    props: ['modelValue'],
    render(this: { modelValue: string; $emit: (event: string, value: string) => void }) {
      return Vue.h('input', { 'data-testid': 'password', value: this.modelValue, onInput: (event: Event) => this.$emit('update:modelValue', (event.target as HTMLInputElement).value) });
    },
    methods: { showError() { /* the real field renders a tooltip */ } },
  },
  PassKeyButton: { name: 'PassKeyButtonStub', render() { return Vue.h('button', { 'data-testid': 'passkey' }); } },
  Toggle: { name: 'ToggleStub', render() { return Vue.h('div'); } },
  Keystone: { name: 'KeystoneStub', props: ['isOpen', 'keystoneType', 'keystoneCbor', 'urTypes'], render() { return Vue.h('div', { 'data-testid': 'keystone' }); } },
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: stubs.BaseDialog }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: stubs.Keystone }));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({ default: stubs.PasswordField }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: stubs.PassKeyButton }));
vi.mock('@/shared/components/ToggleSwitch.vue', () => ({ default: stubs.Toggle }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/chrome/serialization', () => ({ getStakeKey: vi.fn(() => ({ hex: () => 'ee'.repeat(32) })) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: null as unknown, keys: null as unknown, isLocked: false }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { state: { flags: {} } } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), end: vi.fn() } }));
vi.mock('@/shared/utils/ledger', () => ({ default: { signData: vi.fn(), createKnownAddressesFromKeys: vi.fn(() => []) } }));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: vi.fn() }));
vi.mock('@/shared/utils/keystone', () => ({
  createKeystoneDataSignRequest: vi.fn(() => ({ ur: { type: 'cardano-sign-data-request', cbor: Buffer.from('a1', 'hex') }, builder: {}, addressBytes: new Uint8Array(29), requestId: 'r1' })),
  parseDataSignature: vi.fn(() => ({ signature: '84a1', key: 'a401' })),
}));
vi.mock('@/utils/networks', () => ({ default: { resolveNetwork: vi.fn(() => ({ networkId: 1 })) } }));
const $t = (key: string): string => key;
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: $t }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import TaxProofDialog from './TaxProofDialog.vue';
import { walletStore } from '@/stores/walletStore';
import { Messaging } from '@/chrome/messaging';
import ledger from '@/shared/utils/ledger';
import { parseDataSignature } from '@/shared/utils/keystone';
import snackbar from '@/plugins/snackbar';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { clearTaxGrants, heldGrant, taxProofPayload } from './taxGrants';
import { accountStake } from './__fixtures__/taxFixtures';

const ME = accountStake('11');
const NONCE = 'ab'.repeat(32);
const GRANT = 'cd'.repeat(32);
const PAYLOAD = taxProofPayload(ME, NONCE);
const KEYS = {
  payment: [], change: [], script: [], drep105: [], drep129: [], ccCold: [], ccHot: [],
  stake: [{ address: ME, cred: '11'.repeat(28), path: "m/1852'/1815'/0'/2/0" }],
};

let wrapper: VueWrapper;
let requests: TaxTransportRequest[];
const send = vi.mocked(Messaging.sendToBackgroundFromOptions);

function transport(): TaxTransport {
  const answers: TaxTransportResponse[] = [
    { status: 200, headers: {}, data: { nonce: NONCE, ttlSeconds: 120 } },
    { status: 200, headers: {}, data: { stakeAddress: ME, grant: GRANT, expiresInSeconds: 3600 } },
  ];
  return async request => {
    requests.push(request);
    const next = answers.shift();
    if (!next) throw new Error('no answer');
    return next;
  };
}

function mountDialog(wallet: Record<string, unknown>) {
  walletStore.loggedWallet = { id: 1, chain: 'Cardano', network: 'Mainnet', publicKey: 'xpub', xfp: 'f00d', ...wallet };
  wrapper = mount(TaxProofDialog, {
    props: { isOpen: true, stakeAddress: ME, transport: transport() },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t }) },
      stubs: {
        'v-form': {
          template: '<form><slot /></form>',
          mounted() { this.$emit('update:modelValue', true); },
          updated() { this.$emit('update:modelValue', true); },
          methods: { validate: form.validate, resetValidation: vi.fn() },
        },
        'v-card-text': { template: '<div><slot /></div>' },
        'v-card-actions': { template: '<div><slot /></div>' },
        'v-alert': { template: '<div><slot /></div>' },
        'v-btn': { inheritAttrs: false, template: '<button v-bind="$attrs"><slot /></button>' },
      },
    },
  });
  return wrapper;
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await wrapper.vm.$nextTick();
}

async function confirm() {
  await wrapper.find('[data-test="tax-proof-confirm"]').trigger('click');
  await flush();
}

const outcomes = () => (wrapper.emitted('done') ?? []).map(e => e[0]);

describe('TaxProofDialog', () => {
  beforeEach(() => {
    requests = [];
    clearTaxGrants();
    form.validate.mockReset().mockResolvedValue({ valid: true, errors: [] });
    walletStore.isLocked = false;
    walletStore.keys = KEYS;
  });
  afterEach(() => {
    wrapper?.unmount();
    send.mockReset();
    vi.clearAllMocks();
    clearTaxGrants();
  });

  it('password: checks the password, then the stake key signs the nonce through SIGN_DATA', async () => {
    send
      .mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { signature: '84a1', key: 'a401' } });
    mountDialog({ type: WalletType.Normal });
    await wrapper.find('[data-testid="password"]').setValue('hunter2');
    await confirm();
    expect(send.mock.calls[0][0]).toEqual({ method: MessageTypes.VERIFY_SPENDING_PASSWORD, data: { password: 'hunter2' } });
    expect(send.mock.calls[1][0]).toEqual({ method: MessageTypes.SIGN_DATA, data: { address: ME, payload: PAYLOAD, password: 'hunter2', isUsb: false } });
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
    expect(heldGrant(ME)).toBe(GRANT);
  });

  it('password: a wrong one asks the backend nothing and signs nothing', async () => {
    send.mockResolvedValueOnce({ data: { success: false } });
    mountDialog({ type: WalletType.Normal });
    await wrapper.find('[data-testid="password"]').setValue('nope');
    await confirm();
    expect(send).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(0);
    expect(outcomes()).toEqual([]);
  });

  it('Google (MPC): the unlocked session signs, with no password', async () => {
    send.mockResolvedValueOnce({ data: { signature: '84a1', key: 'a401' } });
    mountDialog({ type: WalletType.Google, encryptionMethod: 'mpc' });
    await confirm();
    expect(send.mock.calls[0][0]).toEqual({ method: MessageTypes.SIGN_DATA, data: { address: ME, payload: PAYLOAD, password: '', isUsb: false } });
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
  });

  it('PassKey: signs with the bytes the button hands over, then wipes them', async () => {
    send.mockResolvedValueOnce({ data: { signature: '84a1', key: 'a401' } });
    mountDialog({ type: WalletType.Normal, encryptionMethod: 'prf' });
    const button = wrapper.findComponent(stubs.PassKeyButton);
    const bytes = new Uint8Array([1, 2, 3]);
    button.vm.$emit('click');
    button.vm.$emit('success', bytes);
    await flush();
    expect(send.mock.calls[0][0]).toEqual({ method: MessageTypes.SIGN_DATA, data: { address: ME, payload: PAYLOAD, password: '', isUsb: false, privateKeyBytes: [1, 2, 3] } });
    expect([...bytes]).toEqual([0, 0, 0]);
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
  });

  it('Ledger: the device signs the reward address; a refusal on it is declined, an error is failed', async () => {
    vi.mocked(ledger.signData).mockResolvedValueOnce({ signatureHex: '84a1', signingPublicKeyHex: 'a401', addressFieldHex: '' });
    mountDialog({ type: WalletType.Ledger });
    await confirm();
    expect(vi.mocked(ledger.signData).mock.calls[0].slice(0, 2)).toEqual([ME, PAYLOAD]);
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
    wrapper.unmount();

    requests = [];
    vi.mocked(ledger.signData).mockRejectedValueOnce(new Error('Action rejected by user'));
    mountDialog({ type: WalletType.Ledger });
    await confirm();
    expect(outcomes()).toEqual([{ kind: 'declined' }]);
    expect(requests.map(r => r.path)).toEqual(['/auth/challenge']);
    wrapper.unmount();

    vi.mocked(ledger.signData).mockRejectedValueOnce(new Error('Ledger app closed'));
    mountDialog({ type: WalletType.Ledger });
    await confirm();
    expect(outcomes()).toEqual([{ kind: 'failed' }]);
    expect(snackbar.setError).toHaveBeenCalledWith('Ledger app closed');
  });

  it('Trezor: asks the device for the reward address header', async () => {
    send.mockResolvedValueOnce({ data: { success: true, signatureData: { signatureHex: '84a1', signingPublicKeyHex: 'a401' } } });
    mountDialog({ type: WalletType.Trezor });
    await confirm();
    expect(send.mock.calls[0][0]).toEqual({ method: MessageTypes.TREZOR, data: { method: 'signData', address: ME, payload: PAYLOAD, rewardAddressHeader: true } });
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
  });

  it('Keystone: shows the request as a QR and takes the signature back from a scan; closing it is declined', async () => {
    mountDialog({ type: WalletType.Keystone });
    await confirm();
    const keystone = wrapper.findComponent(stubs.Keystone);
    expect(keystone.props('urTypes')).toEqual(['cardano-sign-data-signature']);
    keystone.vm.$emit('scan', { type: 'cardano-sign-data-signature', cbor: 'aa' });
    await flush();
    expect(parseDataSignature).toHaveBeenCalled();
    expect(outcomes()).toEqual([{ kind: 'granted' }]);
    wrapper.unmount();

    requests = [];
    mountDialog({ type: WalletType.Keystone });
    await confirm();
    wrapper.findComponent(stubs.Keystone).vm.$emit('close');
    await flush();
    expect(outcomes()).toEqual([{ kind: 'declined' }]);
    expect(requests.map(r => r.path)).toEqual(['/auth/challenge']);
  });
});
