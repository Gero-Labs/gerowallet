// Quick Send refuses a recipient that is one of this wallet's vaults while that vault's deposits
// are off on this device: Continue stays closed, and the signer's last check (`beforeSign`) refuses
// a transaction that pays the vault, read from its own outputs.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import type { Cardano } from '@cardano-sdk/core';
import type { TransactionSigningOptions } from '@/shared/composables/useTransactionSigning';
import { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE } from '@/modules/gerovault/detail/context';
import { GEROVAULT_DRILL_INPUTS } from '@/modules/gerovault/detail/contextKeys';
import { memoryStore, vaultFixture, withManifest, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';

const mocks = vi.hoisted(() => ({
  build: vi.fn(), sign: vi.fn(), recipient: { address: '' },
  signingOptions: undefined as TransactionSigningOptions | undefined,
}));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({
  loggedWallet: { id: 1, chain: 'Cardano', network: 'Preprod', type: 0, baseAddress: 'own-address' },
  utxos: [], keys: { payment: [{ address: 'own-address' }], change: [] },
  tokens: { ada: { ticker: 'ADA', name: 'ADA', unit: '', quantity: '100000000', metadata: { ticker: 'ADA', decimals: 6 } } },
  collections: {}, config: {}, isLocked: false,
}) }));
vi.mock('@/stores/networkStore', async () => ({ networkStore: (await import('vue')).reactive({ epochParams: null }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: { adaUsd: { lastPrice: 1 } } }));
vi.mock('@/stores/loading', () => ({ loadingState: {} }));
vi.mock('@/chrome/cardanoJsSdkCbor', () => ({
  serializeCardanoJsSdkTx: (tx: Cardano.Tx) => JSON.stringify(tx, (_, value) => typeof value === 'bigint' ? String(value) : value),
  BrowserTxConstruction: {},
}));
// The real SDK reads the addresses; only the dialog's decoding of Nexus's bytes is stubbed.
vi.mock('@cardano-sdk/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@cardano-sdk/core')>();
  return { ...actual, Serialization: { ...actual.Serialization, Transaction: { fromCbor: (cbor: string) => ({ toCore: () => JSON.parse(cbor) }) } } };
});
vi.mock('@cardano-sdk/util', async importOriginal => {
  const actual = await importOriginal<typeof import('@cardano-sdk/util')>();
  return { ...actual, HexBlob: Object.assign((value: string) => value, actual.HexBlob) };
});
vi.mock('@/chrome/serialization', () => ({ isPaymentAddress: (value: string) => !!value }));
vi.mock('@/api/nexus-tx-api', () => ({
  nexusTxApi: { buildTransferTx: mocks.build }, InputLimitError: class extends Error {},
  selectInputCandidates: () => ({ utxos: [], truncated: false }), cardanoUtxoToNexusInput: (value: unknown) => value,
}));
vi.mock('@/shared/utils/autoWithdraw', () => ({ currentRewardWithdrawals: () => undefined, clearWithdrawableAmount: vi.fn() }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyTicker: () => 'ADA' } }));
vi.mock('@/utils/assets', () => ({ default: { sendSvg: '' } }));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));
vi.mock('@/utils/rules', () => ({ default: { recipientRules: () => () => true } }));
vi.mock('@/shared/utils/filters', () => ({ default: { toCurrency: (value: number) => String(value / 1_000_000) } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key, tc: (key: string) => key }) }));
vi.mock('@/shared/composables/useQuickActionDialogs', () => ({ useQuickActionDialogs: () => ({ openReceiveDialog: vi.fn() }) }));
vi.mock('@/shared/composables/useTransactionSigning', async () => {
  const { ref } = await import('vue');
  return { useTransactionSigning: (options: TransactionSigningOptions) => {
    mocks.signingOptions = options;
    return {
      loading: ref(false), spendingPassword: ref(''), isSubmit: ref(false), isBT: ref(false),
      isPrfWallet: ref(true), isBTSupported: ref(false), canSignOnAnotherDevice: ref(false), requiresRemoteForSend: ref(false),
      passwordRules: ref([]), overlay: ref(false), keystoneType: ref(''), keystoneCbor: ref(''),
      handleSign: mocks.sign, signOnAnotherDevice: mocks.sign, resetState: vi.fn(),
      handlePassKeySuccess: vi.fn(), handlePassKeyError: vi.fn(), handlePassKeyAuthSuccess: vi.fn(), handlePassKeyAuthError: vi.fn(),
      setPasswordFieldRef: vi.fn(), onKeystoneScan: vi.fn(), onKeystoneError: vi.fn(), onKeystoneProgress: vi.fn(),
    };
  } };
});
vi.mock('@/shared/components/TransactionAuthSection.vue', () => ({ default: { template: '<button data-auth>Synthetic authentication</button>' } }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('./MidnightSendDialog.vue', () => ({ default: { template: '<div />' } }));
// The card sets the recipient this test names, with 10 ADA.
vi.mock('../components/SendRecipientCard.vue', () => ({ default: {
  props: ['recipient'], emits: ['update:recipient'],
  setup: () => ({ target: mocks.recipient }),
  template: `<button data-recipient @click="$emit('update:recipient', { ...recipient, address: target.address, selectedTokens: [{ ...recipient.selectedTokens[0], quantity: '10' }] })">Set recipient</button>`,
} }));
vi.mock('@/shared/components/CopyButton.vue', () => ({ default: { template: '<button>Copy</button>' } }));
vi.mock('@/modules/staking/dialogs/UnstakeDialog.vue', () => ({ default: { props: ['isOpen', 'tx'], template: '<div />' } }));
vi.mock('@/shared/composables/useUnstake', async () => {
  const { ref } = await import('vue');
  return { useUnstake: () => ({ txData: ref(null), unstakeDialog: ref(false), unstake: vi.fn(), closeUnstakeDialog: vi.fn() }) };
});
import SendDialog from './SendDialog.vue';
import SummaryStep from '../components/SummaryStep.vue';
import VaultDepositNote from '@/modules/gerovault/detail/components/VaultDepositNote.vue';

/** A key address on preprod: an ordinary recipient. */
const KEY_ADDRESS = 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz';

let f: VaultFixture;
beforeAll(async () => { f = await vaultFixture(); });

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.build.mockImplementation(async (request: { outputs: { address: string; lovelace: string }[] }) => ({
    tx_cbor: JSON.stringify({ body: { outputs: request.outputs.map(output => ({ address: output.address, value: { coins: output.lovelace } })), fee: '310525' } }),
  }));
});
afterEach(() => { document.body.innerHTML = ''; });

const dialog = () => new DOMWrapper(document.body);
const paying = (address: string) => ({ body: { outputs: [{ address, value: { coins: 10n } }, { address: KEY_ADDRESS, value: { coins: 1n } }], fee: 1n } }) as unknown as Cardano.Tx;

async function withRecipient(address: string, verifier?: () => Promise<boolean>) {
  mocks.recipient.address = address;
  const store = memoryStore([withManifest(f.record, f.manifest)]);
  const wrapper = mount(SendDialog, { attachTo: document.body, props: { isOpen: true }, global: {
    plugins: [createTestVuetify()], mocks: { $t: (key: string) => key },
    // The vault has spent once already: its first-spend drill (GV-21) is over, so only the funding gate is under test.
    provide: { [GEROVAULT_STORE as symbol]: store, [GEROVAULT_FUNDING_VERIFIER as symbol]: verifier ?? (async () => false), [GEROVAULT_DRILL_INPUTS as symbol]: { state: async () => ({ kind: 'done' as const, txId: 'cd'.repeat(32) }), held: async () => ({ lovelace: 0n, assets: 0 }) } },
  } });
  await flushPromises();
  await dialog().get('[data-recipient]').trigger('click');
  // The build is debounced; the guard loads the vault store on its first script address.
  await vi.waitFor(() => expect(mocks.build).toHaveBeenCalled());
  await flushPromises();
  return { wrapper, store };
}

describe('Quick Send to a vault whose deposits are off', () => {
  it('keeps Continue closed, says which vault, and never reaches the summary', async () => {
    const { wrapper } = await withRecipient(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    expect(wrapper.getComponent(VaultDepositNote).props('block')).toEqual({ blocked: true, vaultId: f.id, vaultName: 'Treasury', reason: 'NOT_VERIFIED' });
    expect(dialog().get('.continue-button').attributes('disabled')).toBeDefined();
    await dialog().get('.continue-button').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(SummaryStep).exists()).toBe(false);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('refuses, right before signing, a transaction that pays the vault', async () => {
    await withRecipient(KEY_ADDRESS);
    expect(await mocks.signingOptions?.beforeSign?.(paying(KEY_ADDRESS))).toBeNull();
    expect(await mocks.signingOptions?.beforeSign?.(paying(f.address))).toBe('gerovault.sendGuard.warn.NOT_VERIFIED');
  });

  it('lets the vault be paid once the user confirms the warning (anyone can deposit)', async () => {
    const { wrapper } = await withRecipient(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    wrapper.getComponent(VaultDepositNote).vm.$emit('confirm', f.id);
    await flushPromises();
    expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(false);
    expect(await mocks.signingOptions?.beforeSign?.(paying(f.address))).toBeNull();
  });

  it('asks again in a new payment: a confirmation does not survive closing Send', async () => {
    const { wrapper } = await withRecipient(f.address);
    await vi.waitFor(() => expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(true));
    wrapper.getComponent(VaultDepositNote).vm.$emit('confirm', f.id);
    await flushPromises();
    expect(await mocks.signingOptions?.beforeSign?.(paying(f.address))).toBeNull();
    await wrapper.setProps({ isOpen: false });
    await wrapper.setProps({ isOpen: true });
    await flushPromises();
    expect(await mocks.signingOptions?.beforeSign?.(paying(f.address))).toBe('gerovault.sendGuard.warn.NOT_VERIFIED');
  });

  it('lets the vault be paid once its funding gate is open', async () => {
    const { wrapper } = await withRecipient(f.address, async () => true);
    await vi.waitFor(() => expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined());
    expect(wrapper.findComponent(VaultDepositNote).exists()).toBe(false);
    expect(await mocks.signingOptions?.beforeSign?.(paying(f.address))).toBeNull();
  });

  it('never reads the vaults for an ordinary key address', async () => {
    const { store } = await withRecipient(KEY_ADDRESS);
    expect(dialog().get('.continue-button').attributes('disabled')).toBeUndefined();
    expect(store.list).not.toHaveBeenCalled();
  });
});
