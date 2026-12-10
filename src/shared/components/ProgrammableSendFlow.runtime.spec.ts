// Gero's own Send of a CIP-113 token, mounted with real Vuetify: amount and recipient, the
// review of what the worker verified, then password, signature and submit. Messaging is
// stubbed; the messages, their order and the bytes they carry are what is checked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';

const UNIT = 'cd'.repeat(28) + '4d69636b79';
const TX_CBOR = '84a400';
const TX_ID = 'ab'.repeat(32);

const { send, walletState, deviceSign, device, getAssetsInfo } = vi.hoisted(() => ({
  send: vi.fn(),
  // gero-backend's asset info (POST /api/assets/info), where the token's decimals are confirmed.
  getAssetsInfo: vi.fn(),
  deviceSign: vi.fn(),
  // What the page handed the device signer, and the Keystone dialog's switch.
  device: { options: undefined as { getIsBT?: () => boolean } | undefined, keystoneShow: undefined as { value: boolean } | undefined },
  walletState: {
    loggedWallet: { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Normal' } as Record<string, unknown>,
    programmableTokens: {} as Record<string, unknown>,
    keys: { payment: [], change: [], stake: [] },
    utxos: [],
  },
}));

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: (...args: unknown[]) => send(...args) } }));
vi.mock('@/api/api', () => ({ Api: class { getAssetsInfo(units: string[]) { return getAssetsInfo(units); } } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive(walletState) };
});
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key) }),
}));
vi.mock('@/shared/composables/useExplorer', () => ({ useExplorer: () => ({ explorerUrl: (_: string, id: string) => (id ? `https://explorer/${id}` : '') }) }));
vi.mock('@/utils/networks', () => ({ default: { resolveNetwork: () => ({ currencyTicker: 'tADA' }), resolveDefaultProvider: () => 1 } }));
// The password field's PassKey autofill needs WebAuthn; a plain input stands in for it.
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({
  default: {
    props: ['modelValue'],
    emits: ['update:modelValue', 'enter'],
    template: `<input data-test="password" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
}));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<button data-test="passkey" />' } }));
// The device is out of scope (cip113HardwareSigners.spec.ts); signsOnDevice stays real.
vi.mock('@/shared/composables/useHardwareTxSigner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/composables/useHardwareTxSigner')>();
  const { ref } = await import('vue');
  device.keystoneShow = ref(false);
  return {
    ...actual,
    useHardwareTxSigner: (options: { getIsBT?: () => boolean }) => {
      device.options = options;
      return {
        sign: (cbor: string) => deviceSign(cbor),
        keystone: {
          keystoneShow: device.keystoneShow,
          keystoneType: ref('crypto-psbt'),
          keystoneCbor: ref('aa'),
          onKeystoneScan: vi.fn(),
          cancelKeystone: vi.fn(),
          failKeystone: vi.fn(),
        },
      };
    },
  };
});
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({
  default: { props: ['isOpen', 'keystoneType', 'keystoneCbor'], template: '<div data-test="keystone-dialog" />' },
}));

import ProgrammableSendFlow from './ProgrammableSendFlow.vue';
import { MessageTypes } from '@/models/MessageTypes';
import { walletStore } from '@/stores/walletStore';
import { clearConfirmedDecimals } from '@/shared/utils/verifiedDecimals';

enableAutoUnmount(afterEach);

/** gero-backend answers for UNIT with this registry entry. */
const backendStates = (metadata: Record<string, unknown> | null) =>
  getAssetsInfo.mockImplementation(async (units: string[]) => ({ status: 200, data: units.filter((u) => u === UNIT).map((asset) => ({ asset, metadata })) }));

const SUMMARY = {
  txId: TX_ID,
  unit: UNIT,
  quantity: '1500000',
  recipientAddress: 'addr_test1qrecipient',
  recipientProgrammableAddress: 'addr_test1zprogrammable',
  recipientOwner: { type: 'stake_key', hash: '2c'.repeat(28) },
  lovelaceToRecipient: '1236970',
  changeProgrammableAddress: 'addr_test1zchange',
  lovelaceToChange: '1236970',
  fee: '352696',
  collateralAtRisk: '529044',
  moduleId: 'freeze-and-seize',
  transferLogicHash: '39'.repeat(28),
  validityStart: 1,
  validityEnd: 2,
};

type Handler = (data: Record<string, unknown>) => unknown;
function respond(handlers: Partial<Record<string, Handler>>) {
  send.mockImplementation(async ({ method, data }: { method: string; data: Record<string, unknown> }) => {
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return { data: await handler(data) };
  });
}

function render() {
  return mount(ProgrammableSendFlow, {
    attachTo: document.body,
    props: { unit: UNIT, ticker: 'MICKY', decimals: 6 },
    global: { plugins: [createTestVuetify()] },
  });
}

async function fillForm(wrapper: ReturnType<typeof render>, amount: string, recipient = 'addr_test1qrecipient') {
  await wrapper.get('[data-testid="programmable-send-amount"] input').setValue(amount);
  await wrapper.get('[data-testid="programmable-send-recipient"] input').setValue(recipient);
}

const methods = () => send.mock.calls.map(([message]) => (message as { method: string }).method);

/** A password wallet's final send: the slide control (its thumb carries the test id as data-test). */
const slide = (wrapper: ReturnType<typeof render>) => wrapper.get('[data-test="programmable-send-confirm"]');
/** Enter on the control, the keyboard equivalent of the slide. */
async function slideToSend(wrapper: ReturnType<typeof render>) {
  await slide(wrapper).trigger('keydown', { key: 'Enter' });
}

describe('ProgrammableSendFlow', () => {
  const store = walletStore as unknown as typeof walletState;

  beforeEach(() => {
    send.mockReset();
    clearConfirmedDecimals();
    getAssetsInfo.mockReset();
    backendStates({ ticker: 'MICKY', decimals: 6 });
    store.programmableTokens = { [UNIT]: { unit: UNIT, quantity: '21000000', isProgrammable: true, cip113Registered: true } };
    store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Normal' };
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('sends the intent in base units, shows what the worker verified, then signs and submits', async () => {
    respond({
      [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
      [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => ({ success: true }),
      [MessageTypes.SIGN_TX]: () => ({ witnesses: 'WITNESSES' }),
      [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
    });
    const wrapper = render();
    expect(wrapper.text()).toContain('21');

    await fillForm(wrapper, '1.5');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();

    expect((send.mock.calls[0][0] as { data: unknown }).data).toEqual({ unit: UNIT, quantity: '1500000', recipientAddress: 'addr_test1qrecipient' });
    // The decimals 1.5 became base units with, confirmed by gero-backend first.
    expect(getAssetsInfo).toHaveBeenCalledWith([UNIT]);
    const review = wrapper.get('[data-testid="programmable-send-review"]').text();
    expect(review).toContain('1.5 MICKY');
    expect(review).toContain('addr_test1zprogrammable');
    expect(review).toContain('programmableTokens.send.ownerStakeKey');
    expect(review).toContain('1.23697 tADA');
    expect(review).toContain('0.352696 tADA');
    expect(review).toContain('0.529044 tADA');
    expect(wrapper.find('[data-testid="programmable-send-seize"]').exists()).toBe(true);

    await wrapper.get('[data-test="password"]').setValue('secret');
    await slideToSend(wrapper);
    await flushPromises();

    expect(methods()).toEqual([
      MessageTypes.CIP113_PREPARE_TRANSFER,
      MessageTypes.VERIFY_SPENDING_PASSWORD,
      MessageTypes.SIGN_TX,
      MessageTypes.SUBMIT_TX,
    ]);
    expect((send.mock.calls[3][0] as { data: unknown }).data).toEqual({ txCbor: TX_CBOR, witnessHex: 'WITNESSES' });
    expect(wrapper.get('[data-testid="programmable-send-done"]').text()).toContain(TX_ID);
  });

  it('refuses amounts it can tell are wrong before asking the worker', async () => {
    const wrapper = render();
    const continueButton = () => wrapper.get('[data-testid="programmable-send-continue"]');

    await fillForm(wrapper, '1.0000001');
    expect(wrapper.text()).toContain('programmableTokens.send.tooManyDecimals');
    expect(continueButton().attributes('disabled')).toBeDefined();

    await fillForm(wrapper, '22');
    expect(wrapper.text()).toContain('errors.insufficientBalance');
    expect(continueButton().attributes('disabled')).toBeDefined();

    await fillForm(wrapper, '5', '');
    expect(continueButton().attributes('disabled')).toBeDefined();
    expect(send).not.toHaveBeenCalled();
  });

  // Issue 1441: the side panel passed no decimals, which this form counted as 0, so it said
  // "Available: 4200 LOCK" for 42 LOCK and read "42" as 42 base units.
  it('reads no amount without the token\'s decimals, and asks for nothing', async () => {
    const wrapper = mount(ProgrammableSendFlow, {
      attachTo: document.body,
      props: { unit: UNIT, ticker: 'MICKY' } as never,
      global: { plugins: [createTestVuetify()], config: { warnHandler: () => {} } },
    });
    expect(wrapper.text()).not.toContain('21000000');

    await fillForm(wrapper, '42');
    const continueButton = wrapper.get('[data-testid="programmable-send-continue"]');
    expect(continueButton.attributes('disabled')).toBeDefined();
    await continueButton.trigger('click');
    await flushPromises();
    expect(getAssetsInfo).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('asks the worker for nothing when gero-backend states other decimals for the token', async () => {
    // 0 decimals: "1.5" was converted with 6, a million times what the token's own figure gives.
    backendStates(null);
    const wrapper = render();
    await fillForm(wrapper, '1.5');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();

    expect(send).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="programmable-send-error"]').text()).toContain('txGuard.tokenDecimalsMismatch');
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(false);
  });

  it('asks the worker for nothing when gero-backend cannot confirm the decimals', async () => {
    getAssetsInfo.mockRejectedValue(new Error('Network Error'));
    const wrapper = render();
    await fillForm(wrapper, '1.5');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();

    expect(send).not.toHaveBeenCalled();
    expect(wrapper.get('[data-testid="programmable-send-error"]').text()).toContain('txGuard.tokenDecimalsUnverified');
  });

  it("explains the worker's refusal, with the most one transfer can send", async () => {
    respond({
      [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: false, errorCode: 'NOT_IN_ONE_TRANSFER', maxSingleTransfer: '7500000' }),
    });
    const wrapper = render();
    await fillForm(wrapper, '10');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();

    const error = wrapper.get('[data-testid="programmable-send-error"]').text();
    expect(error).toContain('programmableTokens.send.error.NOT_IN_ONE_TRANSFER');
    expect(error).toContain('7.5 MICKY');
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(false);
  });

  it('fills Max with the whole holding, and goes back to the form from the review', async () => {
    respond({
      [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: { ...SUMMARY, moduleId: 'dummy' } } }),
    });
    const wrapper = render();
    await wrapper.findAll('button').find((button) => button.text() === 'common.max')!.trigger('click');
    expect((wrapper.get('[data-testid="programmable-send-amount"] input').element as HTMLInputElement).value).toBe('21');

    await wrapper.get('[data-testid="programmable-send-recipient"] input').setValue('addr_test1qrecipient');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="programmable-send-seize"]').exists()).toBe(false);

    await wrapper.findAll('button').find((button) => button.text() === 'common.back')!.trigger('click');
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="programmable-send-amount"]').exists()).toBe(true);
  });

  it('starts over when the wallet changes while a transfer is on screen', async () => {
    respond({
      [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
    });
    const wrapper = render();
    await fillForm(wrapper, '1');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(true);

    store.loggedWallet = { id: 2, chain: 'Cardano', network: 'Preprod', type: 'Normal' };
    await flushPromises();
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="programmable-send-amount"]').exists()).toBe(true);
  });

  describe('on a hardware wallet', () => {
    const toReview = async (wrapper: ReturnType<typeof render>) => {
      await fillForm(wrapper, '1');
      await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
      await flushPromises();
    };

    beforeEach(() => {
      deviceSign.mockReset();
      device.keystoneShow!.value = false;
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
        [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
      });
    });

    it('asks the Ledger, with no password, and submits its signature', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Ledger' };
      deviceSign.mockResolvedValue('DEVICE_WITNESSES');
      const wrapper = render();
      await toReview(wrapper);

      expect(wrapper.get('[data-testid="programmable-send-device"]').text()).toContain('miniGero.connectLedger');
      expect(wrapper.find('[data-test="password"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="programmable-send-keystone-hash"]').exists()).toBe(false);
      // The device confirms: the send stays a button, no slide.
      expect(wrapper.find('[role="slider"]').exists()).toBe(false);
      expect(wrapper.get('[data-testid="programmable-send-confirm"]').element.tagName).toBe('BUTTON');

      await wrapper.get('[data-testid="programmable-send-confirm"]').trigger('click');
      await flushPromises();

      expect(deviceSign).toHaveBeenCalledWith(TX_CBOR);
      expect(methods()).toEqual([MessageTypes.CIP113_PREPARE_TRANSFER, MessageTypes.SUBMIT_TX]);
      expect((send.mock.calls[1][0] as { data: unknown }).data).toEqual({ txCbor: TX_CBOR, witnessHex: 'DEVICE_WITNESSES' });
      expect(wrapper.find('[data-testid="programmable-send-done"]').exists()).toBe(true);
    });

    it('offers Bluetooth only for a Ledger that supports it, and USB until the user picks it', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Ledger' };
      let wrapper = render();
      await toReview(wrapper);
      expect(wrapper.get('[data-testid="programmable-send-device"]').text()).not.toContain('wallet.bluetooth');
      wrapper.unmount();

      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Ledger', btSupported: true };
      wrapper = render();
      await toReview(wrapper);
      expect(wrapper.get('[data-testid="programmable-send-device"]').text()).toContain('wallet.bluetooth');
      expect(device.options?.getIsBT?.()).toBe(false);
      await wrapper.get('[data-testid="programmable-send-device"] input[type="checkbox"]').setValue(true);
      await flushPromises();
      expect(device.options?.getIsBT?.()).toBe(true);
    });

    it('asks the Trezor, with no Bluetooth choice', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Trezor', btSupported: true };
      const wrapper = render();
      await toReview(wrapper);

      const notice = wrapper.get('[data-testid="programmable-send-device"]').text();
      expect(notice).toContain('miniGero.connectTrezor');
      expect(notice).not.toContain('wallet.bluetooth');
    });

    it('warns that a Keystone may show only a hash, and opens its QR dialog to sign', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Keystone' };
      deviceSign.mockImplementation(() => {
        device.keystoneShow!.value = true;
        return new Promise(() => undefined);
      });
      const wrapper = render();
      await toReview(wrapper);

      expect(wrapper.get('[data-testid="programmable-send-device"]').text()).toContain('miniGero.keystoneSign');
      // The hash the device may show instead of the transfer, to compare against.
      expect(wrapper.get('[data-testid="programmable-send-keystone-hash"]').text()).toContain(TX_ID);
      expect(wrapper.find('[data-test="keystone-dialog"]').exists()).toBe(false);
      expect(wrapper.find('[role="slider"]').exists()).toBe(false);

      await wrapper.get('[data-testid="programmable-send-confirm"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[data-test="keystone-dialog"]').exists()).toBe(true);
    });
  });

  it('starts over once the request settles when the wallet changed while it was signing', async () => {
    let finishSigning: (reply: unknown) => void = () => undefined;
    respond({
      [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
      [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => ({ success: true }),
      [MessageTypes.SIGN_TX]: () => new Promise((resolve) => { finishSigning = resolve; }),
    });
    const wrapper = render();
    await fillForm(wrapper, '1');
    await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-test="password"]').setValue('secret');
    await slideToSend(wrapper);
    await flushPromises();

    // Mid-signature: the review stays while the request is in flight.
    store.loggedWallet = { id: 2, chain: 'Cardano', network: 'Preprod', type: 'Normal' };
    await flushPromises();
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(true);

    // The worker refuses (another wallet) and the screen returns to the form, not the old transfer.
    finishSigning({ error: 'Signing failed' });
    await flushPromises();
    expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="programmable-send-amount"]').exists()).toBe(true);
  });

  // A password wallet's final send is a slide to confirm (Enter on it is the keyboard
  // equivalent). It calls the same credentials.send() the button called, and never twice.
  describe('slide to send', () => {
    const toReview = async (wrapper: ReturnType<typeof render>) => {
      await fillForm(wrapper, '1');
      await wrapper.get('[data-testid="programmable-send-continue"]').trigger('click');
      await flushPromises();
    };

    it('is the control, under both test ids, held until the password is typed; a click sends nothing', async () => {
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
      });
      const wrapper = render();
      await toReview(wrapper);

      expect(slide(wrapper).attributes('role')).toBe('slider');
      expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.send');
      // The track carries the data-testid; the slider is inside it.
      expect(wrapper.get('[data-testid="programmable-send-confirm"]').find('[role="slider"]').exists()).toBe(true);
      expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
      await slideToSend(wrapper);
      await flushPromises();
      expect(methods()).toEqual([MessageTypes.CIP113_PREPARE_TRANSFER]);

      await wrapper.get('[data-test="password"]').setValue('secret');
      expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();
      await slide(wrapper).trigger('click');
      await wrapper.get('[data-testid="programmable-send-confirm"]').trigger('click');
      await flushPromises();
      expect(methods()).toEqual([MessageTypes.CIP113_PREPARE_TRANSFER]);
    });

    it('is pending while it signs and submits, sends once, and is gone once submitted', async () => {
      let finishSigning: (reply: unknown) => void = () => undefined;
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
        [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => ({ success: true }),
        [MessageTypes.SIGN_TX]: () => new Promise((resolve) => { finishSigning = resolve; }),
        [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
      });
      const wrapper = render();
      await toReview(wrapper);
      await wrapper.get('[data-test="password"]').setValue('secret');
      await slideToSend(wrapper);
      await flushPromises();

      expect(slide(wrapper).attributes('aria-busy')).toBe('true');
      expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.sending');
      // Back stays (disabled) beside it.
      expect(wrapper.findAll('button').find((button) => button.text() === 'common.back')!.attributes('disabled')).toBeDefined();
      await slideToSend(wrapper);
      await slide(wrapper).trigger('keydown', { key: ' ' });
      await flushPromises();
      expect(methods().filter((method) => method === MessageTypes.SIGN_TX)).toHaveLength(1);

      finishSigning({ witnesses: 'WITNESSES' });
      await flushPromises();
      expect(wrapper.find('[data-testid="programmable-send-done"]').exists()).toBe(true);
      // Never live again: the done step has no slide control and nothing more is sent.
      expect(wrapper.find('[role="slider"]').exists()).toBe(false);
      expect(methods()).toEqual([
        MessageTypes.CIP113_PREPARE_TRANSFER,
        MessageTypes.VERIFY_SPENDING_PASSWORD,
        MessageTypes.SIGN_TX,
        MessageTypes.SUBMIT_TX,
      ]);
    });

    it('after a wrong password it offers to slide again, which signs the same transfer', async () => {
      let verified = false;
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
        [MessageTypes.VERIFY_SPENDING_PASSWORD]: () => {
          const ok = verified;
          verified = true;
          return { success: ok };
        },
        [MessageTypes.SIGN_TX]: () => ({ witnesses: 'WITNESSES' }),
        [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
      });
      const wrapper = render();
      await toReview(wrapper);
      await wrapper.get('[data-test="password"]').setValue('wrong');
      await slideToSend(wrapper);
      await flushPromises();

      expect(wrapper.get('[data-testid="programmable-send-error"]').text()).toContain('errors.wrongPassword');
      expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.tryAgain');
      expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(true);

      await wrapper.get('[data-test="password"]').setValue('secret');
      await slideToSend(wrapper);
      await flushPromises();
      expect(methods()).toEqual([
        MessageTypes.CIP113_PREPARE_TRANSFER,
        MessageTypes.VERIFY_SPENDING_PASSWORD,
        MessageTypes.VERIFY_SPENDING_PASSWORD,
        MessageTypes.SIGN_TX,
        MessageTypes.SUBMIT_TX,
      ]);
      expect((send.mock.calls[4][0] as { data: unknown }).data).toEqual({ txCbor: TX_CBOR, witnessHex: 'WITNESSES' });
    });

    it('a PassKey wallet keeps its PassKey button', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', encryptionMethod: 'prf', type: 'Normal' };
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
      });
      const wrapper = render();
      await toReview(wrapper);
      expect(wrapper.find('[data-testid="programmable-send-review"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="passkey"]').exists()).toBe(true);
      expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    });

    it('a Google wallet slides with nothing to type: the unlocked session signs', async () => {
      store.loggedWallet = { id: 1, chain: 'Cardano', network: 'Preprod', type: 'Google' };
      respond({
        [MessageTypes.CIP113_PREPARE_TRANSFER]: () => ({ success: true, result: { txCbor: TX_CBOR, txId: TX_ID, summary: SUMMARY } }),
        [MessageTypes.SIGN_TX]: () => ({ witnesses: 'WITNESSES' }),
        [MessageTypes.SUBMIT_TX]: () => ({ txId: TX_ID }),
      });
      const wrapper = render();
      await toReview(wrapper);
      expect(wrapper.find('button[data-testid="programmable-send-confirm"]').exists()).toBe(false);
      expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();
      await slideToSend(wrapper);
      await flushPromises();
      expect(methods()).toEqual([MessageTypes.CIP113_PREPARE_TRANSFER, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    });
  });
});
