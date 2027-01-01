// Send on a Bitcoin wallet in the side panel: the dashboard's own form in a sheet. Before it, the
// panel opened the Cardano form, which reads the ADA balance. What differs in the panel is pinned here.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { MessageTypes } from '@/models/MessageTypes';

vi.mock('@/chains/bitcoin/bitcoinFeeEstimator', () => ({
  getBitcoinFeeEstimatorFor: () => ({ getFeeTiers: () => Promise.resolve({ fast: 42, medium: 17, slow: 3 }) }),
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return {
    walletStore: reactive({
      loggedWallet: {} as Record<string, unknown>,
      utxos: [{ txHash: 'aa'.repeat(32), outputIndex: 0, value: 1_000_000n, confirmed: true }] as unknown[],
      contacts: {},
    }),
  };
});
const flags = vi.hoisted(() => ({ maintenance: false }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isBitcoinPayjoinEnabled: () => false, isBitcoinUnderMaintenance: () => flags.maintenance } }));
vi.mock('@/stores/priceStore', () => ({ priceStore: { btcUsd: null } }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (value: number) => value, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({ validateBitcoinAddress: (address: string) => address.startsWith('bc1') }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const requestRawPrf = vi.hoisted(() => vi.fn());
const cancelPopups = vi.hoisted(() => vi.fn());
vi.mock('@/shared/composables/useRawPrfPopup', () => ({ useRawPrfPopup: () => ({ requestRawPrf, cancelPopups }) }));
const evaluateWalletPrf = vi.hoisted(() => vi.fn());
vi.mock('@/shared/utils/passkeyPrf', () => ({ evaluateWalletPrf }));
vi.mock('@/sidepanel/components/KeystoneSignSheet.vue', () => ({ default: { name: 'KeystoneSignSheet', props: ['isOpen', 'urTypes'], template: '<div />' } }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { name: 'KeystoneSignDialog', template: '<div />' } }));
vi.mock('../BottomSheet.vue', () => ({
  default: { name: 'BottomSheet', props: ['modelValue', 'title', 'persistent', 'closeDisabled'], emits: ['update:modelValue'], template: '<div v-if="modelValue"><slot /></div>' },
}));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({
  default: { name: 'GButton', props: ['disabled', 'loading', 'tier'], emits: ['click'], template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>' },
}));

import BitcoinSendSheet from './BitcoinSendSheet.vue';
import { Messaging } from '@/chrome/messaging';
import { walletStore } from '@/stores/walletStore';

const send = vi.mocked(Messaging.sendToBackgroundFromOptions);
let wrapper: VueWrapper;
const slot = { setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', slots['default']?.()) };

async function open(wallet: Record<string, unknown>) {
  walletStore.loggedWallet = { id: 1, chain: 'Bitcoin', network: 'Mainnet', type: 'Normal', encryptionMethod: 'password', ...wallet } as never;
  wrapper = mount(BitcoinSendSheet, {
    props: { modelValue: true },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-icon': true, 'v-btn': true, 'v-menu': true, 'v-progress-circular': true, 'v-card-text': slot, 'v-card-actions': slot, transition: false },
    },
  });
  await flushPromises();
}

const button = (label: string) => wrapper.findAll('button').find((b) => b.text().includes(label))!;
async function toReview() {
  const [address, amount] = wrapper.findAll('input');
  await address.setValue('bc1qrecipient');
  await amount.setValue('0.001');
  await flushPromises();
  await button('common.continue').trigger('click');
  await flushPromises();
  await vi.waitFor(() => expect(wrapper.find('.btc-summary').exists()).toBe(true));
  await button('common.continue').trigger('click');
  await vi.waitFor(() => expect(wrapper.find('.btc-review').exists()).toBe(true));
}

beforeEach(() => { send.mockReset(); requestRawPrf.mockReset(); cancelPopups.mockReset(); evaluateWalletPrf.mockReset(); });
afterEach(() => { wrapper.unmount(); });

describe('Send Bitcoin in the side panel', () => {
  it("shows the wallet's bitcoin and sends it through the Bitcoin handler", async () => {
    send.mockResolvedValue({ data: { success: true, txId: 'ab'.repeat(32) } } as never);
    await open({});
    expect(wrapper.text()).toContain('0.01');
    await toReview();
    await wrapper.get('input[type="password"]').setValue('secret');
    await wrapper.get('[role="slider"]').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(send).toHaveBeenCalledWith({
      method: MessageTypes.SEND_BITCOIN,
      data: { recipientAddress: 'bc1qrecipient', amount: 100_000, feeRate: 17, password: 'secret' },
    });
    await vi.waitFor(() => expect(wrapper.emitted('update:modelValue')).toEqual([[false]]), { timeout: 2000 });
  });

  it('asks for the PassKey in its popup: WebAuthn does not work in the panel itself', async () => {
    requestRawPrf.mockResolvedValue(new Uint8Array([1, 2, 3]));
    send.mockResolvedValue({ data: { success: true, txId: 'ab'.repeat(32) } } as never);
    await open({ encryptionMethod: 'prf', webAuthnCredentialId: 'cred' });
    await toReview();
    await button('security.authenticateWithPassKey').trigger('click');
    await flushPromises();
    expect(evaluateWalletPrf).not.toHaveBeenCalled();
    await wrapper.get('[role="slider"]').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(send.mock.calls[0][0]).toMatchObject({ data: { privateKeyBytes: [1, 2, 3] } });
  });

  it('cannot be closed while the PassKey popup is open, and drops the popup when it goes away', async () => {
    requestRawPrf.mockReturnValue(new Promise(() => {}));
    await open({ encryptionMethod: 'prf', webAuthnCredentialId: 'cred' });
    await toReview();
    await button('security.authenticateWithPassKey').trigger('click');
    await flushPromises();
    const sheet = wrapper.getComponent({ name: 'BottomSheet' });
    expect(sheet.props('closeDisabled')).toBe(true);
    sheet.vm.$emit('update:modelValue', false);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    // Another wallet, or a lock: the parent closes it
    const current = requestRawPrf.mock.calls[0][0] as () => boolean;
    expect(current()).toBe(true);
    await wrapper.setProps({ modelValue: false });
    expect(cancelPopups).toHaveBeenCalled();
    expect(current()).toBe(false);
  });

  it('offers a Ledger USB only: Bluetooth pairing needs a window of its own', async () => {
    await open({ type: 'Ledger', btSupported: true });
    await toReview();
    expect(wrapper.findComponent({ name: 'ToggleSwitch' }).exists()).toBe(false);
    expect(wrapper.text()).toContain('send.hardwareWalletInstructions');
  });

  it("reads a Keystone's answer in the panel's own sheet", async () => {
    await open({ type: 'Keystone' });
    expect(wrapper.getComponent({ name: 'KeystoneSignSheet' }).props('urTypes')).toEqual(['crypto-psbt']);
    expect(wrapper.findComponent({ name: 'KeystoneSignDialog' }).exists()).toBe(false);
  });
});
