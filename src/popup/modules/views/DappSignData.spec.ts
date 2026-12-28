import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { dialogControls } from '@test/helpers/dialogControls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ requestData: vi.fn(), send: vi.fn() }));
vi.mock('@/services/cip45/signingAuthorization', () => ({ validateCip45Signing: vi.fn(async () => undefined) }));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: {
  sendToBackgroundFromOptions: mocks.send,
  createInternalController: () => ({ requestData: mocks.requestData, returnData: vi.fn() }),
} }));
vi.mock('@/popup/modules/components/PopupHeader.vue', () => ({ default: { template: '<main><slot /></main>' } }));
vi.mock('@/shared/components/PassKeyPasswordField.vue', () => ({ default: { emits: ['update:model-value', 'enter'], template: '<input data-testid="password" @keyup.enter="$emit(\'enter\')" />' } }));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => ({ default: { template: '<button />' } }));
vi.mock('@/shared/components/AnimatedQRCode.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/components/AnimatedQRScanner.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/utils/ledger', () => ({ default: {} }));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: vi.fn() }));
vi.mock('@/shared/utils/keystone', () => ({ createKeystoneDataSignRequest: vi.fn(), parseDataSignature: vi.fn() }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
vi.mock('@/plugins/hardwareLoading', () => ({ default: { begin: vi.fn(), end: vi.fn() } }));
vi.mock('@/shared/composables/useTranslation', async () => {
  const { useMockTranslation } = await import('@test/helpers/translations');
  return { useTranslation: useMockTranslation };
});

import DappSignData from './DappSignData.vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network, WalletType } from '@/models/types';

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.send.mockResolvedValue({ data: { success: true } });
  walletStore.loggedWallet = { id: 1, type: WalletType.Normal, chain: Blockchain.CARDANO, network: Network.MAINNET, encryptionMethod: 'password' } as never;
  walletStore.isLocked = false;
});

async function open(payload: unknown) {
  mocks.requestData.mockResolvedValue({ data: { payload, address: 'stake1signer' } });
  const view = mount(DappSignData, { global: {
    stubs: { ...dialogControls(async () => ({ valid: true, errors: [] })), 'v-card-subtitle': true },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key, $route: { query: { website: 'https://dapp.example' } } }) },
  } });
  await flushPromises();
  return view;
}

describe('popup signData', () => {
  it('shows the signing address, and hex for a payload that is not plain text', async () => {
    const view = await open('fffe00');
    expect(view.get('[data-testid="sign-data-address"]').text()).toBe('stake1signer');
    expect(view.get('[data-testid="sign-data-message"]').text()).toBe('0xfffe00');
  });

  it('sends exactly the payload it showed', async () => {
    const view = await open('6869');
    expect(view.get('[data-testid="sign-data-message"]').text()).toBe('hi');
    await view.get('[data-testid="password"]').trigger('keyup.enter');
    await flushPromises();
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ payload: '6869', address: 'stake1signer' }) }));
  });

  it('never signs a malformed payload, Enter included', async () => {
    const view = await open('686');
    expect(view.text()).toContain('signTx.malformedSignData');
    await view.get('[data-testid="password"]').trigger('keyup.enter');
    await flushPromises();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
