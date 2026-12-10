// Issue 1440: the Send dialog runs in a page, where the worker's fee estimator and
// its API don't exist. It used to show and sign at its own 50/25/10 sat/vB. These
// pin that the fee step shows the network's rates and the transaction uses them,
// and that the built-in fallback is never used without saying so.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { MessageTypes } from '@/models/MessageTypes';
import type { BitcoinFeeEstimates } from '@/api/bitcoin-api';

const getFeeEstimates = vi.hoisted(() => vi.fn<() => Promise<BitcoinFeeEstimates>>());
const apiNetworks = vi.hoisted(() => [] as unknown[]);
vi.mock('@/api/bitcoin-api', () => ({
  BitcoinApi: class {
    getFeeEstimates = getFeeEstimates;
    constructor(wallet: { network: string }) { apiNetworks.push(wallet.network); }
  },
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return {
    walletStore: reactive({
      loggedWallet: { id: 1, chain: 'Bitcoin', network: 'Mainnet', type: 'Normal', encryptionMethod: 'password' },
      utxos: [{ txHash: 'aa'.repeat(32), outputIndex: 0, value: 1_000_000n, confirmed: true }] as unknown[],
    }),
  };
});
vi.mock('@/stores/priceStore', () => ({ priceStore: { btcUsd: null } }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (value: number) => value, getCurrencySymbol: () => '$' }),
}));
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({ validateBitcoinAddress: () => true }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
// `<script setup>` imports are not registered by name, so they are mocked as modules.
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({
  default: { name: 'BaseDialogStub', setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', slots['default']?.()) },
}));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({
  default: {
    name: 'GButtonStub',
    props: ['disabled', 'loading', 'tier'],
    emits: ['click'],
    setup(props: { disabled?: boolean }, { slots, emit }: { slots: Vue.Slots; emit: (event: string) => void }) {
      return () => Vue.h('button', { disabled: props.disabled, onClick: () => emit('click') }, slots['default']?.());
    },
  },
}));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import BitcoinSendDialog from './BitcoinSendDialog.vue';
import { Messaging } from '@/chrome/messaging';
import { walletStore } from '@/stores/walletStore';
import { getBitcoinFeeEstimatorFor } from '@/chains/bitcoin/bitcoinFeeEstimator';
import { calculateTxSize } from '@/chains/bitcoin/bitcoinCoinSelection';

const send = vi.mocked(Messaging.sendToBackgroundFromOptions);

// Esplora's rates as the e2e spec mocks them: next block 42, ~3 blocks 17, ~6 blocks 3, ~24 blocks 1.
const LIVE: BitcoinFeeEstimates = { fastestFee: 42, halfHourFee: 17, hourFee: 3, economyFee: 1, minimumFee: 1 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

let wrapper: VueWrapper;

function mountDialog(modelValue = false) {
  wrapper = mount(BitcoinSendDialog, {
    props: { modelValue },
    global: {
      config: {
        globalProperties: mockGlobalProperties({
          $t: (key: string, params?: { value?: unknown }) => (params?.value !== undefined ? `${key}:${params.value}` : key),
        }),
      },
      stubs: {
        'v-icon': true,
        'v-btn': true,
        'v-progress-circular': true,
        'v-card-text': { setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', slots['default']?.()) },
      },
    },
  });
}

async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  await Vue.nextTick();
}

const button = (label: string) => wrapper.findAll('button').find((b) => b.text().includes(label))!;
/** The final send of a software wallet: the slide control, confirmed with Enter. */
const slide = () => wrapper.get('[role="slider"]');
async function slideToSend() {
  await slide().trigger('keydown', { key: 'Enter' });
}

/** Opens the dialog and walks to the review step with the live rates. */
async function openReview() {
  getFeeEstimates.mockResolvedValue(LIVE);
  mountDialog();
  await openWithRecipient();
  await button('common.continue').trigger('click');
  await settle();
  await button('common.continue').trigger('click');
  await settle();
}

/** Opens the dialog and fills a valid recipient and amount, on step 1. */
async function openWithRecipient() {
  await wrapper.setProps({ modelValue: true });
  await wrapper.find('input.g-mono').setValue('bc1qrecipient');
  await wrapper.find('input[type="number"]').setValue('0.001');
  await settle();
}

beforeEach(async () => {
  getFeeEstimates.mockReset();
  apiNetworks.length = 0;
  send.mockReset();
  getBitcoinFeeEstimatorFor('Mainnet').clearCache();
});

afterEach(() => {
  wrapper?.unmount();
});

describe('BitcoinSendDialog fee rates (issue 1440)', () => {
  it('shows the network fee rates and signs at the chosen one', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();

    const text = wrapper.text();
    expect(text).toContain('bitcoin.feeRateValue:42');
    expect(text).toContain('bitcoin.feeRateValue:17');
    expect(text).toContain('bitcoin.feeRateValue:3');
    expect(text).not.toContain('bitcoin.feeRateValue:25');
    expect(text).not.toContain('bitcoin.feeRatesFallback');
    expect(apiNetworks).toContain('Mainnet');

    await button('common.continue').trigger('click');
    await wrapper.find('input[type="password"]').setValue('pw');
    send.mockResolvedValue({ data: { success: true, txId: 'ab'.repeat(32) } });
    await slideToSend();
    await settle();

    expect(send).toHaveBeenCalledWith({
      method: MessageTypes.SEND_BITCOIN,
      data: { recipientAddress: 'bc1qrecipient', amount: 100_000, feeRate: 17, password: 'pw' },
    });
  });

  it('keeps the fee step closed until the rates arrive', async () => {
    const rates = deferred<BitcoinFeeEstimates>();
    getFeeEstimates.mockReturnValue(rates.promise);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();

    expect(wrapper.text()).not.toContain('bitcoin.feeRateValue');
    expect(button('common.continue').attributes('disabled')).toBeDefined();

    rates.resolve(LIVE);
    await settle();
    expect(wrapper.text()).toContain('bitcoin.feeRateValue:17');
    expect(button('common.continue').attributes('disabled')).toBeUndefined();
  });

  it('says so when it falls back to the built-in rates', async () => {
    getFeeEstimates.mockRejectedValue(new Error('network down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();

    expect(wrapper.text()).toContain('bitcoin.feeRatesFallback');
    expect(wrapper.text()).toContain('bitcoin.feeRateValue:10');
  });
});

// The final send of a password (or PassKey) wallet is a slide to confirm; Enter on it is the
// keyboard equivalent. It sends through the same handler, and never twice.
describe('BitcoinSendDialog slide to send', () => {
  it('is held until the password is typed', async () => {
    await openReview();
    expect(slide().attributes('data-test')).toBe('btc-send-submit');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.send');
    expect(slide().attributes('aria-disabled')).toBe('true');
    await slideToSend();
    await settle();
    expect(send).not.toHaveBeenCalled();
  });

  it('pending while the send is out, sent after, and never a second send', async () => {
    await openReview();
    await wrapper.find('input[type="password"]').setValue('pw');
    const reply = deferred<{ data: { success: boolean; txId: string } }>();
    send.mockReturnValue(reply.promise);
    await slideToSend();
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(slide().attributes('aria-busy')).toBe('true');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');
    await slideToSend();
    expect(send).toHaveBeenCalledTimes(1);

    reply.resolve({ data: { success: true, txId: 'ab'.repeat(32) } });
    await settle();
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sent');
    expect(slide().attributes('aria-disabled')).toBe('true');
    await slideToSend();
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('success')).toEqual([['ab'.repeat(32)]]);
  });

  it('after a failed send it offers to slide again, which sends again', async () => {
    await openReview();
    await wrapper.find('input[type="password"]').setValue('pw');
    send.mockResolvedValueOnce({ data: { success: false, error: 'refused' } });
    await slideToSend();
    await settle();
    expect(slide().attributes('aria-label')).toBe('slideConfirm.tryAgain');
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    expect(wrapper.text()).toContain('send.transactionError');

    send.mockResolvedValueOnce({ data: { success: true, txId: 'cd'.repeat(32) } });
    await slideToSend();
    await settle();
    expect(send).toHaveBeenCalledTimes(2);
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sent');
  });

  it('a hardware wallet keeps its Send button: the device confirms', async () => {
    const wallet = walletStore.loggedWallet as { type: string };
    wallet.type = 'Ledger';
    try {
      await openReview();
      expect(wrapper.find('[role="slider"]').exists()).toBe(false);
      expect(button('send.send').exists()).toBe(true);
    } finally {
      wallet.type = 'Normal';
    }
  });
});

// Issue 1447: Max before the rates arrived filled in the whole balance (a fee of 0),
// step 1 let it through and step 2 then refused it as over the balance.
describe('BitcoinSendDialog Max before the fee rates (issue 1447)', () => {
  // The mocked wallet's one 1,000,000-sat UTxO, less the medium (17 sat/vB) fee for 1 input, 2 outputs
  const MAX_AT_17 = ((1_000_000 - Math.ceil(calculateTxSize(1, 2) * 17)) / 1e8).toFixed(8);
  const amountInput = () => wrapper.find<HTMLInputElement>('input[type="number"]');

  it('keeps Max off until the rates arrive, then leaves room for the fee', async () => {
    const rates = deferred<BitcoinFeeEstimates>();
    getFeeEstimates.mockReturnValue(rates.promise);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await wrapper.find('input.g-mono').setValue('bc1qrecipient');
    await settle();

    expect(button('common.max').attributes('disabled')).toBeDefined();
    expect(amountInput().element.value).toBe('');

    rates.resolve(LIVE);
    await settle();
    await button('common.max').trigger('click');
    await settle();

    expect(amountInput().element.value).toBe(MAX_AT_17);
    await button('common.continue').trigger('click');
    await settle();
    expect(button('common.continue').attributes('disabled')).toBeUndefined();
  });

  it('checks an amount typed before the rates again once they arrive', async () => {
    const rates = deferred<BitcoinFeeEstimates>();
    getFeeEstimates.mockReturnValue(rates.promise);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await wrapper.find('input.g-mono').setValue('bc1qrecipient');
    await amountInput().setValue('0.01');
    await settle();
    expect(wrapper.text()).not.toContain('send.insufficientBalance');

    rates.resolve(LIVE);
    await settle();

    expect(wrapper.text()).toContain('send.insufficientBalance');
    expect(button('common.continue').attributes('disabled')).toBeDefined();
  });

  // The quick-action state outlives the dialog, so it can mount open (Send left open
  // across a switch to a Bitcoin wallet): the rates must load without a close and reopen.
  it('loads the rates when it is mounted already open', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);

    // The estimator is a dynamic import, so this waits rather than counting microtasks
    await vi.waitFor(() => expect(getFeeEstimates).toHaveBeenCalled());
    await settle();
    expect(button('common.max').attributes('disabled')).toBeUndefined();
  });
});
