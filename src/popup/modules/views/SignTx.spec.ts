import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { deferred, dialogControls } from '@test/helpers/dialogControls';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { DeviceStatusError } from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { errors } from '@cardano-sdk/key-management';

const mocks = vi.hoisted(() => ({
  request: vi.fn(), returnData: vi.fn(), ledger: vi.fn(), trezor: vi.fn(), background: vi.fn(),
  authorize: vi.fn(), error: vi.fn(), begin: vi.fn(), end: vi.fn(), setLoading: vi.fn(),
  summary: vi.fn(), card: vi.fn(),
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: {
  createInternalController: () => ({ requestData: mocks.request, returnData: mocks.returnData }),
  sendToBackgroundFromOptions: mocks.background,
} }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({
  loggedWallet: {}, isLocked: false, config: { txAutoSubmit: false }, keys: { payment: [], change: [] }, utxos: [],
}) }));
vi.mock('@/stores/featureFlagsStore', async () => ({ featureFlagsStore: (await import('vue')).reactive({ state: { flags: { isTrezorWebUsbEnabled: false } } }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/services/cip45/signingAuthorization', () => ({ validateCip45Signing: mocks.authorize }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: mocks.error } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: mocks.begin, end: mocks.end, setLoading: mocks.setLoading } }));
// The real error mapping (ledgerDeviceStatus, classifyLedgerError), the device call mocked.
vi.mock('@/shared/utils/ledger', async original => {
  const actual = (await original<{ default: object }>()).default;
  return { default: { ...actual, txToLedger: mocks.ledger } };
});
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: mocks.trezor }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({ deserializeCardanoJsSdkTx: () => ({ body: { inputs: [], outputs: [], fee: 170000n }, witness: {} }) }));
vi.mock('@/shared/utils/txApprovalSummary', () => ({ approvalContextFromKeys: () => ({}), approvalDepositsFrom: () => ({}), approvalMarketContext: () => ({}), buildTxApprovalSummary: () => mocks.summary(), toTransactionDetailsCardProps: () => mocks.card() }));
vi.mock('@/shared/utils/builder', () => ({ diffAssetsFromIncomingToOutgoing: vi.fn(), getPayAndReceiveTokens: vi.fn() }));
vi.mock('@/shared/utils/keystone', () => ({ createKeystoneSignRequest: vi.fn(), parseSignature: vi.fn() }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanTx: vi.fn() } }));
vi.mock('@/utils/rules', () => ({ default: { required: () => () => true } }));
vi.mock('@/popup/modules/components/PopupHeader.vue', () => ({ default: { template: '<main><slot /></main>' } }));
vi.mock('@/popup/modules/components/DappAddress.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/popup/modules/components/TransactionCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/RiskBadge.vue', () => ({ default: { name: 'RiskBadge', props: ['badge', 'loading', 'reasons', 'siteUnverified'], template: '<div />' } }));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/AnimatedQRCode.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/AnimatedQRScanner.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/EmbeddedSiteWarning.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { template: '<div />' } }));
// Stands in for the effects list: its acknowledgement button reports a tick as the real one does.
vi.mock('@/shared/components/TxApprovalIntents.vue', () => ({ default: {
  emits: ['update:marketAck'],
  template: '<div><button data-testid="ack-market" @click="$emit(\'update:marketAck\', true)">ack</button></div>',
} }));
vi.mock('@/shared/components/TransactionDetailsCard.vue', () => ({ default: { name: 'TransactionDetailsCard', props: ['outputs', 'totals', 'withdrawal', 'riskBadge', 'riskLoading', 'riskReasons', 'siteUnverified', 'cborHex'], template: '<div />' } }));
vi.mock('@/shared/components/ToggleSwitch.vue', () => ({ default: { template: '<div />' } }));

import SignTx from './SignTx.vue';
import { Serialization } from '@cardano-sdk/core';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { Blockchain, Network, WalletType } from '@/models/types';
import {
  CIP113_SIGN_REFUSAL_MESSAGE,
  MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE,
  NFT_MARKET_SIGN_REFUSAL_MESSAGE,
  TREZOR_GOVERNANCE_REFUSAL_MESSAGE,
  TxSignError,
} from '@/chrome/config';
import { createKeystoneSignRequest } from '@/shared/utils/keystone';
import i18n from '@/plugins/i18n';

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.summary.mockReset().mockReturnValue({});
  mocks.card.mockReset().mockReturnValue(null);
  mocks.request.mockResolvedValue({ data: { tx: 'synthetic-cbor-decoder-fixture' } });
  mocks.returnData.mockResolvedValue(undefined);
  mocks.authorize.mockReset().mockResolvedValue(undefined);
  walletStore.loggedWallet = { id: 1, type: WalletType.Ledger, chain: Blockchain.CARDANO, network: Network.PREPROD } as never;
  walletStore.isLocked = false;
  walletStore.config.txAutoSubmit = false;
  featureFlagsStore.state.flags.isTrezorWebUsbEnabled = false;
  vi.spyOn(window, 'close').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());
const devices = ['ledger', 'trezor-bridge', 'trezor-webusb'] as const;
const walletTypes = { ledger: WalletType.Ledger, 'trezor-bridge': WalletType.Trezor, 'trezor-webusb': WalletType.Trezor, keystone: WalletType.Keystone };
async function render(device: keyof typeof walletTypes, query: Record<string, string> = {}) {
  walletStore.loggedWallet.type = walletTypes[device];
  featureFlagsStore.state.flags.isTrezorWebUsbEnabled = device === 'trezor-webusb';
  const view = mount(SignTx, { global: {
    stubs: {
      ...dialogControls(async () => ({ valid: true, errors: [] })), 'v-card-subtitle': true, 'v-progress-circular': true, 'v-tooltip': true,
      // A checkbox that reports what the user does, as Vuetify's would.
      'v-checkbox': { props: ['modelValue'], emits: ['update:modelValue'], template: '<input type="checkbox" data-testid="decode-ack" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />' },
    },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key, $route: { query } }) },
  } });
  await flushPromises();
  return view;
}
type View = Awaited<ReturnType<typeof render>>;
const button = (view: View, text: string) => view.findAll('button').find(entry => entry.text() === text)!;

describe.each(devices)('Cardano %s signing busy state', device => {
  const signer = () => device === 'ledger' ? mocks.ledger : device === 'trezor-webusb' ? mocks.trezor : mocks.background;
  it('prevents Decline and window closure while the hardware call is pending, then permits decline after failure', async () => {
    const pending = deferred<never>();
    signer().mockReturnValueOnce(pending.promise);
    const view = await render(device);
    expect(button(view, 'wallet.decline').attributes('disabled')).toBeUndefined();
    await button(view, 'wallet.sign').trigger('click');
    await vi.waitFor(() => expect(signer()).toHaveBeenCalledTimes(1));
    expect(button(view, 'wallet.decline').attributes('disabled')).toBeDefined();
    await button(view, 'wallet.decline').trigger('click');
    expect(mocks.returnData).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    pending.reject(new Error('Device rejected synthetic test request'));
    await flushPromises();
    expect(button(view, 'wallet.decline').attributes('disabled')).toBeUndefined();
    await button(view, 'wallet.decline').trigger('click');
    expect(mocks.returnData).toHaveBeenCalledExactlyOnceWith({ data: undefined, error: TxSignError.UserDeclined });
    expect(window.close).toHaveBeenCalledTimes(1);
  });

  // The worker refuses a market transaction in fixed English once its dApp approval has run out;
  // the popup must show that in the user's language, as the side panel does.
  it('shows the worker\'s market signing refusal in the user\'s language, not as raw English', async () => {
    signer().mockRejectedValueOnce(new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE));
    const view = await render(device);
    await button(view, 'wallet.sign').trigger('click');
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.error).toHaveBeenCalledWith('This took too long. Start it again.');
    expect(mocks.error).not.toHaveBeenCalledWith(NFT_MARKET_SIGN_REFUSAL_MESSAGE);
  });

  it.each(['wallet', 'network', 'lock', 'unmount'] as const)('still discards a late hardware response after %s changes', async change => {
    const pending = deferred<unknown>();
    signer().mockReturnValueOnce(pending.promise);
    const view = await render(device);
    await button(view, 'wallet.sign').trigger('click');
    await vi.waitFor(() => expect(signer()).toHaveBeenCalledTimes(1));
    if (change === 'wallet') walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 2 };
    if (change === 'network') walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.MAINNET };
    if (change === 'lock') walletStore.isLocked = true;
    if (change === 'unmount') view.unmount();
    pending.resolve(device === 'ledger' ? new Map() : { data: { success: true, signatures: [] } });
    await flushPromises();
    expect(mocks.returnData).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(window.close).not.toHaveBeenCalled();
    expect(mocks.end).toHaveBeenCalled();
  });
});

describe('Cardano Keystone signing: the worker\'s market signing refusal', () => {
  it('shows the refusal in the user\'s language, not as raw English', async () => {
    // The first authorization is the gate of sign(); the Keystone branch asks again, and is refused.
    mocks.authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error(NFT_MARKET_SIGN_REFUSAL_MESSAGE));
    const view = await render('keystone');
    await button(view, 'wallet.sign').trigger('click');
    await vi.waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.error).toHaveBeenCalledWith('This took too long. Start it again.');
  });
});

// A dApp can list the user's NFT with itself as owner and seller, and the worker signs such a
// transaction once the user approves it: Sign waits for an explicit acknowledgement.
describe('Cardano signing: a Gero listing the transaction creates', () => {
  const signButton = (view: View) => view.findAll('button').find(entry => entry.text() === 'wallet.sign')!;

  it('holds Sign until a listing that pays someone else is acknowledged', async () => {
    mocks.summary.mockReturnValue({ requiresMarketAck: true });
    const view = await render('ledger');
    expect(signButton(view).attributes('disabled')).toBeDefined();
    await view.find('[data-testid="ack-market"]').trigger('click');
    expect(signButton(view).attributes('disabled')).toBeUndefined();
  });

  it('does not hold Sign for a transaction with nothing to acknowledge', async () => {
    mocks.summary.mockReturnValue({ requiresMarketAck: false });
    const view = await render('ledger');
    expect(signButton(view).attributes('disabled')).toBeUndefined();
  });
});

// The summary is the user's only view of what they sign. When it cannot be built from a transaction
// that was sent, Sign waits for the same explicit acknowledgement the side panel asks for.
describe('Cardano signing: a transaction whose summary cannot be built', () => {
  const signButton = (view: View) => view.findAll('button').find(entry => entry.text() === 'wallet.sign')!;

  it('holds Sign behind the decode-failed acknowledgement, and lets it through once ticked', async () => {
    mocks.summary.mockReturnValue(null);
    const view = await render('ledger');
    expect(view.find('[data-testid="tx-decode-failed-banner"]').text()).toContain('signTx.decodeFailedTitle');
    expect(signButton(view).attributes('disabled')).toBeDefined();
    await signButton(view).trigger('click');
    expect(mocks.ledger).not.toHaveBeenCalled();
    await view.find('[data-testid="decode-ack"]').setValue(true);
    expect(signButton(view).attributes('disabled')).toBeUndefined();
  });

  it('shows no banner and holds nothing when the summary builds', async () => {
    mocks.summary.mockReturnValue({});
    const view = await render('ledger');
    expect(view.find('[data-testid="tx-decode-failed-banner"]').exists()).toBe(false);
    expect(signButton(view).attributes('disabled')).toBeUndefined();
  });
});

// A disabled Sign takes no click, and a hardware or PassKey wallet has no password field to press
// Enter in: the cue above the controls says why Sign is held and brings the unticked box into view.
// Once nothing holds Sign, it counts the warnings still below the visible part of the summary.
describe('Cardano signing: the cue above the controls', () => {
  const signButton = (view: View) => view.findAll('button').find(entry => entry.text() === 'wallet.sign')!;
  const ackCue = (view: View) => view.find('[data-testid="sign-tx-ack-cue"]');
  const warningsCue = (view: View) => view.find('[data-testid="sign-tx-warnings-cue"]');
  // happy-dom lays nothing out: the scroll area ends at 500 px and the banner starts at `bannerTop`.
  let bannerTop = 600;
  beforeEach(() => {
    bannerTop = 600;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('sign-tx-body')) return { top: 0, bottom: 500 } as DOMRect;
      return { top: this.getAttribute('data-testid') === 'tx-decode-failed-banner' ? bannerTop : 0 } as DOMRect;
    });
  });

  it('on a hardware wallet, says why Sign is held and brings the unticked box into view', async () => {
    mocks.summary.mockReturnValue(null);
    const view = await render('ledger');
    const box = view.find('[data-testid="decode-ack"]').element as HTMLInputElement;
    const scroll = vi.fn();
    box.scrollIntoView = scroll;
    const focus = vi.spyOn(box, 'focus');
    expect(signButton(view).attributes('disabled')).toBeDefined();
    expect(ackCue(view).text()).toContain('signTx.ackPendingCue');
    // Held Sign wins over the count of warnings below.
    expect(warningsCue(view).exists()).toBe(false);
    await ackCue(view).trigger('click');
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(mocks.ledger).not.toHaveBeenCalled();
  });

  it('counts a warning below the visible part once nothing holds Sign, scrolls to it, and goes once it is in view', async () => {
    mocks.summary.mockReturnValue(null);
    const view = await render('ledger');
    await view.find('[data-testid="decode-ack"]').setValue(true);
    expect(signButton(view).attributes('disabled')).toBeUndefined();
    expect(ackCue(view).exists()).toBe(false);
    expect(warningsCue(view).text()).toContain('signTx.warningsBelow');
    const banner = view.find('[data-testid="tx-decode-failed-banner"]').element;
    const scroll = vi.fn();
    banner.scrollIntoView = scroll;
    await warningsCue(view).trigger('click');
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
    // Scrolled: the banner now starts inside the visible part (above the cue's own strip).
    bannerTop = 300;
    view.find('.sign-tx-body').element.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(warningsCue(view).exists()).toBe(false);
  });

  it('shows no cue for a transaction with nothing to acknowledge and no warning', async () => {
    mocks.summary.mockReturnValue({});
    const view = await render('ledger');
    expect(ackCue(view).exists()).toBe(false);
    expect(warningsCue(view).exists()).toBe(false);
  });
});

// Cardano Shield's verdict sits in the details card's header, on the first screen. Sign does not wait for the score.
describe('Cardano signing: the risk verdict in the details card', () => {
  const card = (view: View) => view.getComponent({ name: 'TransactionDetailsCard' });
  beforeEach(() => mocks.card.mockReturnValue({ outputs: [], totals: {}, withdrawal: null }));

  it('shows the scan\'s score on mainnet, with a spinner while it runs', async () => {
    const { default: shield } = await import('@/api/cardano-shield-api');
    const scan = deferred<{ score: number; addressRisk: number }>();
    vi.mocked(shield.scanTx).mockReturnValueOnce(scan.promise as never);
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = await render('ledger');
    expect(card(view).props('riskLoading')).toBe(true);
    expect(card(view).props('riskBadge')).toBeNull();
    scan.resolve({ score: 2, addressRisk: 0 });
    await flushPromises();
    expect(card(view).props('riskLoading')).toBe(false);
    expect(card(view).props('riskBadge')).toMatchObject({ label: 'high' });
  });

  it('tells Cardano Shield which outputs are the wallet\'s own, and shows its reasons', async () => {
    mocks.summary.mockReturnValue({ outputs: [{ isOwn: false, assets: [] }, { isOwn: true, assets: [] }] });
    const { default: shield } = await import('@/api/cardano-shield-api');
    vi.mocked(shield.scanTx).mockClear().mockResolvedValueOnce({ score: 'high', reasons: [{ code: 'drains_wallet', share: 95 }] } as never);
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = await render('ledger');
    expect(vi.mocked(shield.scanTx).mock.calls[0][0].ownOutputs).toEqual([1]);
    expect(card(view).props('riskReasons')).toEqual([{ key: 'signTx.reason.sendsShare', params: { share: 95 } }]);
  });

  it('reads a scan that fails as unverified, never as safe', async () => {
    const { default: shield } = await import('@/api/cardano-shield-api');
    vi.mocked(shield.scanTx).mockRejectedValueOnce(new Error('synthetic scan failure'));
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = await render('ledger');
    expect(card(view).props('riskBadge')).toMatchObject({ label: 'unverified' });
  });

  it('flags what the wallet itself found risky when the scan fails, as its own finding', async () => {
    mocks.summary.mockReturnValue({ requiresForeignValueAck: true });
    const { default: shield } = await import('@/api/cardano-shield-api');
    vi.mocked(shield.scanTx).mockRejectedValueOnce(new Error('synthetic scan failure'));
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = await render('ledger');
    expect(card(view).props('riskBadge')).toMatchObject({ label: 'high', source: 'gero' });
  });

  it('shows the verdict beside the warning when the transaction cannot be read and there is no details card', async () => {
    mocks.summary.mockReturnValue(null); mocks.card.mockReturnValue(null);
    const { default: shield } = await import('@/api/cardano-shield-api');
    vi.mocked(shield.scanTx).mockResolvedValueOnce({ score: 'high', reasons: [{ code: 'drains_wallet', share: 95 }] } as never);
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = await render('ledger');
    expect(view.findComponent({ name: 'TransactionDetailsCard' }).exists()).toBe(false);
    const badge = view.get('[data-testid="tx-decode-failed-banner"]').getComponent({ name: 'RiskBadge' });
    expect(badge.props('badge')).toMatchObject({ label: 'high' });
    expect(badge.props('reasons')).toEqual([{ key: 'signTx.reason.sendsShare', params: { share: 95 } }]);
  });

  it('has the badge say a CIP-45 website is unverified, and only then', async () => {
    expect(card(await render('ledger')).props('siteUnverified')).toBe(false);
    expect(card(await render('ledger', { peerNamed: '1' })).props('siteUnverified')).toBe(true);
    mocks.summary.mockReturnValue(null); mocks.card.mockReturnValue(null);
    const undecoded = await render('ledger', { peerNamed: '1' });
    expect(undecoded.get('[data-testid="tx-decode-failed-banner"]').getComponent({ name: 'RiskBadge' }).props('siteUnverified')).toBe(true);
  });

  it('gives the details card the transaction to copy', async () => {
    const view = await render('ledger');
    expect(card(view).props('cborHex')).toBeTruthy();
  });

  it('shows no verdict where no scan runs (testnets)', async () => {
    const view = await render('ledger');
    expect(card(view).props('riskBadge')).toBeNull();
    expect(card(view).props('riskLoading')).toBe(false);
  });
});

describe('signing errors', () => {
  // How each signer reports a failure: Ledger's call rejects (the worker preflight throws in
  // txToLedger), Trezor answers `success: false` with the message, from the worker or the page.
  const fail = (device: typeof devices[number], message?: string) => {
    if (device === 'ledger') mocks.ledger.mockRejectedValueOnce(message === undefined ? {} : new Error(message));
    else (device === 'trezor-webusb' ? mocks.trezor : mocks.background).mockResolvedValueOnce({ data: { success: false, error: message } });
  };
  const sign = async (device: keyof typeof walletTypes) => {
    const view = await render(device);
    await button(view, 'wallet.sign').trigger('click');
    await flushPromises();
  };

  it.each([
    ['ledger', MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE, 'errors.markedToFailRefused'],
    ['ledger', CIP113_SIGN_REFUSAL_MESSAGE, 'programmableTokens.signRefused'],
    ['ledger', NFT_MARKET_SIGN_REFUSAL_MESSAGE, 'nftMarket.error.expired'],
    ['trezor-webusb', NFT_MARKET_SIGN_REFUSAL_MESSAGE, 'nftMarket.error.expired'],
    ['trezor-bridge', TREZOR_GOVERNANCE_REFUSAL_MESSAGE, 'errors.trezorGovernanceRefused'],
    ['trezor-webusb', TREZOR_GOVERNANCE_REFUSAL_MESSAGE, 'errors.trezorGovernanceRefused'],
    ['trezor-bridge', MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE, 'errors.markedToFailRefused'],
  ] as const)('%s shows the refusal "%s" in the user\'s language', async (device, refusal, key) => {
    fail(device, refusal);
    await sign(device);
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(i18n.t(key));
    expect(i18n.t(key)).not.toBe(refusal);
  });

  it('Keystone shows the worker\'s refusal in the user\'s language', async () => {
    const tx = Serialization.Transaction.fromCore({
      id: undefined as never,
      body: { inputs: [{ txId: 'a'.repeat(64) as never, index: 0 }], outputs: [], fee: 170000n },
      witness: { signatures: new Map() },
    }).toCbor();
    mocks.request.mockResolvedValue({ data: { tx } });
    vi.mocked(createKeystoneSignRequest).mockRejectedValueOnce(new Error(CIP113_SIGN_REFUSAL_MESSAGE));
    await sign('keystone');
    expect(createKeystoneSignRequest).toHaveBeenCalledTimes(1);
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(i18n.t('programmableTokens.signRefused'));
  });

  it.each(devices)('%s keeps any other device error as the device gave it', async device => {
    fail(device, 'Device rejected synthetic test request');
    await sign(device);
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('Device rejected synthetic test request');
  });

  // Issue 1432: the SDK wraps a rejection on the device, so the snackbar showed
  // "Ledger transport failed due to …" instead of the rejection.
  it.each([
    ['app 8', () => new errors.TransportError('Ledger transport failed', new DeviceStatusError(0x6985))],
    ['app 7', () => new errors.AuthenticationError('Transaction signing aborted', new DeviceStatusError(0x6e09))],
  ])('ledger shows a rejection on the device (%s) as the rejection, not the SDK\'s wrapped message', async (_app, wrapped) => {
    mocks.ledger.mockRejectedValueOnce(wrapped());
    await sign('ledger');
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(i18n.t('wallet.ledgerTransactionRejected'));
  });

  it('shows the localized unknown error when the failure carries no message', async () => {
    fail('ledger');
    await sign('ledger');
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('errors.unknownError');
  });
});
