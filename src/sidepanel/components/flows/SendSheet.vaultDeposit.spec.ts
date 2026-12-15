// The side panel's Send refuses a destination that is one of this wallet's vaults while that
// vault's deposits are off on this device: at the address step, on every step forward, and right
// before signing (against the outputs of the bytes being signed).
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, shallowMount } from '@vue/test-utils';
import type { Cardano } from '@cardano-sdk/core';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE } from '@/modules/gerovault/detail/context';
import { GEROVAULT_DRILL_INPUTS } from '@/modules/gerovault/detail/contextKeys';
import type { FundingVerifier } from '@/modules/gerovault/detail/verification';
import { memoryStore, vaultFixture, withManifest, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';

const mocks = vi.hoisted(() => ({ send: vi.fn(), open: vi.fn() }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ loggedWallet: {}, utxos: [], keys: {}, tokens: {}, collections: {}, contacts: {}, config: {}, isLocked: false }) }));
vi.mock('@/stores/networkStore', async () => ({ networkStore: (await import('vue')).reactive({ tip: {}, epochParams: {} }) }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isCrossDeviceSigningEnabled: () => false, isVaultsEnabled: () => true, isVaultsMainnetEnabled: () => false, state: { flags: {} } } }));
vi.mock('@/stores/remoteSigningStore', () => ({ remoteSigningStore: { ensureLoaded: async () => {}, isEnabled: () => false, hasTrustedSigner: () => false, requiresRemoteForSend: () => false } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.send } }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({ serializeCardanoJsSdkTx: (tx: unknown) => JSON.stringify(tx) }));
// The real SDK reads the addresses; only the sheet's own decoding of its approved bytes is stubbed.
vi.mock('@cardano-sdk/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@cardano-sdk/core')>();
  return { ...actual, Serialization: { ...actual.Serialization, Transaction: { fromCbor: (cbor: string) => ({ toCore: () => JSON.parse(cbor) }) } } };
});
// The sheet's approved bytes here are JSON, not hex: its own HexBlob passes them through.
vi.mock('@cardano-sdk/util', async importOriginal => {
  const actual = await importOriginal<typeof import('@cardano-sdk/util')>();
  return { ...actual, HexBlob: Object.assign((value: string) => value, actual.HexBlob) };
});
vi.mock('@cardano-sdk/tx-construction', () => ({ computeMinimumCoinQuantity: () => () => 1n }));
vi.mock('@/api/nexus-tx-api', () => ({ nexusTxApi: { buildTransferTx: vi.fn() }, walletUtxosToNexusInputs: () => [], txOutToNexusOutput: (v: unknown) => v, requiredAssetsFromOutputs: () => [] }));
vi.mock('@/shared/utils/verifiedDecimals', () => ({ confirmTokenDecimals: vi.fn() }));
vi.mock('@/shared/utils/openFullDashboard', () => ({ openFullDashboard: mocks.open }));
vi.mock('@/shared/utils/resolver', () => ({ applyTokenImageOverride: () => '' }));
vi.mock('@/api/ada-handle.api', () => ({ default: { resolve: vi.fn() } }));
vi.mock('@/utils/assets', () => ({ default: { resolveIcon: () => '' } }));
vi.mock('@/utils/networks', () => ({ default: { resolveNetwork: () => ({}), resolveCurrencyTicker: () => 'ADA' } }));
vi.mock('@/utils/rules', () => ({ default: { recipientRules: () => () => true } }));
vi.mock('@/shared/utils/filters', () => ({ default: { toCurrency: String } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), end: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: vi.fn(), setError: vi.fn() } }));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('../../composables/useChainContext', async () => {
  const { ref } = await import('vue');
  return { useChainContext: () => ({ themeColors: ref({ primary: 'green' }) }) };
});
vi.mock('@/modules/dashboard/dialogs/QRAddressScannerDialog.vue', () => ({ default: { template: '<span />' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<span />' } }));
vi.mock('../KeystoneSignSheet.vue', () => ({ default: { template: '<span />' } }));

import SendSheet from './SendSheet.vue';
import VaultDepositNote from '@/modules/gerovault/detail/components/VaultDepositNote.vue';
import { walletStore } from '@/stores/walletStore';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, Network, WalletType } from '@/models/types';

interface View {
  tx: Cardano.Tx | undefined; step: number; address: string; paymentAddress: string; spendingPassword: string;
  txBuilt: boolean; txSuccess: boolean; isAddressValid: boolean;
  signAndSubmit(): Promise<void>; goToStep(step: number): Promise<void>; onAddressInput(value: string): void;
}

/** A key address on preprod: the change, and any ordinary recipient. */
const KEY_ADDRESS = 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz';

let f: VaultFixture;
beforeAll(async () => { f = await vaultFixture(); });

const accepted = () => withManifest(f.record, f.manifest);
const methods = () => mocks.send.mock.calls.map(([message]) => message.method);
const paying = (address: string) => ({ body: { id: 'tx', fee: 1, outputs: [{ address, value: { coins: 5 } }, { address: KEY_ADDRESS, value: { coins: 1 } }] } }) as unknown as Cardano.Tx;

function render(options: { store?: ReturnType<typeof memoryStore>; verifier?: FundingVerifier } = {}) {
  const store = options.store ?? memoryStore([accepted()]);
  const wrapper = shallowMount(SendSheet, { props: { modelValue: true }, global: {
    renderStubDefaultSlot: true,
    // The vault has spent once already: its first-spend drill (GV-21) is over, so only the funding gate is under test.
    provide: { [GEROVAULT_STORE as symbol]: store, [GEROVAULT_FUNDING_VERIFIER as symbol]: options.verifier ?? (async () => false), [GEROVAULT_DRILL_INPUTS as symbol]: { state: async () => ({ kind: 'done' as const, txId: 'cd'.repeat(32) }), held: async () => ({ lovelace: 0n, assets: 0 }) } },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }), warnHandler: () => {} },
  } });
  return { wrapper, view: wrapper.vm as unknown as View, store };
}

/** At the confirm step with a built transaction paying `address`. */
async function atConfirm(address: string, options: Parameters<typeof render>[0] = {}) {
  const rendered = render(options);
  const { view } = rendered;
  view.step = 4;
  view.tx = paying(address);
  view.txBuilt = true;
  view.spendingPassword = 'approved';
  await flushPromises();
  return rendered;
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  walletStore.loggedWallet = { id: 1, chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal } as never;
  walletStore.isLocked = false;
  mocks.send.mockImplementation(async ({ method }) => {
    if (method === MessageTypes.VERIFY_SPENDING_PASSWORD) return { data: { success: true } };
    if (method === MessageTypes.SIGN_TX) return { data: { witnesses: 'witness' } };
    return { data: { txId: 'submitted' } };
  });
});

describe('side-panel Send to a vault whose deposits are off', () => {
  it('refuses the vault address at the address step, and says which vault', async () => {
    const { wrapper, view } = render();
    view.address = f.address;
    view.onAddressInput(f.address);
    // The guard loads the vault store the first time a destination is a script address.
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    expect(view.isAddressValid).toBe(false);
    const note = wrapper.findComponent(VaultDepositNote);
    expect(note.exists()).toBe(true);
    expect(note.props('block')).toEqual({ blocked: true, vaultId: f.id, vaultName: 'Treasury', reason: 'NOT_VERIFIED' });
    await view.goToStep(2);
    expect(view.step).toBe(1);
  });

  it('opens the vault on the full dashboard from the note', async () => {
    const { wrapper, view } = render();
    view.onAddressInput(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    wrapper.findComponent(VaultDepositNote).vm.$emit('open', f.id);
    expect(mocks.open).toHaveBeenCalledWith(`#/vaults/${f.id}`, true);
  });

  it('refuses right before signing a transaction that pays the vault, whatever the address field holds', async () => {
    // The field is empty here: the check reads the outputs of the approved bytes.
    // The built transaction's own outputs are read as soon as it is there (the release cap needs
    // them), so the note is on the confirm step already; signing checks again.
    const { wrapper, view } = await atConfirm(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    await view.signAndSubmit();
    expect(methods()).toEqual([]);
    expect(view.txSuccess).toBe(false);
    expect(wrapper.findComponent(VaultDepositNote).props('block')).toMatchObject({ blocked: true, vaultId: f.id });
  });

  it('refuses a candidate and a vault with no manifest as well', async () => {
    for (const record of [{ ...f.record, status: 'candidate' as const }, f.record]) {
      const { view } = await atConfirm(f.address, { store: memoryStore([record]) });
      await view.signAndSubmit();
      expect(methods()).toEqual([]);
    }
  });

  it('refuses a script destination when the vaults cannot be read', async () => {
    const { wrapper, view } = await atConfirm(f.address, { store: memoryStore([accepted()], { failList: true }) });
    await view.signAndSubmit();
    expect(methods()).toEqual([]);
    expect(wrapper.findComponent(VaultDepositNote).props('block')).toEqual({ blocked: true, reason: 'STORE_UNAVAILABLE' });
  });

  it('signs once the user confirms the warning (anyone can deposit)', async () => {
    const { wrapper, view } = await atConfirm(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    wrapper.findComponent(VaultDepositNote).vm.$emit('confirm', f.id);
    await view.signAndSubmit();
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    expect(view.txSuccess).toBe(true);
  });

  it('signs once the vault\'s funding gate is open', async () => {
    const { view } = await atConfirm(f.address, { verifier: async () => true });
    await view.signAndSubmit();
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    expect(view.txSuccess).toBe(true);
  });

  it('never reads the vaults for an ordinary key address', async () => {
    const { view, store } = await atConfirm(KEY_ADDRESS);
    await view.signAndSubmit();
    expect(methods()).toEqual([MessageTypes.VERIFY_SPENDING_PASSWORD, MessageTypes.SIGN_TX, MessageTypes.SUBMIT_TX]);
    expect(store.list).not.toHaveBeenCalled();
  });

  it('ignores a vault stored for another network', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, network: Network.PREVIEW } as never;
    const { view } = await atConfirm(f.address);
    await view.signAndSubmit();
    expect(view.txSuccess).toBe(true);
  });
});
