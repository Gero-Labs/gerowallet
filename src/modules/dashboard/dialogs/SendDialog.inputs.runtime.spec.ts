// Which UTxOs Quick Send hands to Nexus: never one a submitted transaction already spends.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { Cardano } from '@cardano-sdk/core';
import type { TransactionSigningOptions } from '@/shared/composables/useTransactionSigning';
import type { NexusCallOptions } from '@/api/nexus-tx-api';
import type { Ref } from 'vue';
import { WalletType } from '@/models/types';

interface NexusInput { txHash: string; outputIndex: number; address: string; lovelace: string }
interface BuildRequest {
  metadata?: unknown;
  outputs: { address: string; lovelace: string; assets?: { policyId: string; assetName: string; quantity: string }[] }[];
  utxos: NexusInput[];
  selectAll?: boolean;
}

const mocks = vi.hoisted(() => ({
  build: vi.fn(), maxAda: vi.fn(), scan: vi.fn(), unstake: vi.fn(), sign: vi.fn(),
  signingOptions: undefined as TransactionSigningOptions | undefined,
  /** The signer state the last mounted dialog reads. */
  signer: undefined as undefined | { loading: Ref<boolean>; isSubmit: Ref<boolean>; spendingPassword: Ref<string>; isPrfWallet: Ref<boolean> },
}));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({
  loggedWallet: { id: 1, chain: 'Cardano', network: 'Mainnet', type: 'Normal', baseAddress: 'own-address' },
  utxos: [] as unknown[], transactions: [] as unknown[],
  keys: { payment: [{ address: 'own-address' }], change: [] },
  tokens: { ada: { ticker: 'ADA', name: 'ADA', unit: '', quantity: '500000000', metadata: { ticker: 'ADA', decimals: 6 } } },
  collections: {}, config: {}, isLocked: false,
}) }));
vi.mock('@/stores/networkStore', async () => ({ networkStore: (await import('vue')).reactive({ epochParams: null }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: { adaUsd: { lastPrice: 1 } } }));
vi.mock('@/stores/loading', () => ({ loadingState: {} }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanTx: mocks.scan } }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({
  serializeCardanoJsSdkTx: (tx: Cardano.Tx) => JSON.stringify(tx, (_, value) => typeof value === 'bigint' ? String(value) : value),
  BrowserTxConstruction: {},
}));
vi.mock('@cardano-sdk/core', async importOriginal => {
  const sdk = await importOriginal<typeof import('@cardano-sdk/core')>();
  return { ...sdk, Serialization: { ...sdk.Serialization, Transaction: { fromCbor: (cbor: string) => ({ toCore: () => JSON.parse(cbor) }) } } };
});
vi.mock('@cardano-sdk/util', () => ({ HexBlob: (value: string) => value }));
vi.mock('@/chrome/serialization', () => ({ isPaymentAddress: (value: string) => !!value }));
vi.mock('@/api/nexus-tx-api', async () => {
  const selection = await vi.importActual<typeof import('@/api/nexusInputSelection')>('@/api/nexusInputSelection');
  return {
    nexusTxApi: { buildTransferTx: mocks.build, calculateMaxAda: mocks.maxAda },
    InputLimitError: selection.InputLimitError,
    selectInputCandidates: selection.selectInputCandidates,
    cardanoUtxoToNexusInput: (utxo: Cardano.Utxo): NexusInput => ({
      txHash: utxo[0].txId, outputIndex: utxo[0].index, address: String(utxo[1].address), lovelace: String(utxo[1].value.coins),
    }),
  };
});
vi.mock('@/shared/utils/autoWithdraw', () => ({ currentRewardWithdrawals: () => undefined, clearWithdrawableAmount: vi.fn() }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'ADA' } }));
vi.mock('@/utils/assets', () => ({ default: { sendSvg: '' } }));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));
vi.mock('@/services/usageCounters/trackFunnel', () => ({ trackFunnel: vi.fn() }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('@/utils/rules', () => ({ default: { recipientRules: () => () => true } }));
vi.mock('@/shared/utils/filters', () => ({ default: { toCurrency: (value: number) => String(value / 1_000_000) } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, tc: (key: string) => key }) }));
vi.mock('@/shared/composables/useQuickActionDialogs', () => ({ useQuickActionDialogs: () => ({ openReceiveDialog: vi.fn() }) }));
vi.mock('@/shared/composables/useTransactionSigning', async () => {
  const { ref } = await import('vue');
  return { useTransactionSigning: (options: TransactionSigningOptions) => {
    mocks.signingOptions = options;
    const signer = { loading: ref(false), spendingPassword: ref(''), isSubmit: ref(false), isPrfWallet: ref(false) };
    mocks.signer = signer;
    return {
      ...signer, isBT: ref(false),
      isBTSupported: ref(false), canSignOnAnotherDevice: ref(false), requiresRemoteForSend: ref(false),
      passwordRules: ref([]), overlay: ref(false), keystoneType: ref(''), keystoneCbor: ref(''),
      handleSign: mocks.sign, signOnAnotherDevice: vi.fn(), resetState: vi.fn(),
      handlePassKeySuccess: vi.fn(), handlePassKeyError: vi.fn(), handlePassKeyAuthSuccess: vi.fn(), handlePassKeyAuthError: vi.fn(),
      setPasswordFieldRef: vi.fn(), onKeystoneScan: vi.fn(), onKeystoneError: vi.fn(), onKeystoneProgress: vi.fn(),
    };
  } };
});
vi.mock('@/shared/components/TransactionAuthSection.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./MidnightSendDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { template: '<button>Copy</button>' } }));
vi.mock('../components/SendRecipientCard.vue', () => ({ default: {
  props: ['recipient'], emits: ['update:recipient', 'setMax', 'sendEntireWallet'],
  template: `<div>
    <button data-amount @click="$emit('update:recipient', { ...recipient, address: 'external-address', selectedTokens: [{ ...recipient.selectedTokens[0], quantity: '2' }] })">Amount</button>
    <button data-amount-large @click="$emit('update:recipient', { ...recipient, address: 'external-address', selectedTokens: [{ ...recipient.selectedTokens[0], quantity: '203' }] })">Large amount</button>
    <button data-address @click="$emit('update:recipient', { ...recipient, address: 'external-address' })">Address</button>
    <button data-max @click="$emit('setMax', { tokenIndex: 0 })">Max</button>
    <button data-entire @click="$emit('sendEntireWallet')">Entire</button>
    <span data-collectibles>{{ Object.keys(recipient.selectedCollectibles).length }}</span>
    <span data-recipient-address>{{ recipient.address }}</span>
  </div>`,
} }));

vi.mock('@/modules/staking/dialogs/UnstakeDialog.vue', () => ({ default: { props: ['isOpen', 'tx'], emits: ['close', 'submitted'], template: '<div data-unstake-dialog :data-open="isOpen" />' } }));
vi.mock('@/shared/composables/useUnstake', async () => {
  const { ref } = await import('vue');
  return { useUnstake: () => ({ txData: ref(null), unstakeDialog: ref(false), unstake: mocks.unstake, closeUnstakeDialog: vi.fn() }) };
});
import SendDialog from './SendDialog.vue';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';

const txId = (n: number) => n.toString(16).padStart(64, '0');
const utxo = (n: number, coins: number) => [{ txId: txId(n), index: 0 }, { address: 'own-address', value: { coins } }];
const dialog = () => new DOMWrapper(document.body);
const requests = () => mocks.build.mock.calls.map(([request]) => request as BuildRequest);

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  // The signer's Sign does nothing unless a test says what it does.
  mocks.sign.mockReset();
  walletStore.loggedWallet = { ...walletStore.loggedWallet, type: WalletType.Normal };
  walletStore.transactions = [];
  mocks.scan.mockImplementation(() => new Promise(() => {}));
  mocks.build.mockImplementation(async (request: BuildRequest) => ({
    tx_cbor: JSON.stringify({
      id: 'payment',
      body: {
        inputs: request.utxos.map((input) => ({ txId: input.txHash, index: input.outputIndex })),
        outputs: request.outputs.map((output) => ({ address: output.address, value: { coins: output.lovelace } })),
        fee: '200000',
      },
    }),
  }));
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

async function openSend() {
  const wrapper = mount(SendDialog, { attachTo: document.body, props: { isOpen: true }, global: {
    plugins: [createTestVuetify()], mocks: { $t: (key: string) => key },
  } });
  await flushPromises();
  return wrapper;
}

describe('Quick Send inputs', () => {
  it('opens with the address it is given as the first recipient (a vault Deposit), and empty without one', async () => {
    const vaultAddress = 'addr_test1xrq40wyqkwmx0nj9sjh3hr2evpcdd599zk4pgdpdrwfr08wswt0xrfxsztxcn4wq6wyhy8zdwfn2pe8usfrh60ddvwpqur3x4h';
    const wrapper = mount(SendDialog, { attachTo: document.body, props: { isOpen: false }, global: {
      plugins: [createTestVuetify()], mocks: { $t: (key: string) => key },
    } });
    await wrapper.setProps({ isOpen: true, initialAddress: vaultAddress });
    await flushPromises();
    expect(dialog().get('[data-recipient-address]').text()).toBe(vaultAddress);

    await wrapper.setProps({ isOpen: false, initialAddress: undefined });
    await wrapper.setProps({ isOpen: true });
    await flushPromises();
    expect(dialog().get('[data-recipient-address]').text()).toBe('');
  });

  it('offers no CBOR import while the developer tools flag is off', async () => {
    const { routerKey } = await import('vue-router');
    mount(SendDialog, { attachTo: document.body, props: { isOpen: true }, global: {
      plugins: [createTestVuetify()], mocks: { $t: (key: string) => key }, provide: { [routerKey as symbol]: { push: vi.fn() } },
    } });
    await flushPromises();
    expect(dialog().find('[data-test="import-cbor"]').exists()).toBe(false);
    expect(dialog().find('.base-dialog__meta').exists()).toBe(false);
  });

  it('offers the CBOR import on an empty form, and hides it in place once a draft starts', async () => {
    const { routerKey } = await import('vue-router');
    const flag = vi.spyOn(featureFlagsStore, 'isDeveloperToolsEnabled').mockReturnValue(true);
    onTestFinished(() => flag.mockRestore());
    const push = vi.fn();
    const wrapper = mount(SendDialog, { attachTo: document.body, props: { isOpen: true }, global: {
      plugins: [createTestVuetify()], mocks: { $t: (key: string) => key }, provide: { [routerKey as symbol]: { push } },
    } });
    await flushPromises();
    const button = () => dialog().get('[data-test="import-cbor"]');
    expect((button().element as HTMLElement).style.visibility).toBe('visible');

    // A draft in progress: the button is gone for the eye and the keyboard, its row is not,
    // so the recipient field does not move at the first typed character.
    await dialog().get('[data-address]').trigger('click');
    expect((button().element as HTMLElement).style.visibility).toBe('hidden');
    await button().trigger('click');
    expect(push).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('opens the developer tools from the import button and closes Quick Send', async () => {
    const { routerKey } = await import('vue-router');
    const flag = vi.spyOn(featureFlagsStore, 'isDeveloperToolsEnabled').mockReturnValue(true);
    onTestFinished(() => flag.mockRestore());
    const push = vi.fn();
    const wrapper = mount(SendDialog, { attachTo: document.body, props: { isOpen: true }, global: {
      plugins: [createTestVuetify()], mocks: { $t: (key: string) => key }, provide: { [routerKey as symbol]: { push } },
    } });
    await flushPromises();
    await dialog().get('[data-test="import-cbor"]').trigger('click');
    expect(push).toHaveBeenCalledWith({ name: 'devTools' });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('never offers Nexus a UTxO that a submitted transaction already spends', async () => {
    walletStore.utxos = [utxo(1, 5_000_000), utxo(2, 6_000_000), utxo(3, 7_000_000)] as never;
    walletStore.transactions = [{ pending: true, tx_timestamp: Math.floor(Date.now() / 1000), body: { inputs: [{ txId: txId(2), index: 0 }] } }];
    await openSend();
    await dialog().get('[data-amount]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    const [request] = requests();
    expect(request.utxos.map((input) => input.txHash)).toEqual([txId(1), txId(3)]);
  });
});

describe('Quick Send Max over the request limit', () => {
  // 205 UTxOs of about 1 ADA: five more than one Nexus request may carry.
  const fragmented = () => Array.from({ length: 205 }, (_, n) => utxo(n, 1_000_000 + n));
  const isMerge = (request: BuildRequest) => request.outputs.length === 1 && request.outputs[0].address === 'own-address';

  /** What Nexus answers: a merge pays its whole batch less the fee to its one output; a payment echoes its outputs. */
  const buildResponse = (request: BuildRequest) => {
    const merge = isMerge(request);
    const total = request.utxos.reduce((sum, input) => sum + Number(input.lovelace), 0);
    return { tx_cbor: JSON.stringify({
      id: merge ? `merge-${request.utxos[0].txHash.slice(-4)}` : 'payment',
      auxiliaryData: { blob: request.metadata },
      body: {
        inputs: request.utxos.map((input) => ({ txId: input.txHash, index: input.outputIndex })),
        outputs: request.outputs.map((output) => ({ address: output.address, value: { coins: String(merge ? total - 200_000 : output.lovelace) } })),
        fee: '200000',
      },
    }) };
  };

  beforeEach(() => {
    walletStore.utxos = fragmented() as never;
    mocks.maxAda.mockResolvedValue({ max_lovelace: '204000000', estimated_fee: '400000', change_min_utxo: '0', total_balance: '205020910' });
    mocks.build.mockImplementation(async (request: BuildRequest) => buildResponse(request));
  });

  async function pressMax() {
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
  }

  it('prices the public message on Max and attaches it only to the final payment', async () => {
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await dialog().get('[data-test="add-public-message"]').trigger('click');
    await dialog().get('[data-test="public-message-input"] textarea').setValue('abc');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await settle();
    const merges = requests().filter(isMerge);
    expect(merges).toHaveLength(1);
    expect(merges[0].metadata).toBeUndefined();
    const payment = requests().at(-1)!;
    expect(payment.metadata).toEqual({ 674: { msg: ['abc'] } });
    // 14 bytes of metadata and 35 for the body hash, replacing one byte of null.
    expect(payment.outputs[0].lovelace).toBe(String(204000000 - 48 * 44));
    await dialog().get('[data-test="public-message-input"] textarea').setValue('');
    await settle();
    expect(mocks.maxAda).toHaveBeenCalledTimes(2);
    expect(requests().at(-1)?.metadata).toBeUndefined();
    expect(requests().at(-1)?.outputs[0].lovelace).toBe('0');
  });

  it('keeps the message editable while Max is calculated, and prices what was typed meanwhile', async () => {
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await dialog().get('[data-test="add-public-message"]').trigger('click');
    await dialog().get('[data-test="public-message-input"] textarea').setValue('abc');
    await vi.advanceTimersByTimeAsync(500);

    // The max calculation stays open, as on a slow network.
    const held = deferred<{ max_lovelace: string; estimated_fee: string; change_min_utxo: string; total_balance: string }>();
    mocks.maxAda.mockImplementationOnce(() => held.promise);
    await dialog().get('[data-max]').trigger('click');
    await settle();
    expect(mocks.maxAda).toHaveBeenCalledTimes(1);

    // Typing is not cut off: a disabled field loses the focus mid-sentence.
    const input = dialog().get('[data-test="public-message-input"] textarea');
    expect(input.attributes('disabled')).toBeUndefined();
    await input.setValue('abcdef');
    held.resolve({ max_lovelace: '204000000', estimated_fee: '400000', change_min_utxo: '0', total_balance: '205020910' });
    await settle();
    await settle();

    // The run that was in flight priced "abc". It is not the last word: Max ran again.
    expect(mocks.maxAda).toHaveBeenCalledTimes(2);
    const payment = requests().at(-1)!;
    expect(payment.metadata).toEqual({ 674: { msg: ['abcdef'] } });
    // 17 bytes of metadata and 35 for the body hash, replacing one byte of null.
    expect(payment.outputs[0].lovelace).toBe(String(204000000 - 51 * 44));
  });

  it('merges the smallest UTxOs first so one payment spends the whole wallet', async () => {
    await pressMax();
    const merges = requests().filter(isMerge);
    expect(merges).toHaveLength(1);
    expect(merges[0].selectAll).toBe(true);
    expect(merges[0].utxos.map((input) => input.txHash)).toEqual([0, 1, 2, 3, 4, 5].map(txId));

    const [maxRequest] = mocks.maxAda.mock.calls.at(-1)! as [BuildRequest];
    expect(maxRequest.utxos).toHaveLength(200);
    expect(maxRequest.utxos.map((input) => input.txHash)).toContain('merge-0000');

    expect(mocks.signingOptions?.prerequisites?.value?.cbors.map((cbor) => JSON.parse(cbor).id)).toEqual(['merge-0000']);
    expect(dialog().text()).toContain('send.sweepPlanNote');
    // The fee row is the merge's fee plus the payment's.
    expect(dialog().get('.global-total__fee').text()).toBe('- 0.4');
  });

  it('keeps a hardware wallet on its 200 largest UTxOs and says so', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: WalletType.Ledger };
    await pressMax();
    expect(requests().some(isMerge)).toBe(false);
    const [maxRequest] = mocks.maxAda.mock.calls.at(-1)! as [BuildRequest];
    expect(maxRequest.utxos).toHaveLength(200);
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    expect(dialog().text()).toContain('send.inputLimitMaxNote');
  });

  async function settle() {
    await flushPromises();
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }

  it.each(['[data-address]', '[data-amount]'])('keeps the reviewed Max payment after a queued edit to %s', async edit => {
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await dialog().get(edit).trigger('click');
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    const reviewed = mocks.signingOptions?.tx.value;
    expect(reviewed).toBeDefined();
    expect(requests().filter(request => !isMerge(request))).toHaveLength(1);
    await settle();
    expect(mocks.signingOptions?.tx.value).toBe(reviewed);
    expect(requests().filter(request => !isMerge(request))).toHaveLength(1);
    expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined();
  });

  it('builds the merges once when Max is pressed twice', async () => {
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([dialog().get('[data-max]').trigger('click'), dialog().get('[data-max]').trigger('click')]);
    await settle();
    expect(requests().filter(isMerge)).toHaveLength(1);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
  });

  it('reuses the merges for the same UTxO set', async () => {
    await pressMax();
    expect(requests().filter(isMerge)).toHaveLength(1);
    // Any change to the recipient rebuilds the payment; the merges stay as they are.
    await dialog().get('[data-address]').trigger('click');
    await settle();
    expect(requests().filter(isMerge)).toHaveLength(1);
    expect(requests().filter((request) => !isMerge(request)).length).toBeGreaterThan(1);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors.map((cbor) => JSON.parse(cbor).id)).toEqual(['merge-0000']);
  });

  it('drops the sweep when the amount is typed by hand', async () => {
    await pressMax();
    expect(dialog().text()).toContain('send.sweepPlanNote');
    await dialog().get('[data-amount]').trigger('click');
    await settle();
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    expect(dialog().text()).not.toContain('send.sweepPlanNote');
    const [request] = requests().slice(-1);
    expect(isMerge(request)).toBe(false);
    expect(request.utxos).toHaveLength(200);
  });

  // A typed amount (no Max) that the 200 largest of the 205 UTxOs, about 200 ADA, cannot
  // cover. Nexus refuses a payment its inputs fall short of, in its own words.
  const lovelaceOfRequest = (request: BuildRequest) => request.utxos.reduce((sum, input) => sum + Number(input.lovelace), 0);
  const likeNexus = async (request: BuildRequest) => {
    if (isMerge(request)) return buildResponse(request);
    const available = lovelaceOfRequest(request);
    const required = request.outputs.reduce((sum, output) => sum + Number(output.lovelace), 0) + 200_000;
    if (available < required) {
      throw new Error(`Insufficient ADA. Required: ${required / 1e6} ADA (${required} lovelace), available: ${available / 1e6} ADA (${available} lovelace)`);
    }
    return buildResponse(request);
  };

  async function typeLargeAmount() {
    mocks.build.mockImplementation(likeNexus);
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-amount-large]').trigger('click');
    await settle();
    await settle();
  }

  it('sends a typed amount the largest UTxOs cannot cover as merges and one payment', async () => {
    await typeLargeAmount();
    expect(requests().filter(isMerge)).toHaveLength(1);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
    expect(dialog().text()).toContain('send.sweepPlanNote');
    // The payment spends every merge output: Nexus is asked to use all the candidates.
    const payment = requests().filter((request) => !isMerge(request)).at(-1)!;
    expect(payment.selectAll).toBe(true);
    expect(payment.utxos).toHaveLength(200);
    expect(payment.outputs[0].lovelace).toBe('203000000');
    expect(dialog().find('.global-total__error').exists()).toBe(false);
    expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined();
  });

  it('goes back to one transaction once the typed amount fits the largest UTxOs again', async () => {
    await typeLargeAmount();
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
    await dialog().get('[data-amount]').trigger('click');
    await settle();
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    expect(dialog().text()).not.toContain('send.sweepPlanNote');
    const [request] = requests().slice(-1);
    expect(isMerge(request)).toBe(false);
    expect(request.selectAll).toBeFalsy();
  });

  // 201 token holders and 4 ADA-only UTxOs: a sweep must merge 6, so there is no plan. The
  // amount is still short only because of the limit; asking again cannot help, so it is asked once.
  it('says the balance is spread, once, when the wallet has too few ADA-only UTxOs to merge', async () => {
    const TOKEN = 'b'.repeat(56) + '4745524f';
    const holder = (n: number) => [{ txId: txId(n), index: 0 }, { address: 'own-address', value: { coins: 1_000_000 + n, assets: new Map([[TOKEN, BigInt(1)]]) } }];
    walletStore.utxos = [...Array.from({ length: 201 }, (_, n) => holder(n)), ...Array.from({ length: 4 }, (_, n) => utxo(500 + n, 1_000_000))] as never;
    // Bounded, so a dialog that kept asking ends instead of hanging the run: after ten
    // builds this Nexus stops answering in its own words.
    let calls = 0;
    mocks.build.mockImplementation(async (request: BuildRequest) => {
      calls += 1;
      if (calls > 10) throw new Error('stopped');
      return likeNexus(request);
    });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-amount-large]').trigger('click');
    await settle();
    await settle();
    expect(calls).toBeLessThanOrEqual(2);
    expect(dialog().get('.global-total__error').text()).toContain('send.inputLimitFragmented');
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
  });

  it('tells a wallet that cannot sweep that its balance is spread, not short', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: WalletType.Ledger };
    await typeLargeAmount();
    expect(requests().some(isMerge)).toBe(false);
    expect(dialog().get('.global-total__error').text()).toContain('send.inputLimitFragmented');
  });

  it('shows the error when a merge cannot be built, and recovers on the next Max', async () => {
    // The merge is the first build of a Max; the payment path keeps the default implementation.
    mocks.build.mockRejectedValueOnce(new Error('nexus down'));
    await pressMax();
    expect(dialog().get('.global-total__error').text()).toContain('nexus down');
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    expect(mocks.maxAda).not.toHaveBeenCalled();

    await dialog().get('[data-max]').trigger('click');
    await settle();
    expect(dialog().find('.global-total__error').exists()).toBe(false);
    expect(requests().filter(isMerge)).toHaveLength(2);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors.map((cbor) => JSON.parse(cbor).id)).toEqual(['merge-0000']);
    expect(dialog().text()).toContain('send.sweepPlanNote');
  });

  it('ignores Send entire wallet while a Max is running', async () => {
    // One token holder beside the ADA-only UTxOs: a rewrite would move its token onto the recipient.
    const unit = 'a'.repeat(56) + '746f6b656e';
    walletStore.utxos = [...fragmented(), [{ txId: txId(999), index: 0 }, { address: 'own-address', value: { coins: 2_000_000, assets: { [unit]: 1 } } }]] as never;
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([dialog().get('[data-max]').trigger('click'), dialog().get('[data-entire]').trigger('click')]);
    await settle();
    // The recipient still holds only ADA, and no payment Nexus was asked for carries the token.
    expect(dialog().get('[data-collectibles]').text()).toBe('0');
    expect(requests().filter(isMerge)).toHaveLength(1);
    const payments = requests().filter((request) => !isMerge(request));
    expect(payments.length).toBeGreaterThan(0);
    expect(payments.every((request) => request.outputs.every((output) => !output.assets?.length))).toBe(true);
    expect(mocks.maxAda).toHaveBeenCalledTimes(1);
  });

  it('the previous payment is not signable while the merges are rebuilt', async () => {
    // Max-ada first answers 0, so that Max schedules a plain rebuild instead of building: the one
    // way into runBuild that raises no shimmer. A second Max then builds a payment from the
    // current merges before that rebuild fires.
    mocks.maxAda.mockResolvedValueOnce({ max_lovelace: '0', estimated_fee: '0', change_min_utxo: '0', total_balance: '205020910' });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined();
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);

    // The UTxO set changes before that rebuild fires, so it has to add a merge for the UTxO that
    // arrived (the kept one no longer leaves room for it): hold that build.
    walletStore.utxos = [...fragmented(), utxo(999, 3_000_000)] as never;
    const held = deferred<{ tx_cbor: string }>();
    let heldRequest!: BuildRequest;
    mocks.build.mockImplementationOnce((request: BuildRequest) => { heldRequest = request; return held.promise; });
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    expect(requests().filter(isMerge)).toHaveLength(2);
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    expect(mocks.signingOptions?.active?.()).toBe(false);
    expect(dialog().get('.continue-button').attributes('disabled')).toBeDefined();

    held.resolve(buildResponse(heldRequest));
    await settle();
    expect(requests().filter(isMerge).at(-1)?.utxos).toHaveLength(2);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(2);
    expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined();
    expect(dialog().get('.global-total__fee').text()).toBe('- 0.6');
  });

  /** Like pressMax, but hands back the wrapper for its emitted events. */
  async function openMax() {
    const wrapper = await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await settle();
    return wrapper;
  }

  it('shows the merges being prepared, then the plan, while Max builds them', async () => {
    // 400 UTxOs take two merges, so the card can count one of them before the other is built.
    walletStore.utxos = Array.from({ length: 400 }, (_, n) => utxo(n, 1_000_000 + n)) as never;
    const held = deferred<{ tx_cbor: string }>();
    let heldRequest!: BuildRequest;
    mocks.build.mockImplementationOnce((request: BuildRequest) => { heldRequest = request; return held.promise; });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    const track = dialog().get('.sweep-plan__track');
    expect(track.attributes('aria-valuemax')).toBe('2');
    expect(track.attributes('aria-valuenow')).toBe('1');
    // Both titles sit in one cell (the hidden one sizing it, #1442), so read the card's name.
    expect(dialog().get('.sweep-plan').attributes('aria-label')).toContain('send.sweepPreparing');
    expect(dialog().find('.max-limit-note').exists()).toBe(false);

    held.resolve(buildResponse(heldRequest));
    await settle();
    expect(dialog().find('.sweep-plan__track').exists()).toBe(false);
    expect(dialog().get('.sweep-plan').attributes('aria-label')).toContain('send.sweepPlanTitle');
    expect(dialog().text()).toContain('send.sweepPlanNote');
    expect(dialog().text()).toContain('send.sweepFeeBreakdown');
    expect(dialog().get('.global-total__fee').text()).toBe('- 0.6');
  });

  // The dialog is centred: any row that comes or goes moves all of it. While a sweep is in
  // play the fee split keeps its row, a shimmer until the figures arrive. The plan itself
  // opens in a drawer beside the dialog, so it adds no height to the step.
  it('keeps the fee split row from the first merge to the plan', async () => {
    walletStore.utxos = Array.from({ length: 400 }, (_, n) => utxo(n, 1_000_000 + n)) as never;
    const held = deferred<{ tx_cbor: string }>();
    let heldRequest!: BuildRequest;
    mocks.build.mockImplementationOnce((request: BuildRequest) => { heldRequest = request; return held.promise; });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    expect(dialog().find('.global-total__breakdown').exists()).toBe(false);

    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    expect(dialog().get('.global-total__breakdown').find('.g-skeleton').exists()).toBe(true);

    held.resolve(buildResponse(heldRequest));
    await settle();
    const breakdown = dialog().get('.global-total__breakdown');
    expect(breakdown.find('.g-skeleton').exists()).toBe(false);
    expect(breakdown.text()).toContain('send.sweepFeeBreakdown');
  });

  // What only a sweep needs sits beside the dialog, so neither step scrolls for it.
  it('opens the plan in a drawer beside the dialog, and the timeline there on the summary', async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    try {
      await pressMax();
      expect(dialog().find('.base-dialog__drawer-host .sweep-plan').exists()).toBe(true);
      expect(dialog().find('.step-recipients-inner .sweep-plan').exists()).toBe(false);

      await dialog().get('.continue-button').trigger('click');
      await flushPromises();
      await vi.advanceTimersByTimeAsync(1000);
      expect(dialog().find('.base-dialog__drawer-host .sweep-plan').exists()).toBe(false);
      expect(dialog().find('.base-dialog__drawer-host .sweep-timeline').exists()).toBe(true);
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it('takes the preparing card down when a merge cannot be built', async () => {
    mocks.build.mockRejectedValueOnce(new Error('nexus down'));
    await pressMax();
    expect(dialog().find('.sweep-plan').exists()).toBe(false);
    expect(dialog().get('.global-total__error').text()).toContain('nexus down');
  });

  it('shows where a sweep stopped, offers Try again, and clears the stop on the next attempt', async () => {
    await openMax();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    mocks.signingOptions!.onProgress!({ phase: 'sending', step: 1, total: 2 });
    await flushPromises();
    expect(dialog().get('.sweep-progress').text()).toContain('send.sweepSending');
    expect(dialog().get('.send-dialog__auth').isVisible()).toBe(false);

    mocks.signingOptions!.onProgress!(null);
    mocks.signingOptions!.onInterrupted!({ step: 1, total: 2, mergesSent: 0, reason: 'the node refused it' });
    await flushPromises();
    const alert = dialog().get('.sweep-progress__alert');
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('send.sweepStoppedTitle');
    expect(alert.text()).toContain('the node refused it');
    expect(dialog().get('.send-dialog__auth').isVisible()).toBe(true);
    expect(dialog().get('.continue-button').text()).toBe('common.tryAgain');

    mocks.signingOptions!.onProgress!({ phase: 'signing', step: 1, total: 2 });
    await flushPromises();
    expect(dialog().find('.sweep-progress__alert').exists()).toBe(false);
    expect(dialog().get('.continue-button').text()).toBe('wallet.sign');
  });

  // With auto-submit on (the default), Sign signs and sends: it is the slide control. After a stop
  // it offers to slide again, which retries through the same handler as the Try again button.
  it('with auto-submit on, a stopped sweep offers to slide again, and the retry is Sign\'s handler', async () => {
    walletStore.config = { txAutoSubmit: true };
    try {
      await openMax();
      await dialog().get('.continue-button').trigger('click');
      await flushPromises();
      mocks.signer!.spendingPassword.value = 'approved';
      await flushPromises();
      const slide = () => dialog().get('[role="slider"]');
      expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
      expect(dialog().find('.continue-button').exists()).toBe(false);

      // Sending: the signer is busy, the control held.
      mocks.signer!.loading.value = true;
      mocks.signingOptions!.onProgress!({ phase: 'sending', step: 1, total: 2 });
      await flushPromises();
      expect(slide().attributes('aria-busy')).toBe('true');
      expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');

      mocks.signingOptions!.onProgress!(null);
      mocks.signingOptions!.onInterrupted!({ step: 1, total: 2, mergesSent: 0, reason: 'the node refused it' });
      mocks.signer!.loading.value = false;
      await flushPromises();
      expect(dialog().get('.sweep-progress__alert').text()).toContain('send.sweepStoppedTitle');
      expect(dialog().get('.send-dialog__auth').isVisible()).toBe(true);
      expect(slide().attributes('aria-label')).toBe('slideConfirm.tryAgain');
      expect(slide().attributes('aria-disabled')).toBeUndefined();

      // The retry: Sign's handler, whose first progress clears the stop.
      mocks.sign.mockImplementation(async () => {
        mocks.signer!.loading.value = true;
        mocks.signingOptions!.onProgress!({ phase: 'signing', step: 1, total: 2 });
      });
      await slide().trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(mocks.sign.mock.calls).toEqual([[]]);
      expect(dialog().find('.sweep-progress__alert').exists()).toBe(false);
      expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');
    } finally {
      walletStore.config = {};
    }
  });

  it('with auto-submit on, offers no slide once the final payment may have gone out', async () => {
    walletStore.config = { txAutoSubmit: true };
    try {
      await openMax();
      await dialog().get('.continue-button').trigger('click');
      await flushPromises();
      expect(dialog().find('[role="slider"]').exists()).toBe(true);
      mocks.signingOptions!.onInterrupted!({ step: 2, total: 2, mergesSent: 1, reason: 'no receipt', unconfirmedStep: 'payment' });
      await flushPromises();
      expect(dialog().find('[role="slider"]').exists()).toBe(false);
      expect(dialog().find('.continue-button').exists()).toBe(false);
    } finally {
      walletStore.config = {};
    }
  });

  it('forgets where a sweep stopped once the user goes back, since the signer forgets what it sent', async () => {
    await openMax();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    mocks.signingOptions!.onProgress!({ phase: 'sending', step: 1, total: 2 });
    mocks.signingOptions!.onProgress!(null);
    mocks.signingOptions!.onInterrupted!({ step: 1, total: 2, mergesSent: 0, reason: 'the node refused it' });
    await flushPromises();
    expect(dialog().find('.sweep-progress__alert').exists()).toBe(true);

    const back = dialog().findAll('button').find((button) => button.text().includes('common.back'))!;
    await back.trigger('click');
    await flushPromises();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    expect(dialog().find('.sweep-progress__alert').exists()).toBe(false);
    expect(dialog().find('.sweep-progress').exists()).toBe(false);
    expect(dialog().get('.continue-button').text()).toBe('wallet.sign');
  });

  it('stays open on what went out after a sweep, until Done', async () => {
    // The module mock above carries only toCurrency; the done panel also truncates.
    Object.assign((await import('@/shared/utils/filters')).default, { truncate: (value: string) => value });
    const wrapper = await openMax();
    const paymentId = 'b'.repeat(64);
    // The signer asks closeOnSuccess right after onSuccess.
    mocks.signingOptions!.onSuccess!(paymentId);
    expect(mocks.signingOptions?.closeOnSuccess?.()).toBe(false);
    await flushPromises();
    const done = dialog().get('.sweep-done');
    expect(done.text()).toContain('send.sweepDoneTitle');
    expect(done.text()).toContain('send.sweepDoneTransactions');
    expect(done.text()).toContain('send.sweepDoneTo');
    expect(done.get('a.sweep-done__explorer').attributes('href')).toBe(`https://cexplorer.io/tx/${paymentId}`);
    expect(dialog().find('.continue-button').exists()).toBe(false);
    expect(wrapper.emitted('close')).toBeUndefined();

    await done.get('.sweep-done__button').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('closes after a single send as before', async () => {
    await openSend();
    await dialog().get('[data-amount]').trigger('click');
    await settle();
    expect(mocks.signingOptions?.prerequisites?.value).toBeNull();
    mocks.signingOptions!.onSuccess!('c'.repeat(64));
    expect(mocks.signingOptions?.closeOnSuccess?.()).toBe(true);
    await flushPromises();
    expect(dialog().find('.sweep-done').exists()).toBe(false);
  });

  // gero-backend limits /api/tx/* per IP; a sweep's merges can run into its minute window.
  // The wait-and-retry lives in buildTransferTx, which this spec mocks: the first merge
  // build below stands in for it, with a post that is refused with a 429 once.
  it('waits out the request limit on a merge build instead of failing, and says so meanwhile', async () => {
    const released = deferred<void>();
    const rateLimited = Object.assign(new Error('Too many requests — slow down'), { response: { status: 429 } });
    const post = vi.fn().mockRejectedValueOnce(rateLimited).mockImplementation(async (request: BuildRequest) => buildResponse(request));
    let options: NexusCallOptions | undefined;
    mocks.build.mockImplementationOnce(async (request: BuildRequest, _network: string, callOptions?: NexusCallOptions) => {
      options = callOptions;
      try {
        return await post(request);
      } catch (error) {
        if (!callOptions?.rateLimitRetry || (error as { response?: { status?: number } }).response?.status !== 429) throw error;
        callOptions.onRateLimited?.(2000);
        await released.promise;
        return post(request);
      }
    });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    expect(options).toMatchObject({ rateLimitRetry: true, signal: expect.any(AbortSignal), onRateLimited: expect.any(Function) });
    expect(dialog().text()).toContain('send.sweepPreparingWaiting');
    expect(dialog().get('.sweep-plan__track').attributes('aria-valuenow')).toBe('0');
    expect(dialog().find('.global-total__error').exists()).toBe(false);

    released.resolve();
    await settle();
    expect(dialog().text()).not.toContain('send.sweepPreparingWaiting');
    expect(dialog().find('.global-total__error').exists()).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors.map((cbor) => JSON.parse(cbor).id)).toEqual(['merge-0000']);
    expect(dialog().text()).toContain('send.sweepPlanNote');
  });

  it('gives up on the merges being built when the dialog is closed and reopened', async () => {
    let signal: AbortSignal | undefined;
    // Like the real build, the held merge rejects with the abort once the dialog gives it up.
    mocks.build.mockImplementationOnce((_request: BuildRequest, _network: string, callOptions?: NexusCallOptions) =>
      new Promise((_resolve, reject) => {
        signal = callOptions?.signal;
        signal?.addEventListener('abort', () => reject(signal?.reason));
      }));
    const wrapper = await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    expect(signal?.aborted).toBe(false);
    expect(dialog().find('.sweep-plan__track').exists()).toBe(true);

    await wrapper.setProps({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    await settle();
    expect(signal?.aborted).toBe(true);
    // The abort is not an error, and the abandoned Max does not go on in the fresh dialog.
    expect(dialog().find('.global-total__error').exists()).toBe(false);
    expect(dialog().find('.sweep-plan').exists()).toBe(false);
    expect(mocks.maxAda).not.toHaveBeenCalled();
  });

  // Every merge build counts against the server's request limit, and a wallet that
  // receives often would otherwise rebuild them all on almost every press of Max.
  it('keeps the merges when Max is pressed again after an amount was typed', async () => {
    await pressMax();
    expect(requests().filter(isMerge)).toHaveLength(1);
    await dialog().get('[data-amount]').trigger('click');
    await settle();
    await dialog().get('[data-max]').trigger('click');
    await settle();
    expect(requests().filter(isMerge)).toHaveLength(1);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
  });

  it('merges only what arrived since, when a payment lands between two presses of Max', async () => {
    await pressMax();
    walletStore.utxos = [...fragmented(), utxo(999, 500_000)] as never;
    await dialog().get('[data-max]').trigger('click');
    await settle();
    const merges = requests().filter(isMerge);
    expect(merges).toHaveLength(2);
    // The new UTxO and the smallest one the payment held: one more merge of two.
    expect(merges[1].utxos).toHaveLength(2);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(2);
    expect(requests().filter((request) => !isMerge(request)).at(-1)!.utxos).toHaveLength(200);
  });

  it('keeps the merges when the dialog is closed and opened again', async () => {
    const wrapper = await openMax();
    expect(requests().filter(isMerge)).toHaveLength(1);
    await wrapper.setProps({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    await settle();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await settle();
    expect(requests().filter(isMerge)).toHaveLength(1);
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
  });

  it('stops a merge build whose input is spent meanwhile when the merges built before still serve', async () => {
    // As in "the previous payment is not signable while the merges are rebuilt": a second Max
    // builds the payment from one merge, then the rebuild the first Max scheduled adds a merge
    // for a UTxO that arrived. Hold that merge.
    mocks.maxAda.mockResolvedValueOnce({ max_lovelace: '0', estimated_fee: '0', change_min_utxo: '0', total_balance: '205020910' });
    await openSend();
    await dialog().get('[data-address]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    await dialog().get('[data-max]').trigger('click');
    await flushPromises();
    const arrived = [...fragmented(), utxo(999, 3_000_000)];
    walletStore.utxos = arrived as never;
    let heldRequest!: BuildRequest;
    let signal: AbortSignal | undefined;
    let resolveHeld!: (value: { tx_cbor: string }) => void;
    mocks.build.mockImplementationOnce((request: BuildRequest, _network: string, callOptions?: NexusCallOptions) =>
      new Promise((resolve, reject) => {
        heldRequest = request;
        resolveHeld = resolve;
        signal = callOptions?.signal;
        signal?.addEventListener('abort', () => reject(signal?.reason));
      }));
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    expect(requests().filter(isMerge)).toHaveLength(2);

    // One of the held merge's own inputs is spent elsewhere, which leaves the payment room for
    // the rest beside the first merge: Max needs no new merge, and the held one is stopped.
    const firstMerge = new Set(requests().filter(isMerge)[0].utxos.map((input) => input.txHash));
    const gone = heldRequest.utxos.find((input) => !firstMerge.has(input.txHash))!.txHash;
    walletStore.utxos = arrived.filter((entry) => (entry[0] as { txId: string }).txId !== gone) as never;
    await dialog().get('[data-max]').trigger('click');
    await settle();
    expect(signal?.aborted).toBe(true);

    // Had it gone on, its merges, one spending the UTxO that is gone, would replace those that serve.
    resolveHeld(buildResponse(heldRequest));
    await settle();
    expect(mocks.signingOptions?.prerequisites?.value?.cbors).toHaveLength(1);
    expect(requests().filter((request) => !isMerge(request)).at(-1)!.utxos.some((input) => input.txHash === gone)).toBe(false);
    expect(dialog().find('.global-total__error').exists()).toBe(false);
  });
});

describe('Send entire wallet while staked', () => {
  const store = walletStore as unknown as { account: unknown; loggedWallet: Record<string, unknown> };
  const network = networkStore as unknown as { epochParams: unknown };
  beforeEach(() => {
    walletStore.utxos = [utxo(1, 50_000_000)] as never;
    store.loggedWallet = { ...store.loggedWallet, stakeAddress: 'stake1own' };
    store.account = { pool_id: 'pool1abc', withdrawable_amount: '0' };
    network.epochParams = { stakeKeyDeposit: 2_000_000, coinsPerUtxoByte: 4310 };
  });
  afterEach(() => {
    store.account = undefined;
    network.epochParams = null;
  });

  const prompt = () => dialog().find('[data-testid="entire-wallet-unstake-first"]');

  it('asks about unstaking before it sends anything, and sends on "without unstaking"', async () => {
    await openSend();
    await dialog().get('[data-entire]').trigger('click');
    await flushPromises();
    expect(prompt().exists()).toBe(true);
    expect(dialog().text()).toContain('send.entireWalletUnstake.intro');
    expect(dialog().get('[data-testid="entire-wallet-unstake-deposit"]').text()).toBe('2');
    expect(dialog().find('[data-testid="entire-wallet-unstake-rewards"]').exists()).toBe(false);
    expect(mocks.maxAda).not.toHaveBeenCalled();

    await dialog().get('[data-testid="entire-wallet-send-anyway"]').trigger('click');
    await flushPromises();
    expect(mocks.maxAda).toHaveBeenCalledTimes(1);

    // Declined once: the next press goes straight through.
    await dialog().get('[data-entire]').trigger('click');
    await flushPromises();
    expect(mocks.maxAda).toHaveBeenCalledTimes(2);
  });

  it('starts the unstake instead of the send on "Unstake first"', async () => {
    await openSend();
    await dialog().get('[data-entire]').trigger('click');
    await flushPromises();
    await prompt().trigger('click');
    await flushPromises();
    expect(mocks.unstake).toHaveBeenCalledTimes(1);
    expect(mocks.maxAda).not.toHaveBeenCalled();
    expect(dialog().get('[data-collectibles]').text()).toBe('0');
  });

  it('lists rewards the send would leave behind', async () => {
    // No DRep: auto-withdraw cannot attach them, so they stay with the stake key too.
    store.account = { pool_id: 'pool1abc', withdrawable_amount: '3500000' };
    await openSend();
    await dialog().get('[data-entire]').trigger('click');
    await flushPromises();
    expect(dialog().get('[data-testid="entire-wallet-unstake-rewards"]').text()).toBe('3.5');
  });

  it('does not ask when the stake key is not registered', async () => {
    store.account = { withdrawable_amount: '0' };
    await openSend();
    await dialog().get('[data-entire]').trigger('click');
    await flushPromises();
    expect(prompt().exists()).toBe(false);
    expect(mocks.maxAda).toHaveBeenCalledTimes(1);
  });
});

// The tap that sends, for a wallet signed here, is the slide control (GSlideConfirm): Sign with
// auto-submit on, the Confirm after signing with it off. It calls the button's own handler.
describe('Quick Send slide to send', () => {
  const slide = () => dialog().get('[role="slider"]');
  async function pressEnter() {
    await slide().trigger('keydown', { key: 'Enter' });
    await flushPromises();
  }
  function held() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
  }

  afterEach(() => { walletStore.config = {}; });

  /** On the summary of a 2 ADA payment, with this wallet configuration and spending password. */
  async function atSummary(config: Record<string, unknown>, password = 'approved') {
    walletStore.config = config;
    const wrapper = await openSend();
    await dialog().get('[data-amount]').trigger('click');
    await vi.advanceTimersByTimeAsync(500);
    await flushPromises();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    mocks.signer!.spendingPassword.value = password;
    await flushPromises();
    return wrapper;
  }

  it('with auto-submit on, Sign is "Slide to sign and send", and Enter on it calls Sign\'s handler', async () => {
    await atSummary({ txAutoSubmit: true }, '');
    expect(dialog().find('.continue-button').exists()).toBe(false);
    expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
    expect(slide().attributes('data-test')).toBe('send-dialog-submit');
    // No password yet: Sign was disabled, and so is the slide.
    expect(slide().attributes('aria-disabled')).toBe('true');
    await pressEnter();
    expect(mocks.sign).not.toHaveBeenCalled();

    mocks.signer!.spendingPassword.value = 'approved';
    await flushPromises();
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    await pressEnter();
    // nextStep, as the button: the signer's handleSign, with no argument.
    expect(mocks.sign.mock.calls).toEqual([[]]);
  });

  it('with auto-submit off, Sign stays a button and the Confirm that sends becomes "Slide to send"', async () => {
    await atSummary({});
    expect(dialog().find('[role="slider"]').exists()).toBe(false);
    const sign = dialog().get('.continue-button');
    expect(sign.text()).toBe('wallet.sign');
    await sign.trigger('click');
    await flushPromises();
    expect(mocks.sign).toHaveBeenCalledTimes(1);

    // Signed: the next tap submits.
    mocks.signer!.isSubmit.value = true;
    await flushPromises();
    expect(dialog().find('.continue-button').exists()).toBe(false);
    expect(slide().attributes('aria-label')).toBe('slideConfirm.send');
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    await pressEnter();
    // The button's call and the slide's are the same.
    expect(mocks.sign.mock.calls).toEqual([[], []]);
  });

  it.each([WalletType.Ledger, WalletType.Trezor, WalletType.Keystone])('a %s wallet keeps its Sign and Confirm buttons: the device confirms', async (type) => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type };
    await atSummary({ txAutoSubmit: true });
    expect(dialog().find('[role="slider"]').exists()).toBe(false);
    expect(dialog().get('.continue-button').text()).toBe('wallet.sign');
    mocks.signer!.isSubmit.value = true;
    await flushPromises();
    expect(dialog().find('[role="slider"]').exists()).toBe(false);
    expect(dialog().get('.continue-button').text()).toBe('common.confirm');
  });

  it('a Google wallet signs here too: its Sign is the slide, with no password to type', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type: WalletType.Google };
    await atSummary({ txAutoSubmit: true }, '');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
    expect(slide().attributes('aria-disabled')).toBeUndefined();
  });

  it('a PassKey wallet keeps the buttons of its PassKey section', async () => {
    await atSummary({ txAutoSubmit: false });
    mocks.signer!.isPrfWallet.value = true;
    await flushPromises();
    expect(dialog().find('[role="slider"]').exists()).toBe(false);
    mocks.signer!.isSubmit.value = true;
    await flushPromises();
    expect(dialog().find('[role="slider"]').exists()).toBe(false);
    expect(dialog().find('.continue-button').exists()).toBe(false);
  });

  it('holds the slide while the send is out and after it went out: no second send', async () => {
    await atSummary({ txAutoSubmit: true });
    const out = held();
    mocks.sign.mockImplementation(async () => {
      mocks.signer!.loading.value = true;
      await out.promise;
      mocks.signingOptions!.onSuccess!('c'.repeat(64));
      mocks.signer!.loading.value = false;
    });
    await pressEnter();
    expect(slide().attributes('aria-busy')).toBe('true');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');
    await pressEnter();
    expect(mocks.sign).toHaveBeenCalledTimes(1);

    out.resolve();
    await flushPromises();
    // Sent: the dialog closes (its parent's isOpen), and until then the control stays held.
    expect(slide().attributes('aria-disabled')).toBe('true');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');
    await pressEnter();
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });

  it('after a send that failed, offers to slide again, which calls Sign\'s handler again', async () => {
    await atSummary({ txAutoSubmit: true });
    // Refused (a wrong password, a node that said no): nothing went out, the reason is on screen.
    mocks.sign.mockImplementation(async () => {
      mocks.signer!.loading.value = true;
      await Promise.resolve();
      mocks.signer!.loading.value = false;
    });
    await pressEnter();
    expect(slide().attributes('aria-label')).toBe('slideConfirm.tryAgain');
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    await pressEnter();
    expect(mocks.sign.mock.calls).toEqual([[], []]);

    // Back to the recipients and on again: a new review, the plain instruction.
    const back = dialog().findAll('button').find((button) => button.text().includes('common.back'))!;
    await back.trigger('click');
    await flushPromises();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
  });
});
