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
const ledgerSign = vi.hoisted(() => vi.fn());
vi.mock('@/shared/utils/ledger', () => ({ default: { signBitcoinTransaction: ledgerSign } }));
const trezorSign = vi.hoisted(() => vi.fn());
vi.mock('@/shared/utils/trezor', () => ({ default: { signBitcoinTransaction: trezorSign } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return {
    walletStore: reactive({
      loggedWallet: { id: 1, chain: 'Bitcoin', network: 'Mainnet', type: 'Normal', encryptionMethod: 'password' },
      utxos: [{ txHash: 'aa'.repeat(32), outputIndex: 0, value: 1_000_000n, confirmed: true }] as unknown[],
      contacts: {
        bc1qzed: { name: 'Zed', address: 'bc1qzed' },
        tb1qtestnet: { name: 'Testnet friend', address: 'tb1qtestnet' },
        bc1qamy: { name: 'Amy', address: 'bc1qamy' },
      },
    }),
  };
});
const flags = vi.hoisted(() => ({ payjoin: false, maintenance: false }));
vi.mock('@/stores/featureFlagsStore', async () => {
  const { reactive } = await import('vue');
  const state = reactive(flags);
  return { featureFlagsStore: { flags: state, isBitcoinPayjoinEnabled: () => state.payjoin, isBitcoinUnderMaintenance: () => state.maintenance } };
});
const prices = vi.hoisted(() => ({ btcUsd: null as null | { lastPrice: number } }));
vi.mock('@/stores/priceStore', () => ({ priceStore: prices }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (value: number) => value, getCurrencySymbol: () => '$' }),
}));
// A mainnet wallet: a bc1 address is its own network's, anything else is not.
vi.mock('@/chains/bitcoin/bitcoinKeyManager', () => ({ validateBitcoinAddress: (address: string) => address.startsWith('bc1') }));
// BIP-353 names: the DNSSEC lookup is bip353.spec's; here only what the dialog does with its answer.
const resolveBip353 = vi.hoisted(() => vi.fn());
vi.mock('@/shared/utils/bip353', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/utils/bip353')>()),
  resolveBip353,
}));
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
import { toastMessages } from '@/plugins/snackbar';
import BitcoinSendDialog from './BitcoinSendDialog.vue';
import { Messaging } from '@/chrome/messaging';
import { walletStore } from '@/stores/walletStore';
import { getBitcoinFeeEstimatorFor } from '@/chains/bitcoin/bitcoinFeeEstimator';
import { calculateTxSize, selectCoins } from '@/chains/bitcoin/bitcoinCoinSelection';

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
        // The menu renders its activator and its list in place, so the rows can be clicked.
        'v-menu': { setup: (_p: unknown, { slots }: { slots: Vue.Slots }) => () => Vue.h('div', [slots['activator']?.({ props: {} }), slots['default']?.()]) },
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
  await wrapper.find('input.btc-input__control--amount').setValue('0.001');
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
    // The snackbar carries the news, never the dialog, which closes once the slide showed its check
    expect(wrapper.text()).not.toContain('send.transactionSent');
    expect(toastMessages.at(-1)).toMatchObject({ theme: 'success', text: expect.stringContaining('send.transactionSent') });
    await vi.waitFor(() => expect(wrapper.emitted('update:modelValue')).toEqual([[false]]), { timeout: 2000 });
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
    expect(wrapper.text()).not.toContain('send.transactionError');
    expect(toastMessages.at(-1)).toMatchObject({ theme: 'error', text: expect.stringContaining('send.transactionError') });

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
  const amountInput = () => wrapper.find<HTMLInputElement>('input.btc-input__control--amount');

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

  it('leaves room for the fee of every coin at the first click', async () => {
    const before = walletStore.utxos;
    walletStore.utxos = ['aa', 'bb', 'cc'].map((id) => ({ txHash: id.repeat(32), outputIndex: 0, value: 1_000_000n, confirmed: true })) as never;
    try {
      getFeeEstimates.mockResolvedValue(LIVE);
      mountDialog();
      await wrapper.setProps({ modelValue: true });
      await vi.waitFor(() => expect(button('common.max').attributes('disabled')).toBeUndefined());
      await button('common.max').trigger('click');
      await settle();
      expect(amountInput().element.value).toBe(((3_000_000 - Math.ceil(calculateTxSize(3, 2) * 17)) / 1e8).toFixed(8));
      expect(wrapper.text()).not.toContain('send.insufficientBalance');
    } finally {
      walletStore.utxos = before;
    }
  });

  it('counts a Taproot recipient as the larger output it is', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await vi.waitFor(() => expect(button('common.max').attributes('disabled')).toBeUndefined());
    await button('common.max').trigger('click');
    await settle();
    expect(amountInput().element.value).toBe(MAX_AT_17);
    // Entered after Max: still fits, as Max left room for a change output this send does not make
    await wrapper.find('input.g-mono').setValue('bc1precipient');
    await settle();
    expect(wrapper.text()).not.toContain('send.insufficientBalance');
    await button('common.max').trigger('click');
    await settle();
    expect(amountInput().element.value).toBe(((1_000_000 - Math.ceil(calculateTxSize(1, 2, 12) * 17)) / 1e8).toFixed(8));
    expect(wrapper.text()).not.toContain('send.insufficientBalance');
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

describe('BitcoinSendDialog contacts book', () => {
  it("lists only contacts on the wallet's network, by name, and fills the recipient", async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);
    await settle();

    const rows = wrapper.findAll('.btc-contacts__item');
    expect(rows.map((row) => row.find('.btc-contacts__name').text())).toEqual(['Amy', 'Zed']);

    await rows[1].trigger('click');
    await settle();
    expect((wrapper.find('input.g-mono').element as HTMLInputElement).value).toBe('bc1qzed');
    expect(wrapper.find('.btc-field__error').exists()).toBe(false);
  });
});

describe('BitcoinSendDialog amount field', () => {
  const amountInput = () => wrapper.find<HTMLInputElement>('input.btc-input__control--amount');

  it.each([
    ['0.', '0.'],
    ['0.0005', '0.0005'],
    ['0,0005', '0.0005'],
    ['1,000.5', '1000.5'],
    ['1.000,5', '1000.5'],
    ['12.345.678,9', '12345678.9'],
    ['1.5,', '1.5'],
    ['0.5,', '0.5'],
    ['.5', '0.5'],
    ['1.2.3', '1.23'],
    ['0.123456789', '0.12345678'],
    ['12abc', '12'],
  ])('keeps %s as %s', async (typed, kept) => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);
    await settle();
    await amountInput().setValue(typed);
    expect(amountInput().element.value).toBe(kept);
  });

  it('shows no error while a zero is being typed, and keeps Continue off', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);
    await settle();
    await wrapper.find('input.g-mono').setValue('bc1qrecipient');
    await amountInput().setValue('0.');
    await settle();
    expect(wrapper.find('.btc-field__error').exists()).toBe(false);
    expect(button('common.continue').attributes('disabled')).toBeDefined();
    await amountInput().setValue('0.0005');
    await settle();
    expect(button('common.continue').attributes('disabled')).toBeUndefined();
  });
});

describe('BitcoinSendDialog fiat values', () => {
  afterEach(() => { prices.btcUsd = null; });

  it('shows the amount, the fee and the total in the chosen currency on the fee step', async () => {
    prices.btcUsd = { lastPrice: 100_000 };
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();
    const subs = wrapper.findAll('.btc-summary__sub').map((sub) => sub.text());
    expect(subs).toHaveLength(3);
    for (const sub of subs) expect(sub).toContain('$');
  });

  it('shows no fiat line without a price', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();
    const subs = wrapper.findAll('.btc-summary__sub').map((sub) => sub.text());
    expect(subs).toHaveLength(1);
    expect(subs[0]).not.toContain('$');
  });
});

describe('BitcoinSendDialog Ledger transport', () => {
  type StoreWallet = { type: string; btSupported?: boolean };
  let store: { loggedWallet: StoreWallet };
  let saved: StoreWallet;
  beforeEach(async () => {
    store = (await import('@/stores/walletStore')).walletStore as unknown as { loggedWallet: StoreWallet };
    saved = { ...store.loggedWallet };
  });
  afterEach(() => { store.loggedWallet = saved as never; });

  async function toConfirm() {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await openWithRecipient();
    await button('common.continue').trigger('click');
    await settle();
    await button('common.continue').trigger('click');
    await settle();
  }
  const transportSwitch = () => wrapper.findComponent({ name: 'ToggleSwitch' });

  it('offers USB or Bluetooth for a Ledger that has Bluetooth, and signs over the one picked', async () => {
    store.loggedWallet = { ...saved, type: 'Ledger', btSupported: true } as never;
    await toConfirm();
    expect(transportSwitch().exists()).toBe(true);
    expect(transportSwitch().props('modelValue')).toBe(false);

    transportSwitch().vm.$emit('update:modelValue', true);
    await settle();
    send.mockResolvedValue({ data: { success: true, psbtHex: '70736274ff' } });
    ledgerSign.mockRejectedValue(new Error('stop here'));
    await button('send.send').trigger('click');
    await settle();
    await vi.waitFor(() => expect(ledgerSign).toHaveBeenCalled());
    expect(ledgerSign).toHaveBeenCalledTimes(1);
    expect(ledgerSign.mock.calls[0][2]).toBe(false); // isUsb: false, so Bluetooth
  });

  it.each([
    ['a Ledger', 'Ledger', new Error('Transaction rejected on Ledger device.')],
    ['a Ledger with the wrong app open', 'Ledger', new Error('Open the Bitcoin Test app')],
    ['a Trezor', 'Trezor', new Error('Cancelled')],
  ])('says in the snackbar, not in the dialog, that %s did not sign, and can send again', async (_case, type, rejection) => {
    store.loggedWallet = { ...saved, type } as never;
    await toConfirm();
    send.mockResolvedValue({ data: { success: true, psbtHex: '70736274ff' } });
    const sign = type === 'Ledger' ? ledgerSign : trezorSign;
    sign.mockReset().mockRejectedValue(rejection);
    await button('send.send').trigger('click');
    await vi.waitFor(() => expect(toastMessages.at(-1)).toMatchObject({ theme: 'error', text: expect.stringContaining('send.transactionError') }));
    await settle();
    expect(wrapper.find('.btc-notice--error').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('send.transactionError');
    expect(button('send.send').attributes('disabled')).toBeUndefined();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it('starts each Send on USB again', async () => {
    store.loggedWallet = { ...saved, type: 'Ledger', btSupported: true } as never;
    await toConfirm();
    transportSwitch().vm.$emit('update:modelValue', true);
    await settle();
    await wrapper.setProps({ modelValue: false });
    await toConfirm(); // closing cleared the form, so the next Send starts at the recipient
    expect(transportSwitch().props('modelValue')).toBe(false);
  });

  it.each([
    ['a Ledger without Bluetooth (Nano S)', { type: 'Ledger', btSupported: false }],
    ['a Trezor', { type: 'Trezor', btSupported: true }],
  ])('offers no choice for %s', async (_case, wallet) => {
    store.loggedWallet = { ...saved, ...wallet } as never;
    await toConfirm();
    expect(transportSwitch().exists()).toBe(false);
  });
});

describe('BitcoinSendDialog bitcoin: payment links (BIP-21/321)', () => {
  const addressInput = () => wrapper.find<HTMLInputElement>('input.g-mono');
  const amountInput = () => wrapper.find<HTMLInputElement>('input.btc-input__control--amount');
  const note = () => wrapper.find('[data-test="payment-link-note"]');

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); });

  async function typeLink(link: string) {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await addressInput().setValue(link);
    vi.advanceTimersByTime(800); // a typed link is read once typing pauses
    // The dialog loads the link reader on demand: let that import land.
    await import('@/shared/utils/bip21');
    await settle();
    await settle();
  }

  it('fills the address and the amount, and says they came from a link', async () => {
    await typeLink('bitcoin:bc1qmerchant?amount=0.0015&label=Coffee%20Shop&lightning=lnbc1dummy&unknownparam=x');
    expect(addressInput().element.value).toBe('bc1qmerchant');
    expect(amountInput().element.value).toBe('0.0015');
    expect(note().exists()).toBe(true);
    expect(note().text()).toContain('paymentLink.filled');
    expect(note().text()).toContain('paymentLink.label');
    expect(note().text()).toContain('paymentLink.lightningSkipped');
    expect(note().text()).toContain('paymentLink.ignored');
    expect(wrapper.text()).not.toContain('send.invalidAddress');
  });

  it('refuses a link with a requirement Gero does not know, and fills nothing', async () => {
    await typeLink('bitcoin:bc1qmerchant?amount=1&req-unknown=1');
    expect(wrapper.text()).toContain('paymentLink.error.required');
    expect(amountInput().element.value).toBe('');
    expect(note().exists()).toBe(false);
  });

  it('refuses a Lightning-only link', async () => {
    await typeLink('bitcoin:?lightning=lnbc1dummy');
    expect(wrapper.text()).toContain('paymentLink.error.lightningOnly');
  });

  it('waits for typing to pause before reading a link typed by hand', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await amountInput().setValue('0.001');
    await addressInput().setValue('bitcoin:bc1qmerchant');
    await settle();
    expect(addressInput().element.value).toBe('bitcoin:bc1qmerchant');
    // A link not read yet is no address: Continue stays off even with an amount.
    expect(button('common.continue').attributes('disabled')).toBeDefined();
    vi.advanceTimersByTime(800);
    await import('@/shared/utils/bip21');
    await settle();
    await settle();
    expect(addressInput().element.value).toBe('bc1qmerchant');
    expect(button('common.continue').attributes('disabled')).toBeUndefined();
  });

  it('stops claiming the amount once the user changes it', async () => {
    await typeLink('bitcoin:bc1qmerchant?amount=0.0015');
    await amountInput().setValue('0.002');
    await settle();
    expect(note().text()).toContain('paymentLink.filledAddress');
  });

  it('drops the note when the address is typed over', async () => {
    await typeLink('bitcoin:bc1qmerchant?amount=0.0015');
    expect(note().exists()).toBe(true);
    await addressInput().setValue('bc1qsomeoneelse');
    await settle();
    expect(note().exists()).toBe(false);
  });
});

describe('BitcoinSendDialog Payjoin (BIP-78/77)', () => {
  const addressInput = () => wrapper.find<HTMLInputElement>('input.g-mono');
  const PJ_LINK = 'bitcoin:bc1qmerchant?amount=0.0015&pj=https%3A%2F%2Fpay.example.org%2Fpj';

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); flags.payjoin = false; });

  async function typeLink(link: string) {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await addressInput().setValue(link);
    vi.advanceTimersByTime(800);
    await import('@/shared/utils/bip21');
    await settle();
    await import('@/chains/bitcoin/payjoin/payjoinEndpoint');
    await settle();
    await settle();
  }

  async function reviewAndSend() {
    await button('common.continue').trigger('click');
    await settle();
    await button('common.continue').trigger('click');
    await settle();
    const review = wrapper.find('[data-test="payjoin-row"]').exists();
    await wrapper.find('input[type="password"]').setValue('pw');
    send.mockResolvedValue({ data: { success: true, txId: 'ab'.repeat(32), payjoin: 'used' } });
    await slideToSend();
    await settle();
    return review;
  }

  it('says the link offers Payjoin, shows it on the review, and hands the endpoint to the worker', async () => {
    flags.payjoin = true;
    await typeLink(PJ_LINK);
    expect(wrapper.find('[data-test="payment-link-payjoin"]').exists()).toBe(true);
    expect(await reviewAndSend()).toBe(true);
    expect(send).toHaveBeenCalledWith({
      method: MessageTypes.SEND_BITCOIN,
      data: { recipientAddress: 'bc1qmerchant', amount: 150_000, feeRate: 17, password: 'pw', payjoin: 'https://pay.example.org/pj' },
    });
    expect(toastMessages.at(-1)).toMatchObject({ theme: 'success', text: expect.stringContaining('send.payjoin.sent') });
  });

  it('offers nothing while the flag is off', async () => {
    await typeLink(PJ_LINK);
    expect(wrapper.find('[data-test="payment-link-payjoin"]').exists()).toBe(false);
    expect(await reviewAndSend()).toBe(false);
    expect(send.mock.calls[0][0]).toMatchObject({ data: { recipientAddress: 'bc1qmerchant' } });
    expect((send.mock.calls[0][0] as { data: Record<string, unknown> }).data).not.toHaveProperty('payjoin');
  });

  it('offers nothing for an endpoint it cannot use', async () => {
    flags.payjoin = true;
    await typeLink('bitcoin:bc1qmerchant?amount=0.0015&pj=http%3A%2F%2Fpay.example.org%2Fpj');
    expect(wrapper.find('[data-test="payment-link-payjoin"]').exists()).toBe(false);
  });

  it('drops Payjoin once the address is typed over', async () => {
    flags.payjoin = true;
    await typeLink(PJ_LINK);
    await addressInput().setValue('bc1qsomeoneelse');
    await settle();
    expect(await reviewAndSend()).toBe(false);
    expect((send.mock.calls[0][0] as { data: Record<string, unknown> }).data).not.toHaveProperty('payjoin');
  });
});

describe('BitcoinSendDialog BIP-353 payment names', () => {
  const addressInput = () => wrapper.find<HTMLInputElement>('input.g-mono');
  const amountInput = () => wrapper.find<HTMLInputElement>('input.btc-input__control--amount');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    resolveBip353.mockReset();
  });
  afterEach(() => { vi.useRealTimers(); });

  async function typeName(name: string) {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog();
    await wrapper.setProps({ modelValue: true });
    await amountInput().setValue('0.001');
    await addressInput().setValue(name);
    resolveBip353.mockClear();
    vi.advanceTimersByTime(800);
    expect(resolveBip353).not.toHaveBeenCalled(); // a typed name waits longer than a link
    vi.advanceTimersByTime(700);
    await import('@/shared/utils/bip353');
    await import('@/shared/utils/bip21');
    for (let i = 0; i < 4; i++) await settle();
  }

  it('fills the address from a verified name and says whom it pays', async () => {
    resolveBip353.mockResolvedValue({ ok: true, uri: 'bitcoin:bc1qalice?lightning=lnbc1x', name: { display: '₿alice@example.com' } });
    await typeName('₿alice@example.com');
    expect(resolveBip353).toHaveBeenCalledWith('₿alice@example.com');
    expect(addressInput().element.value).toBe('bc1qalice');
    expect(wrapper.find('[data-test="payment-name-paying"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('paymentLink.lightningSkipped');
    expect(button('common.continue').attributes('disabled')).toBeUndefined();
  });

  it('shows the refusal and keeps Continue off when the name cannot be verified', async () => {
    resolveBip353.mockResolvedValue({ ok: false, refusal: 'unverified' });
    await typeName('alice@example.com');
    expect(wrapper.text()).toContain('paymentName.error.unverified');
    expect(addressInput().element.value).toBe('alice@example.com');
    expect(button('common.continue').attributes('disabled')).toBeDefined();
  });

  it('refuses a name that cannot be valid without sending it to the resolver', async () => {
    await typeName('alice@localhost');
    expect(resolveBip353).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('paymentName.error.name');
  });

  it('refuses a name whose record is Lightning only', async () => {
    resolveBip353.mockResolvedValue({ ok: true, uri: 'bitcoin:?lno=lno1x', name: { display: '₿alice@example.com' } });
    await typeName('alice@example.com');
    expect(wrapper.text()).toContain('paymentLink.error.lightningOnly');
  });

  it('keeps Continue off while the name is looked up, and drops a late answer', async () => {
    let answer!: (value: unknown) => void;
    resolveBip353.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await typeName('alice@example.com');
    expect(wrapper.find('[data-test="payment-name-resolving"]').exists()).toBe(true);
    expect(button('common.continue').attributes('disabled')).toBeDefined();
    await addressInput().setValue('bc1qsomeoneelse');
    answer({ ok: true, uri: 'bitcoin:bc1qalice', name: { display: '₿alice@example.com' } });
    for (let i = 0; i < 4; i++) await settle();
    expect(addressInput().element.value).toBe('bc1qsomeoneelse');
    expect(wrapper.find('[data-test="payment-name-paying"]').exists()).toBe(false);
  });
});

// Issue 2122: with a small coin before one of 250,010 sats, a 249,800-sat send showed the fee of one
// coin (141) and paid that of two (209).
describe('BitcoinSendDialog fee of the coins the worker picks', () => {
  it('shows the fee the transaction will pay', async () => {
    const before = walletStore.utxos;
    const coins = [50_000n, 250_010n].map((value, index) => ({ txHash: 'aa'.repeat(32), index, address: 'bc1qown', value, confirmed: true }));
    walletStore.utxos = coins as never;
    try {
      getFeeEstimates.mockResolvedValue({ fastestFee: 1, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 });
      mountDialog();
      await openWithRecipient();
      await wrapper.find('input.btc-input__control--amount').setValue('0.00249800');
      await settle();
      await button('common.continue').trigger('click');
      await settle();
      const paid = selectCoins(coins, [{ address: 'bc1qrecipient', value: 249_800n }], 1, 'bc1qown');
      expect(paid.selectedUtxos).toHaveLength(2);
      expect(paid.fee).toBe(209n);
      expect(wrapper.text()).toContain('0.00000209');
      expect(wrapper.text()).not.toContain('0.00000141');
    } finally {
      walletStore.utxos = before;
    }
  });
});

describe('BitcoinSendDialog errors before the send', () => {
  const store = walletStore as unknown as { loggedWallet: Record<string, unknown> };
  let saved: Record<string, unknown>;
  beforeEach(() => { saved = store.loggedWallet; });
  afterEach(() => { store.loggedWallet = saved; });

  it('says in the snackbar that no PassKey is set up', async () => {
    store.loggedWallet = { ...saved, encryptionMethod: 'prf' };
    await openReview();
    await button('security.authenticateWithPassKey').trigger('click');
    await settle();
    expect(toastMessages.at(-1)).toMatchObject({ theme: 'error', text: 'security.passKeyNotConfigured' });
    expect(wrapper.text()).not.toContain('security.passKeyNotConfigured');
  });

  it('says in the snackbar that the Keystone scan failed', async () => {
    store.loggedWallet = { ...saved, type: 'Keystone' };
    await openReview();
    wrapper.findComponent({ name: 'KeystoneSignDialog' }).vm.$emit('error', 'camera blocked');
    await settle();
    expect(toastMessages.at(-1)).toMatchObject({ theme: 'error', text: 'camera blocked' });
    expect(wrapper.text()).not.toContain('camera blocked');
  });
});

describe('Bitcoin under maintenance', () => {
  const live = async () => ((await import('@/stores/featureFlagsStore')).featureFlagsStore as unknown as { flags: typeof flags }).flags;
  afterEach(async () => { (await live()).maintenance = false; wrapper.unmount(); });

  it('says so in place of the form', async () => {
    (await live()).maintenance = true;
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);
    await settle();
    expect(wrapper.find('[data-test="bitcoin-maintenance"]').exists()).toBe(true);
    expect(wrapper.findComponent({ name: 'BitcoinSendForm' }).exists()).toBe(false);
  });

  it('keeps a send that is already under way on screen until it ends', async () => {
    getFeeEstimates.mockResolvedValue(LIVE);
    mountDialog(true);
    const form = wrapper.getComponent({ name: 'BitcoinSendForm' });
    form.vm.$emit('busy', true);
    (await live()).maintenance = true;
    await Vue.nextTick();
    expect(wrapper.findComponent({ name: 'BitcoinSendForm' }).exists()).toBe(true);
    form.vm.$emit('busy', false);
    await Vue.nextTick();
    expect(wrapper.findComponent({ name: 'BitcoinSendForm' }).exists()).toBe(false);
  });
});
