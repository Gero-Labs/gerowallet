import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { dialogControls } from '@test/helpers/dialogControls';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const mocks = vi.hoisted(() => ({ request: vi.fn(), returnData: vi.fn(), background: vi.fn(), error: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: {
  createInternalController: () => ({ requestData: mocks.request, returnData: mocks.returnData }),
  sendToBackgroundFromOptions: mocks.background,
} }));
vi.mock('@/stores/walletStore', async () => ({ walletStore: (await import('vue')).reactive({ loggedWallet: {}, isLocked: false, tokens: {} }) }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: mocks.error } }));
vi.mock('@/utils/rules', () => ({ default: { required: () => () => true } }));
vi.mock('@/popup/modules/components/PopupHeader.vue', () => ({ default: { template: '<main><slot /></main>' } }));
vi.mock('@/shared/components/EmbeddedSiteWarning.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<div data-testid="passkey" />' } }));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({ default: {
  props: ['modelValue'], emits: ['update:model-value'],
  template: '<input data-testid="password" :value="modelValue" @input="$emit(\'update:model-value\', $event.target.value)" />',
} }));
// Stands in for the review: it receives the batch's CBOR and reports blocked or clear, as the real one does.
vi.mock('@/shared/components/BatchTxReview.vue', () => ({ default: {
  name: 'BatchTxReview', props: ['txCbors', 'website', 'tokenInfo'], emits: ['update:blocked'],
  template: '<div><button data-testid="clear" @click="$emit(\'update:blocked\', false)">clear</button></div>',
} }));

import SignTxs from './SignTxs.vue';
import { walletStore } from '@/stores/walletStore';
import { WalletType } from '@/models/types';
import { MessageTypes } from '@/models/MessageTypes';
import { TxSignError } from '@/chrome/config';

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockResolvedValue({ data: { txs: [{ tx: 'aa', partialSign: false }, { tx: 'bb', partialSign: false }] } });
  mocks.returnData.mockResolvedValue(undefined);
  walletStore.loggedWallet = { id: 1, type: WalletType.Normal } as never;
  walletStore.isLocked = false;
  vi.spyOn(window, 'close').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function render() {
  const view = mount(SignTxs, { global: {
    stubs: { ...dialogControls(async () => ({ valid: true, errors: [] })) },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key, $route: { query: { website: 'https://dapp.example' } } }) },
  } });
  await flushPromises();
  return view;
}
type View = Awaited<ReturnType<typeof render>>;
const button = (view: View, testId: string) => view.find(`[data-testid="${testId}"]`);

describe('popup CIP-103 batch approval', () => {
  it('hands the review every transaction of the request', async () => {
    const view = await render();
    expect(view.findComponent({ name: 'BatchTxReview' }).props('txCbors')).toEqual(['aa', 'bb']);
  });

  it('names the tokens of the batch, as the side panel does', async () => {
    const unit = `${'ab'.repeat(28)}01`;
    walletStore.tokens = { [unit]: { metadata: { ticker: 'HELD', decimals: 6 } } } as never;
    const view = await render();
    expect(view.findComponent({ name: 'BatchTxReview' }).props('tokenInfo')(unit)).toEqual({ name: 'HELD', decimals: 6 });
  });

  it('signs nothing while the review is blocked', async () => {
    const view = await render();
    await button(view, 'password').setValue('pw');
    expect(button(view, 'sign-txs-sign').attributes('disabled')).toBeDefined();
    await button(view, 'sign-txs-sign').trigger('click');
    expect(mocks.background).not.toHaveBeenCalled();
  });

  it('signs the whole batch in one SIGN_TXS and returns one witness set per transaction', async () => {
    mocks.background.mockResolvedValue({ data: { witnesses: ['w0', 'w1'] } });
    const view = await render();
    await button(view, 'clear').trigger('click');
    await button(view, 'password').setValue('pw');
    await button(view, 'sign-txs-sign').trigger('click');
    await flushPromises();
    expect(mocks.background).toHaveBeenCalledExactlyOnceWith({ method: MessageTypes.SIGN_TXS, data: { txCbors: ['aa', 'bb'], password: 'pw' } });
    expect(mocks.returnData).toHaveBeenCalledExactlyOnceWith({ data: ['w0', 'w1'], error: undefined });
    expect(window.close).toHaveBeenCalled();
  });

  it('returns nothing to the dApp when the worker refuses a transaction', async () => {
    mocks.background.mockResolvedValue({ data: { error: 'Transaction 1: refused' } });
    const view = await render();
    await button(view, 'clear').trigger('click');
    await button(view, 'password').setValue('pw');
    await button(view, 'sign-txs-sign').trigger('click');
    await flushPromises();
    expect(mocks.returnData).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it('declines the whole batch', async () => {
    const view = await render();
    await button(view, 'sign-txs-decline').trigger('click');
    await flushPromises();
    expect(mocks.returnData).toHaveBeenCalledExactlyOnceWith({ data: undefined, error: TxSignError.UserDeclined });
  });

  it('offers no Sign to a hardware wallet', async () => {
    walletStore.loggedWallet = { id: 1, type: WalletType.Ledger } as never;
    const view = await render();
    expect(button(view, 'sign-txs-sign').exists()).toBe(false);
    expect(button(view, 'sign-txs-hardware').exists()).toBe(true);
  });
});
