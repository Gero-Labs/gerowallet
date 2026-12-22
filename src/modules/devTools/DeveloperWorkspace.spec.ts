import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { ed25519 } from '@noble/curves/ed25519';
import { fromHex, toHex } from '@/shared/gerovault/decode/cbor';
import { MessageTypes } from '@/models/MessageTypes';
import { Network, WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { example, inspect } from './codec';
import ImportedReview from './ImportedReview.vue';
import TxApprovalIntents from '@/shared/components/TxApprovalIntents.vue';
import DevTools from './DevTools.vue';

const mocks = vi.hoisted(() => ({ send: vi.fn(), snackbar: vi.fn(), deployments: vi.fn((): unknown[] => []), flag: { value: true }, replace: vi.fn() }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({
  loggedWallet: {}, utxos: [], keys: { payment: [], change: [] }, config: { txAutoSubmit: true }, isLocked: false,
}) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ currentRoute: { value: { name: 'devTools' } }, replace: mocks.replace }) }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: mocks.send } }));
vi.mock('@/stores/networkStore', () => ({ networkStore: {} }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isCrossDeviceSigningEnabled: () => false, isDeveloperToolsEnabled: () => mocks.flag.value } }));
vi.mock('@/stores/remoteSigningStore', () => ({ remoteSigningStore: { ensureLoaded: async () => {} } }));
vi.mock('@/utils/networks', () => ({ default: { resolveNftMarketDeployments: mocks.deployments } }));
vi.mock('@/utils/rules', () => ({ default: { required: () => () => true } }));
vi.mock('@/utils/debug', () => ({ debugLog: vi.fn() }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: mocks.snackbar } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: {} }));
vi.mock('@/shared/utils/ledger', () => ({ default: {} }));
vi.mock('@/shared/utils/trezorDispatch', () => ({}));
vi.mock('@/shared/utils/keystone', () => ({}));
vi.mock('@/shared/utils/filters', () => ({ default: { truncate: (s: string) => s } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));
vi.mock('@/shared/composables/useProvenApprovalUtxos', async () => ({
  useProvenApprovalUtxos: () => ({ ownUtxos: { value: [] }, misreported: { value: false } }),
}));
vi.mock('@/chrome/serialization', () => ({ classifyUtxoAddress: () => 'external' }));
vi.mock('@/shared/components/TransactionAuthSection.vue', () => ({ default: {} }));
vi.mock('@/shared/components/TransactionDetailsCard.vue', () => ({ default: {} }));
vi.mock('@/shared/components/TxApprovalIntents.vue', () => ({ default: {} }));
vi.mock('@/shared/components/TxApprovalFlow.vue', () => ({ default: {} }));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: {} }));

const global = { stubs: {
  BaseDialog: { props: ['isOpen'], template: '<section v-if="isOpen"><slot /></section>' },
  VTextField: { props: ['modelValue'], template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />' },
  VSelect: true, VBtn: { template: '<button><slot /></button>' },
  VTextarea: { props: ['modelValue'], methods: { focus: vi.fn() }, template: '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />' },
  VCheckbox: { props: ['modelValue'], template: '<input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)" />' },
  VIcon: true, VForm: { template: '<form><slot /></form>', methods: { validate: () => ({ valid: true }) } },
  VProgressCircular: true, VImg: true, VAvatar: true, TransactionAuthSection: true, TransactionDetailsCard: true, TxApprovalIntents: true,
  TxApprovalFlow: true, KeystoneSignDialog: true,
} };
const cbor = example('transaction', 'textHex');
const item = inspect('transaction', cbor).transaction!;
const key = new Uint8Array(32).fill(9);
const witness = 'a10081825820' + toHex(ed25519.getPublicKey(key)) + '5840' + toHex(ed25519.sign(fromHex(item.tx.id), key));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.deployments.mockReturnValue([]);
  mocks.flag.value = true;
  walletStore.loggedWallet = { id: 1, chain: 'Cardano', network: Network.PREPROD, type: WalletType.Google, encryptionMethod: 'mpc' };
  walletStore.isLocked = false;
  mocks.send.mockImplementation(async ({ method }) =>
    method === MessageTypes.SIGN_TX ? { data: { witnesses: witness } } : { data: { txId: item.tx.id } });
});

describe('developer workspace', () => {
  // The guard let the route through and the flag went off before the page mounted (a lazy
  // chunk, a flag update): no change ever reaches a watcher, so the page must leave by itself.
  it('leaves for the dashboard when the flag is already off as the page mounts, instead of staying blank', () => {
    mocks.flag.value = false;
    const view = mount(DevTools, { global });
    expect(view.find('textarea').exists()).toBe(false);
    expect(view.find('[data-test="example"]').exists()).toBe(false);
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.replace).toHaveBeenCalledWith('/');
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
  it('stays put behind the lock screen when it mounts locked, and when it opens normally', () => {
    walletStore.isLocked = true;
    const locked = mount(DevTools, { global });
    expect(locked.find('textarea').exists()).toBe(false);
    locked.unmount();
    walletStore.isLocked = false;
    const open = mount(DevTools, { global });
    expect(open.find('textarea').exists()).toBe(true);
    expect(mocks.replace).not.toHaveBeenCalled();
    open.unmount();
  });
  it('resets decoded data on edit, lock and account change without sending any messages', async () => {
    const view = mount(DevTools, { global });
    await view.get('[data-test="example"]').trigger('click');
    expect(view.get('.tool-code').text()).toContain('170000');
    expect(view.find('[data-test="review"]').exists()).toBe(false);
    await view.get('textarea').setValue('00');
    expect(view.find('.tool-code').exists()).toBe(false);
    await view.get('[data-test="inspect"]').trigger('click');
    expect(view.get('[role="alert"]').text()).toContain('dev.badTransaction');
    walletStore.loggedWallet.id = 2;
    await nextTick();
    expect(view.get('textarea').element.value).toBe('');
    await view.get('textarea').setValue(cbor);
    walletStore.isLocked = true;
    await nextTick();
    expect(view.find('textarea').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
  it('keeps independent temporary drafts, including the example restriction, on keyboard navigation', async () => {
    const view = mount(DevTools, { global });
    await view.get('[data-test="example"]').trigger('click');
    await view.get('[data-test="tool-transaction"]').trigger('keydown', { key: 'ArrowRight' });
    expect(view.get('[data-test="tool-witness"]').attributes('aria-checked')).toBe('true');
    expect(view.get('textarea').element.value).toBe('');
    expect(view.find('.tool-code').exists()).toBe(false);
    await view.get('textarea').setValue('a0');
    expect(view.find('[data-test="example"]').exists()).toBe(false);
    await view.get('[data-test="tool-transaction"]').trigger('click');
    expect(view.get('.tool-code').text()).toContain('170000');
    expect(view.find('[data-test="review"]').exists()).toBe(false);
    await view.get('[data-test="tool-witness"]').trigger('click');
    expect(view.get('textarea').element.value).toBe('a0');
    await view.get('[data-test="clear-all"]').trigger('click');
    expect(view.get('textarea').element.value).toBe('');
    await view.get('[data-test="tool-transaction"]').trigger('click');
    expect(view.find('.tool-code').exists()).toBe(false);
    expect(view.get('textarea').element.value).toBe('');
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
  it('decodes a deliberate clipboard paste locally and forgets inactive drafts on lock', async () => {
    const read = vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(cbor);
    const view = mount(DevTools, { global });
    try {
      expect(read).not.toHaveBeenCalled();
      await view.get('[data-test="paste"]').trigger('click');
      await flushPromises();
      expect(view.get('.tool-code').text()).toContain(item.tx.id);
      expect(view.find('[data-test="review"]').exists()).toBe(true);
      await view.get('[data-test="tool-witness"]').trigger('click');
      walletStore.isLocked = true;
      await nextTick();
      walletStore.isLocked = false;
      await nextTick();
      expect(view.get('textarea').element.value).toBe('');
      expect(view.find('[data-test="clear-all"]').exists()).toBe(false);
      expect(mocks.send).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      view.unmount();
    }
  });
  it('ignores a late clipboard read after switching tools', async () => {
    let finish!: (value: string) => void;
    const read = vi.spyOn(navigator.clipboard, 'readText').mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = mount(DevTools, { global });
    try {
      await view.get('[data-test="paste"]').trigger('click');
      await view.get('[data-test="tool-utxo"]').trigger('click');
      finish(cbor);
      await flushPromises();
      expect(view.get('textarea').element.value).toBe('');
      expect(view.find('[role="alert"]').exists()).toBe(false);
      expect(mocks.send).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      view.unmount();
    }
  });
  it('expands and finds literal text in decoded JSON without changing the payload', async () => {
    const view = mount(DevTools, { global });
    await view.get('textarea').setValue(cbor);
    await view.get('textarea').trigger('keydown', { key: 'Enter', ctrlKey: true });
    await view.get('[data-test="expand-json"]').trigger('click');
    const search = view.get('[data-test="json-search"]');
    await search.setValue('TXid');
    expect(view.get('mark').text()).toBe('txId');
    await search.setValue('.*');
    expect(view.find('mark').exists()).toBe(false);
    // Braces are text too: "0{2}" is not "00", and "{1}" is not a broken pattern.
    await search.setValue('0{2}');
    expect(view.find('mark').exists()).toBe(false);
    await search.setValue('{1}');
    expect(view.find('mark').exists()).toBe(false);
    await search.setValue('{');
    expect(view.get('mark').text()).toBe('{');
    await search.setValue('0000');
    await search.trigger('keydown', { key: 'Enter' });
    expect(view.get('[data-test="json-full"]').element.textContent).toBe(view.get('.tool-code').element.textContent);
    expect(view.text()).toContain('2 / ');
    await search.trigger('keydown', { key: 'Enter', shiftKey: true });
    expect(view.text()).toContain('1 / ');
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
  it('waits for review, signs the imported bytes and broadcasts only after separate confirmation', async () => {
    const view = mount(ImportedReview, { props: { item, active: true }, global });
    expect(view.find('[data-test="sign-import"]').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
    await view.get('input').setValue(true);
    await view.get('[data-test="sign-import"]').trigger('click');
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      method: MessageTypes.SIGN_TX, data: expect.objectContaining({ txCbor: cbor }),
    }));
    expect(view.text()).toContain('dev.signed');
    await view.get('[data-test="submit-import"]').trigger('click');
    await view.get('[data-test="broadcast"]').trigger('click');
    expect(mocks.send).toHaveBeenCalledTimes(1);
    await view.get('[data-test="broadcast"]').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    const outgoing = mocks.send.mock.calls[1][0];
    expect(outgoing.method).toBe(MessageTypes.SUBMIT_TX);
    const submitted = inspect('transaction', outgoing.data.txCbor).transaction!;
    expect(submitted.tx.id).toBe(item.tx.id);
    expect(submitted.tx.witness.signatures.size).toBe(1);
    expect(view.text()).toContain('gerovault.spend.collect.submitted');
    view.unmount();
  });
  it('requires a separate decision for a signed file and stops on an unconfirmed receipt', async () => {
    const imported = inspect('transaction', cbor.replace('a0f5f6', witness + 'f5f6')).transaction!;
    const view = mount(ImportedReview, { props: { item: imported, active: true }, global });
    await view.get('input').setValue(true);
    await view.get('[data-test="submit-import"]').trigger('click');
    expect(mocks.send).not.toHaveBeenCalled();
    mocks.send.mockResolvedValueOnce({});
    await view.get('[data-test="broadcast"]').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0][0].data.txCbor).toBe(imported.cbor);
    expect(view.text()).toContain('dev.uncertain');
    expect(view.find('[data-test="broadcast"]').exists()).toBe(false);
    view.unmount();
  });
  it('does not offer a signature or broadcast in a watch wallet', async () => {
    walletStore.loggedWallet.type = WalletType.Watch;
    const imported = inspect('transaction', cbor.replace('a0f5f6', witness + 'f5f6')).transaction!;
    const view = mount(ImportedReview, { props: { item: imported, active: true }, global });
    expect(view.find('[data-test="sign-import"]').exists()).toBe(false);
    expect(view.find('[data-test="submit-import"]').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
  it('offers no signature for a transaction that creates a listing, as the worker would refuse it after the password', async () => {
    const scriptHash = '22'.repeat(28);
    mocks.deployments.mockReturnValue([{ version: 1, scriptHash, referenceScript: '00'.repeat(32) + '#0', feeAddress: '',
      feeBps: 0, minFeeLovelace: 0n, maxFeeLovelace: null, sourceCommit: '' }]);
    const listing = inspect('transaction', cbor.replace('60' + '11'.repeat(28), '70' + scriptHash)).transaction!;
    const view = mount(ImportedReview, { props: { item: listing, active: true }, global });
    expect(view.get('[role="alert"]').text()).toContain('nftMarket.error.signFromMarket');
    expect(view.find('input').exists()).toBe(false);
    expect(view.find('[data-test="sign-import"]').exists()).toBe(false);
    expect(view.find('[data-test="submit-import"]').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();

    // Signed elsewhere: nothing to sign here, and it can still be submitted after the review.
    const signature = 'a10081825820' + toHex(ed25519.getPublicKey(key)) + '5840' + toHex(ed25519.sign(fromHex(listing.tx.id), key));
    const signed = inspect('transaction', listing.cbor.replace('a0f5f6', signature + 'f5f6')).transaction!;
    const review = mount(ImportedReview, { props: { item: signed, active: true }, global });
    expect(review.find('[role="alert"]').exists()).toBe(false);
    expect(review.get('[data-test="market-only"]').text()).toContain('nftMarket.error.signFromMarket');
    expect(review.find('[data-test="sign-import"]').exists()).toBe(false);
    // Its listing has no readable terms: the market warning is accepted before anything is sent.
    expect(review.get('input').attributes('disabled')).toBeDefined();
    review.findComponent(TxApprovalIntents).vm.$emit('update:marketAck', true);
    await nextTick();
    await review.get('input').setValue(true);
    expect(review.get('[data-test="submit-import"]').attributes('disabled')).toBeUndefined();
    expect(mocks.send).not.toHaveBeenCalled();
    review.unmount();
  });
  it('keeps mismatched networks out of both action paths', () => {
    walletStore.loggedWallet.network = Network.MAINNET;
    const view = mount(ImportedReview, { props: { item, active: true }, global });
    expect(view.text()).toContain('dev.wrongNetwork');
    expect(view.find('input').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
    view.unmount();
  });
});
