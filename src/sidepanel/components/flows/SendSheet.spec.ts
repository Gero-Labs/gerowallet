import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import type { Cardano } from '@cardano-sdk/core';
import type { UR } from '@keystonehq/keystone-sdk';
import { deferred } from '@test/helpers/dialogControls';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { createTestVuetify } from '@test/helpers/vuetify';

const mocks = vi.hoisted(() => ({ confirmDecimals: vi.fn(), send: vi.fn(), build: vi.fn(), minCoin: vi.fn(), ledger: vi.fn(), trezor: vi.fn(), qr: vi.fn(), parseQr: vi.fn(), success: vi.fn(), built: new Map<string, unknown>() }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ loggedWallet: {}, utxos: [], keys: {}, tokens: {}, collections: {}, contacts: {}, config: {}, isLocked: false }) }));
vi.mock('@/stores/networkStore', async () => ({ networkStore: (await import('vue')).reactive({ tip: {}, epochParams: {} }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isCrossDeviceSigningEnabled: () => true, state: { flags: { isTrezorWebUsbEnabled: true } } } }));
vi.mock('@/stores/remoteSigningStore', () => ({ remoteSigningStore: { ensureLoaded: async () => {}, isEnabled: () => true, hasTrustedSigner: () => true, requiresRemoteForSend: () => false } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.send } }));
// gero-backend's confirmation is verifiedDecimals.spec.ts's subject; here, what the sheet does with it.
vi.mock('@/shared/utils/verifiedDecimals', () => ({ confirmTokenDecimals: mocks.confirmDecimals }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({ serializeCardanoJsSdkTx: (tx: unknown) => JSON.stringify(tx) }));
vi.mock('@cardano-sdk/core', () => ({ Serialization: {
  Transaction: { fromCbor: (cbor: string) => ({ toCore: () => mocks.built.get(cbor) ?? JSON.parse(cbor) }) },
  TransactionWitnessSet: { fromCore: () => ({ toCbor: () => 'hardware-witness' }) },
} }));
vi.mock('@cardano-sdk/util', () => ({ HexBlob: (value: string) => value }));
vi.mock('@cardano-sdk/tx-construction', () => ({ computeMinimumCoinQuantity: () => mocks.minCoin }));
vi.mock('@/api/nexus-tx-api', () => ({ nexusTxApi: { buildTransferTx: mocks.build }, walletUtxosToNexusInputs: () => [], txOutToNexusOutput: (v: unknown) => v, requiredAssetsFromOutputs: () => [] }));
vi.mock('@/shared/utils/ledger', () => ({ default: { txToLedger: mocks.ledger, ledgerErrorHandling: vi.fn() } }));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: mocks.trezor }));
vi.mock('@/shared/utils/keystone', () => ({ createKeystoneSignRequest: mocks.qr, parseSignature: mocks.parseQr,
  // The real reader's request-id binding, over the parseQr stub (hash binding: keystoneTxWitnessSet.spec.ts).
  keystoneTxWitnessSet: async (ur: unknown, ctx: { requestId?: string }) => {
    const signature = mocks.parseQr(ur) as { requestId?: string; witnessSet?: string } | undefined;
    if (!signature?.witnessSet || (ctx.requestId && signature.requestId !== ctx.requestId)) throw new Error('Invalid Keystone signature');
    return signature.witnessSet;
  },
}));
vi.mock('@/shared/utils/resolver', () => ({ applyTokenImageOverride: () => '' }));
vi.mock('@/api/ada-handle.api', () => ({ default: { resolve: vi.fn() } }));
vi.mock('@/utils/assets', () => ({ default: { resolveIcon: () => '' } }));
vi.mock('@/utils/networks', () => ({ default: { resolveNetwork: () => ({}), resolveCurrencyTicker: () => 'ADA' } }));
vi.mock('@/utils/rules', () => ({ default: { recipientRules: () => () => true } }));
vi.mock('@/shared/utils/filters', () => ({ default: { toCurrency: String } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), end: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: mocks.success } }));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));
// The SDK is stubbed here, so the payment-link reader is too: its own spec reads real addresses.
vi.mock('@/shared/utils/cip13', () => ({
  CIP13_REFUSAL_KEYS: { amountComma: 'paymentLink.error.amountComma' },
  isCip13Link: (text: string) => text.startsWith('web+cardano:'),
  parseCip13: (text: string) => (text.includes(',')
    ? { ok: false, refusal: 'amountComma' }
    : { ok: true, payment: { address: 'addr1payee', lovelace: 12_500_000n, amountAda: '12.5', ignored: ['memo'] } }),
}));
vi.mock('../../composables/useChainContext', async () => {
  const { ref } = await import('vue');
  return { useChainContext: () => ({ themeColors: ref({ primary: 'green' }) }) };
});
vi.mock('@/modules/dashboard/dialogs/QRAddressScannerDialog.vue', () => ({ default: { template: '<span />' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<span />' } }));
vi.mock('../KeystoneSignSheet.vue', () => ({ default: { template: '<span />' } }));

import SendSheet from './SendSheet.vue';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, Network, WalletType } from '@/models/types';

interface View {
  publicMessage: string;
  tx: Cardano.Tx | undefined; step: number; address: string; paymentAddress: string; adaAmount: string;
  spendingPassword: string; txSuccess: boolean; txBuilt: boolean; passwordError: string; txBuildError: string;
  extraTokens: { unit: string; sendAmount: string; decimals?: number; balance?: string }[]; selectedNfts: { unit: string; toSendQuantity: number }[];
  signAndSubmit(): Promise<void>; signLedger(): Promise<void>; signTrezor(): Promise<void>;
  signOnAnotherDevice(): Promise<void>; onPassKeySuccess(key: Uint8Array): Promise<void>;
  signKeystone(): Promise<void>; onKeystoneScan(ur: UR): Promise<void>; onClose(open: boolean): void;
  goToStep(step: number): Promise<void>;
  setAdaMax(): void; setTokenMax(index: number): void; fillMinAda(): void;
  addressError: string; linkNote: { amount?: string; ignored: string } | null;
  onAddressInput(value: string): void; onQRScan(address: string, payment?: { address: string; amountAda?: string; ignored: string[] }): void;
}
const transaction = (id = 'original') => ({ body: { id, fee: 1 } }) as unknown as Cardano.Tx;
const methods = () => mocks.send.mock.calls.map(([message]) => message.method);
function render(realBottomSheet = false) {
  const wrapper = shallowMount(SendSheet, { props: { modelValue: !realBottomSheet }, global: {
    renderStubDefaultSlot: true,
    plugins: realBottomSheet ? [createTestVuetify()] : [],
    stubs: realBottomSheet ? { BottomSheet: false, VBtn: false, VIcon: false } : {},
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }), warnHandler: () => {} },
  } });
  const view = wrapper.vm as unknown as View;
  view.step = 4;
  view.tx = transaction();
  view.spendingPassword = 'approved';
  return { wrapper, view };
}
enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  walletStore.loggedWallet = { id: 1, chain: Blockchain.CARDANO, network: Network.MAINNET, type: WalletType.Normal } as never;
  walletStore.isLocked = false;
  // Module-level mock stores outlive each test; reset what individual tests assign.
  walletStore.account = undefined as never;
  networkStore.epochParams = {} as never;
  mocks.minCoin.mockReturnValue(1n);
  // gero-backend confirms the decimals each amount was typed with.
  mocks.confirmDecimals.mockImplementation(async (used: { unit: string; decimals: number }[]) => new Map(used.map((u) => [u.unit, u.decimals])));
  mocks.send.mockImplementation(async ({ method }) => {
    if (method === MessageTypes.VERIFY_SPENDING_PASSWORD) return { data: { success: true } };
    if (method === MessageTypes.SIGN_TX) return { data: { witnesses: 'witness' } };
    return { data: { txId: 'submitted' } };
  });
});

describe('side-panel exact transaction amounts', () => {
  beforeEach(() => {
    // Like Nexus: the built transaction carries the requested output. The review is
    // read from the built transaction, so it must contain what was asked for.
    mocks.build.mockImplementation(async (request: { outputs: Cardano.TxOut[] }) => {
      const key = `built-${mocks.built.size}`;
      mocks.built.set(key, { body: { id: 'original', fee: 1, outputs: request.outputs } });
      return { tx_cbor: key };
    });
    networkStore.epochParams = { coinsPerUtxoByte: 1 } as never;
  });

  it('refuses to review a built transaction that lacks the requested output', async () => {
    mocks.build.mockResolvedValueOnce({ tx_cbor: JSON.stringify(transaction()) });
    const { view } = render();
    Object.assign(view, { step: 2, address: 'recipient', paymentAddress: 'recipient', adaAmount: '5' });
    await view.goToStep(3);
    expect(view.txBuilt).toBe(false);
    expect(view.step).toBe(2);
  });
  const recipient = () => {
    const { view } = render();
    view.step = 2;
    view.address = 'recipient';
    view.paymentAddress = 'recipient';
    return view;
  };
  const output = (): Cardano.TxOut => mocks.build.mock.calls[0][0].outputs[0];

  it('includes the public message in the payment and invalidates approval when edited', async () => {
    const view = recipient();
    view.adaAmount = '5';
    view.publicMessage = 'Funding\nDecember';
    await view.goToStep(3);
    expect(mocks.build.mock.calls[0][0].metadata).toEqual({ 674: { msg: ['Funding', 'December'] } });
    expect(view.txBuilt).toBe(true);
    view.publicMessage = '';
    expect(view.txBuilt).toBe(false);
    expect(view.tx).toBeUndefined();
  });

  it.each(['', 'invalid', '0', '-1', '0.0000001'])('does not build when ADA input %s has no positive base-unit amount', async amount => {
    const view = recipient();
    view.adaAmount = amount;
    await view.goToStep(3);
    expect(mocks.build).not.toHaveBeenCalled();
    expect(view.step).toBe(2);
  });

  it('does not build a token-only transfer smaller than one token base unit', async () => {
    const view = recipient();
    view.extraTokens = [{ unit: 'token', sendAmount: '0.001', decimals: 2 }];
    await view.goToStep(3);
    expect(mocks.build).not.toHaveBeenCalled();
    expect(view.step).toBe(2);
  });

  it.each([['2', '0.001'], ['2', '1.239'], ['2', '-1'], ['2.0000001', '1']])('does not build ADA %s with token %s when the build would change an amount', async (ada, amount) => {
    const view = recipient();
    view.adaAmount = ada;
    view.extraTokens = [{ unit: 'token', sendAmount: amount, decimals: 2 }];
    await view.goToStep(3);
    expect(mocks.build).not.toHaveBeenCalled();
    expect(view.step).toBe(2);
  });

  it('confirms the decimals each typed token amount is converted with, and builds nothing when they are refused', async () => {
    const view = recipient();
    view.adaAmount = '2';
    view.extraTokens = [{ unit: 'token', sendAmount: '1.5', decimals: 2 }, { unit: 'unsent', sendAmount: '', decimals: 6 }];
    await view.goToStep(3);
    expect(mocks.confirmDecimals).toHaveBeenCalledWith([{ unit: 'token', decimals: 2 }], walletStore.loggedWallet);
    expect(view.txBuilt).toBe(true);
    expect(output().value.assets?.get('token' as Cardano.AssetId)).toBe(150n);

    mocks.build.mockClear();
    mocks.confirmDecimals.mockRejectedValueOnce(new Error('txGuard.tokenDecimalsMismatch'));
    const refused = recipient();
    refused.adaAmount = '2';
    refused.extraTokens = [{ unit: 'token', sendAmount: '1.5', decimals: 2 }];
    await refused.goToStep(3);
    expect(mocks.build).not.toHaveBeenCalled();
    expect(refused.txBuilt).toBe(false);
    expect(refused.txBuildError).toBe('txGuard.tokenDecimalsMismatch');
  });

  it('converts with the decimals gero-backend confirms', async () => {
    // The sheet uses the confirmed figure, not its own (the real check refuses any difference).
    mocks.confirmDecimals.mockImplementationOnce(async () => new Map([['token', 6]]));
    const view = recipient();
    view.adaAmount = '2';
    view.extraTokens = [{ unit: 'token', sendAmount: '1.5', decimals: 2 }];
    await view.goToStep(3);
    expect(output().value.assets?.get('token' as Cardano.AssetId)).toBe(1_500_000n);
  });

  it('reviews the exact built output, including the minimum-ADA top-up', async () => {
    mocks.minCoin.mockReturnValue(1500000n);
    const { wrapper, view } = render();
    Object.assign(view, { step: 2, address: 'recipient', paymentAddress: 'recipient', adaAmount: '' });
    view.extraTokens = [{ unit: 'token', sendAmount: '.29e1', decimals: 2 }];
    await view.goToStep(3);
    await flushPromises();
    const review = wrapper.get('.review-card').text();
    expect(review).toContain('1.5 ₳');
    expect(review).toContain('2.9');
    expect(review).not.toContain('.29e1');
  });

  it.each([
    ['0.29', 2, 29n],
    ['.5e1', 2, 500n],
    ['.29e1', 2, 290n],
    ['9007199254740993', 0, 9007199254740993n],
    ['9007199254.740993', 6, 9007199254740993n],
  ] as const)('preserves token %s at %i decimals in minimum-ADA calculation and build output', async (amount, decimals, units) => {
    const view = recipient();
    view.extraTokens = [{ unit: 'token', sendAmount: amount, decimals }];
    await flushPromises();
    expect(mocks.minCoin).toHaveBeenCalled();
    expect((mocks.minCoin.mock.calls[0][0] as Cardano.TxOut).value.assets?.get('token' as Cardano.AssetId)).toBe(units);
    await view.goToStep(3);
    expect(view.txBuilt).toBe(true);
    expect(output().value.assets?.get('token' as Cardano.AssetId)).toBe(units);
  });

  it.each([['1.005', 1005000n], ['.5e1', 5000000n], ['.29e1', 2900000n], ['9007199254.740993', 9007199254740993n]] as const)('preserves ADA input %s in build output', async (amount, lovelace) => {
    const view = recipient();
    view.adaAmount = amount;
    await view.goToStep(3);
    expect(output().value.coins).toBe(lovelace);
  });

  it('preserves token MAX above the safe-integer limit through the build', async () => {
    const view = recipient();
    view.extraTokens = [{ unit: 'token', sendAmount: '', decimals: 6, balance: '9007199254740993' }];
    view.setTokenMax(0);
    expect(view.extraTokens[0].sendAmount).toBe('9007199254.740993');
    await view.goToStep(3);
    expect(output().value.assets?.get('token' as Cardano.AssetId)).toBe(9007199254740993n);
  });

  it('subtracts the ADA MAX fee reserve without rounding the available lovelace', async () => {
    const view = recipient();
    walletStore.account = { controlled_amount: '9007199254740993' } as never;
    view.setAdaMax();
    expect(view.adaAmount).toBe('9007199254.240993');
    await view.goToStep(3);
    expect(output().value.coins).toBe(9007199254240993n);
  });

  it('copies the protocol minimum without rounding and builds that exact ADA value', async () => {
    const view = recipient();
    mocks.minCoin.mockReturnValue(1234567n);
    view.extraTokens = [{ unit: 'token', sendAmount: '0.29', decimals: 2 }];
    await flushPromises();
    view.fillMinAda();
    expect(view.adaAmount).toBe('1.234567');
    await view.goToStep(3);
    expect(output().value.coins).toBe(1234567n);
  });
});

describe('side-panel submission dismissal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation(query => {
      const media = matchMedia(query);
      if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(media, 'matches', { value: true });
      return media;
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  async function openSheet() {
    const result = render(true);
    await result.wrapper.setProps({ modelValue: true });
    result.view.step = 4;
    result.view.tx = transaction();
    result.view.spendingPassword = 'approved';
    await flushPromises();
    return result;
  }

  it.each(['close button', 'Escape'] as const)('preserves a dispatched transaction after %s and allows dismissal after success', async action => {
    const { wrapper, view } = await openSheet();
    const submission = deferred<unknown>();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockReturnValueOnce(submission.promise);
    const running = view.signAndSubmit();
    await flushPromises();
    expect(methods()).toContain(MessageTypes.SUBMIT_TX);
    expect(wrapper.get('.bottom-sheet-header button').attributes('disabled')).toBeDefined();
    if (action === 'close button') await wrapper.get('.bottom-sheet-header button').trigger('click');
    else await wrapper.get('.bottom-sheet-container').trigger('keydown', { key: 'Escape' });
    await vi.advanceTimersByTimeAsync(250);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    // The parent must also reject a late child dismissal event during dispatch.
    view.onClose(false);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    submission.resolve({ data: { txId: 'submitted' } });
    await running;
    await flushPromises();
    expect(view.txSuccess).toBe(true);
    expect(mocks.success).toHaveBeenCalledOnce();
    expect(wrapper.get('.success-overlay button').attributes('disabled')).toBeUndefined();
    await wrapper.get('.success-overlay button').trigger('click');
    await vi.advanceTimersByTimeAsync(250);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
  });

  it.each(['response error', 'rejection'] as const)('restores dismissal and exposes submission %s', async failure => {
    const { wrapper, view } = await openSheet();
    const submission = deferred<unknown>();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockReturnValueOnce(submission.promise);
    const running = view.signAndSubmit();
    await flushPromises();
    expect(wrapper.get('.bottom-sheet-header button').attributes('disabled')).toBeDefined();
    if (failure === 'response error') submission.resolve({ data: { error: 'Submission failed' } });
    else submission.reject(new Error('Submission failed'));
    await running;
    await flushPromises();
    expect(view.passwordError).toBe('Submission failed');
    expect(view.txSuccess).toBe(false);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(wrapper.get('.bottom-sheet-header button').attributes('disabled')).toBeUndefined();
    await wrapper.get('.bottom-sheet-header button').trigger('click');
    await vi.advanceTimersByTimeAsync(250);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
  });

  it('words a refusal by the network for the user, never in the node\'s own text', async () => {
    const { view } = await openSheet();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockResolvedValueOnce({ data: { error: 'Wallet could not send the tx. Ogmios rejected tx: The transaction is outside of its validity interval. '
        + 'It was either submitted too early or too late. | data={"validityInterval":{"invalidAfter":205711209},"currentSlot":206315340}' } });
    await view.signAndSubmit();
    await flushPromises();
    expect(view.passwordError).toBe('errors.txExpired');
    expect(view.txSuccess).toBe(false);
  });

  it.each([
    ['disconnected message port', { error: 'The message port closed before a response was received.' }],
    ['absent reply', undefined],
    ['missing transaction ID', { data: {} }],
    ['blank transaction ID', { data: { txId: ' ' } }],
  ] as const)('reports an unconfirmed outcome after a %s and never shows success', async (_name, reply) => {
    const { wrapper, view } = await openSheet();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockResolvedValueOnce(reply);
    await view.signAndSubmit();
    await flushPromises();
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    expect(view.passwordError).toBe('errors.submitUnconfirmed');
    expect(view.txSuccess).toBe(false);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(wrapper.get('.bottom-sheet-header button').attributes('disabled')).toBeUndefined();
  });

  it('keeps explicit cancellation available during password verification', async () => {
    const { wrapper, view } = await openSheet();
    const password = deferred<unknown>();
    mocks.send.mockReturnValueOnce(password.promise);
    const running = view.signAndSubmit();
    await flushPromises();
    expect(wrapper.get('.bottom-sheet-header button').attributes('disabled')).toBeUndefined();
    await wrapper.get('.bottom-sheet-header button').trigger('click');
    await vi.advanceTimersByTimeAsync(250);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    password.resolve({ data: { success: true } });
    await running;
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD]);
  });
});

describe('side-panel Cardano approval', () => {
  it('preserves approval when an equal wallet snapshot arrives during password verification', async () => {
    const { view } = render();
    const approvedTransaction = view.tx;
    view.txBuilt = true;
    const password = deferred<unknown>();
    mocks.send.mockReturnValueOnce(password.promise);
    const running = view.signAndSubmit();
    walletStore.loggedWallet = { ...walletStore.loggedWallet };
    password.resolve({ data: { success: true } });
    await running;
    expect(view.tx).toBe(approvedTransaction);
    expect(view.txBuilt).toBe(true);
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    expect(view.txSuccess).toBe(true);
    expect(mocks.success).toHaveBeenCalledOnce();
  });
  it('preserves submission confirmation when an equal wallet snapshot arrives after dispatch', async () => {
    const { view } = render();
    const approvedTransaction = view.tx;
    view.txBuilt = true;
    const submission = deferred<unknown>();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockReturnValueOnce(submission.promise);
    const running = view.signAndSubmit();
    await flushPromises();
    expect(methods()).toContain(MessageTypes.SUBMIT_TX);
    walletStore.loggedWallet = { ...walletStore.loggedWallet };
    submission.resolve({ data: { txId: 'submitted' } });
    await running;
    expect(view.tx).toBe(approvedTransaction);
    expect(view.txBuilt).toBe(true);
    expect(view.txSuccess).toBe(true);
    expect(mocks.success).toHaveBeenCalledOnce();
  });
  it.each(['wallet', 'chain', 'network', 'recipient', 'payment-address', 'amount', 'token-amount', 'nft-quantity'] as const)(
    'synchronously clears the transaction and invalidates approval for a real %s change', async change => {
      const { view } = render();
      view.extraTokens = [{ unit: 'token', sendAmount: '1' }];
      view.selectedNfts = [{ unit: 'nft', toSendQuantity: 1 }];
      view.tx = transaction();
      view.txBuilt = true;
      view.spendingPassword = 'approved';
      const password = deferred<unknown>();
      mocks.send.mockReturnValueOnce(password.promise);
      const running = view.signAndSubmit();
      if (change === 'wallet') walletStore.loggedWallet.id = 2;
      if (change === 'chain') walletStore.loggedWallet.chain = Blockchain.BITCOIN;
      if (change === 'network') walletStore.loggedWallet.network = Network.PREPROD;
      if (change === 'recipient') view.address = 'replacement-address';
      if (change === 'payment-address') view.paymentAddress = 'replacement-address';
      if (change === 'amount') view.adaAmount = '9';
      if (change === 'token-amount') view.extraTokens[0].sendAmount = '2';
      if (change === 'nft-quantity') view.selectedNfts[0].toSendQuantity = 2;
      const clearedSynchronously = view.tx === undefined && !view.txBuilt;
      password.resolve({ data: { success: true } });
      await running;
      expect(clearedSynchronously).toBe(true);
      expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD]);
      expect(mocks.success).not.toHaveBeenCalled();
    },
  );
  it.each(['close', 'wallet', 'network', 'lock', 'transaction', 'raw-body', 'recipient', 'amount'] as const)(
    'does not sign or submit after %s changes during password verification', async change => {
      const { wrapper, view } = render();
      const password = deferred<unknown>();
      mocks.send.mockReturnValueOnce(password.promise);
      const running = view.signAndSubmit();
      if (change === 'close') view.onClose(false);
      if (change === 'wallet') walletStore.loggedWallet.id = 2;
      if (change === 'network') walletStore.loggedWallet.network = Network.PREPROD;
      if (change === 'lock') walletStore.isLocked = true;
      if (change === 'transaction') view.tx = transaction('replacement');
      if (change === 'raw-body') (view.tx!.body as unknown as { id: string }).id = 'changed';
      if (change === 'recipient') view.address = 'replacement-address';
      if (change === 'amount') view.adaAmount = '9';
      password.resolve({ data: { success: true } });
      await running;
      expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD]);
      expect(mocks.success).not.toHaveBeenCalled();
      expect(wrapper.exists()).toBe(true);
    },
  );
  it('requires a new approval after replacement and serializes repeated clicks', async () => {
    const { view } = render();
    const password = deferred<unknown>();
    mocks.send.mockReturnValueOnce(password.promise);
    const running = view.signAndSubmit();
    await view.signAndSubmit();
    expect(methods()).toHaveLength(1);
    view.tx = transaction('replacement');
    password.resolve({ data: { success: true } });
    await running;
    view.spendingPassword = 'fresh-password';
    await view.signAndSubmit();
    const submit = mocks.send.mock.calls.find(([message]) => message.method === MessageTypes.SUBMIT_TX)![0];
    expect(submit.data.txCbor).toContain('replacement');
    expect(view.txSuccess).toBe(true);
  });
  it.each(['ledger', 'trezor', 'remote', 'passkey'] as const)('discards %s signing after cancellation', async signer => {
    const { view } = render();
    const result = deferred<unknown>();
    const key = new Uint8Array([1, 2, 3]);
    mocks.ledger.mockReturnValueOnce(result.promise);
    mocks.trezor.mockReturnValueOnce(result.promise);
    mocks.send.mockReturnValueOnce(result.promise);
    const running = signer === 'ledger' ? view.signLedger() : signer === 'trezor' ? view.signTrezor()
      : signer === 'remote' ? view.signOnAnotherDevice() : view.onPassKeySuccess(key);
    view.onClose(false);
    result.resolve(signer === 'ledger' ? new Map() : { data: { success: true, signatures: [], witnesses: 'stale', decision: 'approved', witnessSetCbor: 'stale' } });
    await running;
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
    expect(mocks.success).not.toHaveBeenCalled();
    if (signer === 'passkey') expect(key).toEqual(new Uint8Array(3));
  });
  it('rejects old Keystone responses after a new QR approval and accepts the matching response once', async () => {
    const { view } = render();
    mocks.qr.mockResolvedValueOnce({ requestId: 'first', ur: { type: 'cardano', cbor: Buffer.from('aa', 'hex') } })
      .mockResolvedValueOnce({ requestId: 'second', ur: { type: 'cardano', cbor: Buffer.from('bb', 'hex') } });
    await view.signKeystone();
    view.tx = transaction('replacement');
    await view.onKeystoneScan({} as UR);
    expect(mocks.parseQr).not.toHaveBeenCalled();
    await view.signKeystone();
    mocks.parseQr.mockReturnValueOnce({ requestId: 'first', witnessSet: 'old' });
    await view.onKeystoneScan({} as UR);
    expect(methods()).not.toContain(MessageTypes.SUBMIT_TX);
    mocks.parseQr.mockReturnValue({ requestId: 'second', witnessSet: 'fresh' });
    await view.onKeystoneScan({} as UR);
    await view.onKeystoneScan({} as UR);
    expect(methods()).toEqual([MessageTypes.SUBMIT_TX]);
  });
  it('discards a built transaction when its recipient changes before the builder returns', async () => {
    const { view } = render();
    view.step = 2;
    view.address = 'first-address';
    view.paymentAddress = 'first-address';
    view.adaAmount = '2';
    const built = deferred<{ tx_cbor: string }>();
    mocks.build.mockReturnValueOnce(built.promise);
    const running = view.goToStep(3);
    await flushPromises();
    expect(mocks.build).toHaveBeenCalledOnce();
    view.address = 'new-address';
    built.resolve({ tx_cbor: JSON.stringify(transaction()) });
    await running;
    expect(view.txBuilt).toBe(false);
    expect(view.step).toBe(2);
  });
});

describe('side-panel payment links (#1875)', () => {
  it('fills the address and the ADA amount from a pasted link, and builds nothing', () => {
    const { view } = render();
    Object.assign(view, { step: 1, tx: undefined, adaAmount: '' });
    view.onAddressInput('web+cardano:addr1payee?amount=12.5&memo=inv-7');
    expect(view.address).toBe('addr1payee');
    expect(view.paymentAddress).toBe('addr1payee');
    expect(view.adaAmount).toBe('12.5');
    expect(view.linkNote).toEqual({ amount: '12.5 ADA', ignored: 'memo' });
    expect(mocks.build).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('says why a link is refused and takes no address from it', () => {
    const { view } = render();
    Object.assign(view, { step: 1, tx: undefined, adaAmount: '' });
    view.onAddressInput('web+cardano:addr1payee?amount=12,5');
    expect(view.addressError).toBe('paymentLink.error.amountComma');
    expect(view.paymentAddress).toBe('');
    expect(view.adaAmount).toBe('');
  });

  it('takes the amount of a scanned link, and only the address of a plain scan', () => {
    const { view } = render();
    Object.assign(view, { step: 1, tx: undefined, adaAmount: '' });
    view.onQRScan('addr1payee', { address: 'addr1payee', amountAda: '3', ignored: [] });
    expect(view.adaAmount).toBe('3');
    expect(view.linkNote).toEqual({ amount: '3 ADA', ignored: '' });
    view.onQRScan('addr1other');
    expect(view.paymentAddress).toBe('addr1other');
    expect(view.linkNote).toBeNull();
  });

  it('reads a link only for a Cardano wallet', () => {
    walletStore.loggedWallet = { id: 1, chain: Blockchain.BITCOIN, network: Network.MAINNET, type: WalletType.Normal } as never;
    const { view } = render();
    Object.assign(view, { step: 1, tx: undefined, adaAmount: '' });
    view.onAddressInput('web+cardano:addr1payee?amount=12.5');
    expect(view.adaAmount).toBe('');
    expect(view.linkNote).toBeNull();
  });
});

// A password wallet's last tap is the slide control (GSlideConfirm), calling signAndSubmit as the
// button did; the other signers keep their buttons.
describe('side-panel slide to send', () => {
  type SlideView = View & { txWitnesses: string };
  const SENT = [MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX];
  function renderWithSlide() {
    const wrapper = shallowMount(SendSheet, { props: { modelValue: true }, global: {
      renderStubDefaultSlot: true,
      stubs: { GSlideConfirm: false },
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }), warnHandler: () => {} },
    } });
    const view = wrapper.vm as unknown as SlideView;
    view.step = 4;
    view.tx = transaction();
    view.spendingPassword = 'approved';
    const slide = () => wrapper.get('[role="slider"]');
    const pressEnter = async () => {
      await slide().trigger('keydown', { key: 'Enter' });
      await flushPromises();
    };
    return { wrapper, view, slide, pressEnter };
  }

  it('is "Slide to sign and send"; Enter on it verifies, signs and submits, and the success screen takes its place', async () => {
    const { wrapper, slide, pressEnter } = renderWithSlide();
    await flushPromises();
    expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
    expect(slide().attributes('data-test')).toBe('send-sheet-submit');
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    await pressEnter();
    expect(methods()).toEqual(SENT);
    expect(mocks.success).toHaveBeenCalledOnce();
    expect(wrapper.find('.success-overlay').exists()).toBe(true);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
  });

  it('is disabled without a password, as the button was', async () => {
    const { view, slide, pressEnter } = renderWithSlide();
    view.spendingPassword = '';
    await flushPromises();
    expect(slide().attributes('aria-disabled')).toBe('true');
    await pressEnter();
    expect(methods()).toEqual([]);
  });

  it('is held while the send is out, sends once, and is gone once it went out', async () => {
    const { wrapper, view, slide, pressEnter } = renderWithSlide();
    const submission = deferred<unknown>();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockReturnValueOnce(submission.promise);
    await flushPromises();
    await pressEnter();
    expect(slide().attributes('aria-busy')).toBe('true');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.sending');
    await pressEnter();
    expect(methods()).toEqual(SENT);

    submission.resolve({ data: { txId: 'submitted' } });
    await flushPromises();
    expect(view.txSuccess).toBe(true);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    await view.signAndSubmit();
    expect(methods()).toEqual(SENT);
  });

  it('after a failed send offers to slide again once the password is typed again, which sends again', async () => {
    const { view, slide, pressEnter } = renderWithSlide();
    mocks.send.mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { witnesses: 'witness' } })
      .mockResolvedValueOnce({ data: { error: 'Submission failed' } });
    await flushPromises();
    await pressEnter();
    expect(view.passwordError).toBe('Submission failed');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.tryAgain');
    // The sheet clears the password after every attempt: it is asked again.
    expect(slide().attributes('aria-disabled')).toBe('true');
    view.spendingPassword = 'approved';
    await flushPromises();
    expect(slide().attributes('aria-disabled')).toBeUndefined();
    await pressEnter();
    expect(methods()).toEqual([...SENT, ...SENT]);
    expect(view.txSuccess).toBe(true);
  });

  it('does not offer to try again for a refusal on another device: that was not the slide\'s send', async () => {
    const { view, slide } = renderWithSlide();
    mocks.send.mockResolvedValueOnce({ data: { decision: 'rejected' } });
    await view.signOnAnotherDevice();
    await flushPromises();
    expect(view.passwordError).toBe('crossDevice.requestRejected');
    expect(slide().attributes('aria-label')).toBe('slideConfirm.signAndSend');
  });

  it.each([
    ['needs_proof', 'crossDevice.requestNeedsProof'],
    ['not_registered', 'crossDevice.requestNotRegistered'],
    ['expired', 'crossDevice.requestExpired'],
  ])('says why a request for another device ended without an answer (%s)', async (reason, key) => {
    const { view } = renderWithSlide();
    mocks.send.mockResolvedValueOnce({ data: { decision: 'rejected', reason } });
    await view.signOnAnotherDevice();
    await flushPromises();
    expect(view.passwordError).toBe(key);
  });

  it.each([WalletType.Ledger, WalletType.Trezor, WalletType.Keystone])('a %s wallet keeps its Sign button: the device confirms', async (type) => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, type } as never;
    const { wrapper } = renderWithSlide();
    await flushPromises();
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(wrapper.findAll('v-btn').filter((button) => button.text().includes('wallet.sign'))).toHaveLength(1);
  });

  it('a PassKey wallet keeps its PassKey button, and the button after it', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, encryptionMethod: 'prf' } as never;
    const { wrapper, view } = renderWithSlide();
    await flushPromises();
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    view.txWitnesses = 'witness';
    await flushPromises();
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    // The submit button that follows the PassKey (its send icon tells it from Review's).
    expect(wrapper.findAll('v-btn').filter((button) => button.text().includes('mdi-send') && button.text().includes('miniGero.confirmSend'))).toHaveLength(1);
  });

  it('repeats above the slide what it sends: the recipient, the built amounts and the fee', async () => {
    // As Nexus: the built transaction carries the requested output, here raised to the minimum ADA.
    mocks.build.mockImplementation(async (request: { outputs: Cardano.TxOut[] }) => {
      const key = `built-${mocks.built.size}`;
      mocks.built.set(key, { body: { id: 'original', fee: 170000n, outputs: request.outputs } });
      return { tx_cbor: key };
    });
    networkStore.epochParams = { coinsPerUtxoByte: 1 } as never;
    mocks.minCoin.mockReturnValue(1500000n);
    const { wrapper, view, slide } = renderWithSlide();
    Object.assign(view, { step: 2, address: 'recipient', paymentAddress: 'recipient', adaAmount: '' });
    view.extraTokens = [{ unit: 'token', sendAmount: '2.9', decimals: 2 }];
    await view.goToStep(3);
    await view.goToStep(4);
    view.spendingPassword = 'approved';
    await flushPromises();
    const summary = wrapper.get('[data-testid="send-confirm-summary"]').text();
    expect(summary).toContain('miniGero.to');
    expect(summary).toContain('recipient');
    // What is signed: the minimum ADA the build added, not the empty field.
    expect(summary).toContain('1.5 ₳');
    expect(summary).toContain('2.9');
    expect(summary).toContain('miniGero.fee');
    expect(summary).toContain('~0.170000 ADA');
    const summaryEl = wrapper.get('[data-testid="send-confirm-summary"]').element;
    expect(summaryEl.compareDocumentPosition(slide().element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
