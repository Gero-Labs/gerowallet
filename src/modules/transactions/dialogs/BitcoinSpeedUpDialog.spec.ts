import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { send, tiers, success, failure, deviceSign } = vi.hoisted(() => ({
  send: vi.fn(), success: vi.fn(), failure: vi.fn(), deviceSign: vi.fn(),
  tiers: { value: { fast: 9, medium: 5, slow: 1, fallback: false } },
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: send } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: success, setError: failure } }));
vi.mock('@/chains/bitcoin/bitcoinFeeEstimator', () => ({ getBitcoinFeeEstimatorFor: () => ({ getFeeTiers: async () => tiers.value }) }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: { chain: 'Bitcoin', network: 'Testnet', type: 'Normal' } }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ btcUsd: { lastPrice: 100_000 } }) }));
vi.mock('@/modules/transactions/composables/useBitcoinDeviceSign', () => ({
  DeviceSignCancelled: class extends Error {},
  useBitcoinDeviceSign: () => ({
    sign: deviceSign, keystone: Vue.reactive({ open: false, type: '', cbor: '' }),
    onKeystoneScan: vi.fn(), onKeystoneError: vi.fn(), cancelKeystone: vi.fn(),
  }),
}));
const translate = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: translate, tc: translate }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { template: '<div />' } }));

import BitcoinSpeedUpDialog from './BitcoinSpeedUpDialog.vue';
import { DeviceSignCancelled } from '@/modules/transactions/composables/useBitcoinDeviceSign';
import { walletStore } from '@/stores/walletStore';

const TXID = 'ab'.repeat(32);
const NEW = 'cd'.repeat(32);
const quote = (options: unknown[]) => ({ data: { success: true, result: { originalFee: 141, minimumRate: 2, options } } });
const QUOTE = quote([{ feeRate: 2, fee: 282, addedCoin: false }, { feeRate: 9, fee: 1269, addedCoin: true }, { feeRate: 5, fee: 705, addedCoin: false }]);
let answers: Record<string, unknown>;

async function open() {
  const wrapper = mount(BitcoinSpeedUpDialog, {
    props: { modelValue: true, txid: TXID },
    global: {
      config: { globalProperties: mockGlobalProperties({ $t: translate }) },
      stubs: {
        BaseDialog: { template: '<div><slot /></div>' },
        GButton: { props: ['disabled'], emits: ['click'], template: '<button class="act" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>' },
        ToggleSwitch: true,
        'v-text-field': { props: ['modelValue'], emits: ['update:modelValue'], template: '<input class="pw" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)">' },
      },
    },
  });
  await flushPromises();
  return wrapper;
}
const sentTo = (method: string) => send.mock.calls.map(([m]) => m).filter((m) => m.method === method).map((m) => m.data);

beforeEach(() => {
  send.mockReset();
  success.mockReset();
  failure.mockReset();
  deviceSign.mockReset();
  tiers.value = { fast: 9, medium: 5, slow: 1, fallback: false };
  (walletStore.loggedWallet as unknown as { type: string }).type = 'Normal';
  answers = { BITCOIN_SPEED_UP_QUOTE: QUOTE, BITCOIN_SPEED_UP: { data: { success: true, result: { txId: NEW } } } };
  send.mockImplementation(async ({ method }: { method: string }) => answers[method]);
});

describe('Bitcoin speed up dialog', () => {
  it('offers the speeds above the original fee and shows both fees and the difference', async () => {
    const wrapper = await open();
    const rates = wrapper.findAll('.speed-up__rate');
    expect(rates.map((r) => r.find('.speed-up__rate-name').text())).toEqual(['send.fast', 'send.medium']);
    const rows = wrapper.findAll('.speed-up__row dd').map((d) => d.text());
    expect(rows[0]).toContain('"141"');
    expect(rows[1]).toContain('"1,269"');
    expect(rows[2]).toContain('"1,128"');
    expect(wrapper.find('[data-test="added-coin"]').exists()).toBe(true);
    await rates[1].trigger('click');
    expect(wrapper.find('[data-test="added-coin"]').exists()).toBe(false);
  });

  it('offers the lowest valid fee, labelled so, when no speed beats the original', async () => {
    tiers.value = { fast: 1, medium: 1, slow: 1, fallback: false };
    answers['BITCOIN_SPEED_UP_QUOTE'] = quote([{ feeRate: 2, fee: 282, addedCoin: false }]);
    const wrapper = await open();
    expect(wrapper.findAll('.speed-up__rate-name').map((r) => r.text())).toEqual(['bitcoin.speedUp.minimum']);
  });

  it('sends the rate and the fee it showed, then reports it in the snackbar and closes', async () => {
    const wrapper = await open();
    expect(wrapper.find('.act').attributes('disabled')).toBeDefined();
    await wrapper.find('.pw').setValue('secret');
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(sentTo('BITCOIN_SPEED_UP')).toEqual([{ txid: TXID, feeRate: 9, fee: 1269, password: 'secret' }]);
    expect(wrapper.emitted('replaced')).toEqual([[NEW]]);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(success).toHaveBeenCalledWith(`bitcoin.speedUp.sent:{"txId":"${NEW}"}`);
  });

  it('shows the new fee when it changed, and never the worker\'s own words', async () => {
    const wrapper = await open();
    answers['BITCOIN_SPEED_UP'] = { data: { success: false, error: 'FEE_CHANGED' } };
    await wrapper.find('.pw').setValue('secret');
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(sentTo('BITCOIN_SPEED_UP_QUOTE')).toHaveLength(2);
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(failure).toHaveBeenLastCalledWith('bitcoin.speedUp.errorFeeChanged');

    answers['BITCOIN_SPEED_UP'] = { data: { success: false, error: 'sendrawtransaction RPC error -26' } };
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(failure).toHaveBeenLastCalledWith('bitcoin.speedUp.errorFailed');
  });

  it('says why no fee can be paid, not to check the new one, when the coins changed that much', async () => {
    const wrapper = await open();
    answers['BITCOIN_SPEED_UP'] = { data: { success: false, error: 'FEE_CHANGED' } };
    answers['BITCOIN_SPEED_UP_QUOTE'] = quote([{ feeRate: 2, error: 'NOT_ENOUGH' }, { feeRate: 9, error: 'NOT_ENOUGH' }]);
    await wrapper.find('.pw').setValue('secret');
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(failure.mock.calls).toEqual([['bitcoin.speedUp.errorNotEnough']]);
  });

  it('offers the lowest valid fee as well when no speed can be paid', async () => {
    answers['BITCOIN_SPEED_UP_QUOTE'] = quote([{ feeRate: 2, fee: 282, addedCoin: false }, { feeRate: 9, error: 'NOT_ENOUGH' }, { feeRate: 5, error: 'NOT_ENOUGH' }]);
    const wrapper = await open();
    expect(wrapper.findAll('.speed-up__rate').map((r) => r.attributes('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(failure).not.toHaveBeenCalled();
  });

  it('shows its own text for a device failure, and nothing when the user cancelled', async () => {
    (walletStore.loggedWallet as unknown as { type: string }).type = 'Trezor';
    answers['BITCOIN_PREPARE_SPEED_UP'] = { data: { success: true, result: { psbtHex: 'aa' } } };
    const wrapper = await open();
    deviceSign.mockRejectedValueOnce(new Error('Popup closed'));
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(failure).toHaveBeenLastCalledWith('bitcoin.speedUp.errorDevice');
    deviceSign.mockRejectedValueOnce(new DeviceSignCancelled());
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(failure).toHaveBeenCalledTimes(1);
  });

  it('says why when no fee can be paid, and offers a retry when the check failed', async () => {
    answers['BITCOIN_SPEED_UP_QUOTE'] = quote([{ feeRate: 2, error: 'NOT_ENOUGH' }, { feeRate: 9, error: 'NOT_ENOUGH' }]);
    let wrapper = await open();
    expect(failure).toHaveBeenLastCalledWith('bitcoin.speedUp.errorNotEnough');
    expect(wrapper.find('.act').attributes('disabled')).toBeDefined();
    answers['BITCOIN_SPEED_UP_QUOTE'] = { data: { success: false, error: 'CHECK_FAILED' } };
    wrapper = await open();
    expect(failure).toHaveBeenLastCalledWith('bitcoin.speedUp.errorCheckFailed');
    expect(wrapper.find('.act').text()).toBe('common.retry');
  });

  it('has a hardware wallet sign the prepared transaction and submits that', async () => {
    (walletStore.loggedWallet as unknown as { type: string }).type = 'Ledger';
    answers['BITCOIN_PREPARE_SPEED_UP'] = { data: { success: true, result: { psbtHex: 'aa' } } };
    answers['BITCOIN_SUBMIT_SEND'] = { data: { success: true, txId: NEW } };
    deviceSign.mockResolvedValue('bb');
    const wrapper = await open();
    expect(wrapper.find('.pw').exists()).toBe(false);
    await wrapper.find('.act').trigger('click');
    await flushPromises();
    expect(deviceSign).toHaveBeenCalledWith(expect.anything(), 'aa', false);
    expect(sentTo('BITCOIN_SUBMIT_SEND')).toEqual([{ signedPsbt: 'bb' }]);
    expect(wrapper.emitted('replaced')).toEqual([[NEW]]);
  });
});
