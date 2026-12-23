import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { dialogControls } from '@test/helpers/dialogControls';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import WCSessionProposal from './WCSessionProposal.vue';

const controller = vi.hoisted(() => ({ requestData: vi.fn(), returnData: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { createInternalController: () => controller } }));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({ loggedWallet: { name: 'Daily', chain: 'Cardano', network: 'Mainnet' } }),
}));
vi.mock('@/stores/geroStore', () => ({ geroStore: { wallets: [] } }));
vi.mock('@/popup/modules/components/PopupHeader.vue', () => ({
  default: { template: '<main><slot name="identity" /><slot /></main>' },
}));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

enableAutoUnmount(afterEach);
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

async function render(chains: string[]) {
  vi.spyOn(window, 'close').mockImplementation(() => {});
  controller.requestData.mockResolvedValue({ data: {
    id: 7, proposer: { metadata: { name: 'Example', url: 'https://app.example.org' } },
    wcVerify: { state: 'mismatch', origin: 'https://other.example.org' },
    optionalNamespaces: { cip34: { chains }, eip155: { chains: ['eip155:137'] } },
  } });
  const wrapper = mount(WCSessionProposal, { global: {
    stubs: { ...dialogControls(async () => ({ valid: true, errors: [] })), 'v-progress-circular': true },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
  } });
  await flushPromises();
  return wrapper;
}

describe('WalletConnect popup', () => {
  it('shows the site, warning, wallet and signing scope, and connects once without a checkbox', async () => {
    const wrapper = await render(['cip34:1-764824073']);
    expect(wrapper.text()).toContain('app.example.org');
    expect(wrapper.get('[data-testid="wc-verify-mismatch"]').text()).toContain('walletConnect.verify.mismatch');
    expect(wrapper.text()).toContain('Daily');
    expect(wrapper.text()).toContain('walletConnect.signSeparately');
    expect(wrapper.get('details').text()).toContain('Polygon');
    expect(wrapper.find('v-checkbox-stub').exists()).toBe(false);
    await wrapper.get('[data-test="wc-connect"]').trigger('click');
    expect(controller.returnData).toHaveBeenCalledExactlyOnceWith({ data: { approved: true, proposalId: 7 }, error: undefined });
  });

  it('offers only rejection on a mismatched network and handles Escape', async () => {
    const wrapper = await render(['cip34:0-1']);
    expect(wrapper.find('[data-test="wc-connect"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('walletConnect.cardanoAccess');
    expect(wrapper.get('[data-test="wc-reject"]').text()).toContain('walletConnect.rejectRequest');
    await wrapper.get('main').trigger('keydown.esc');
    expect(controller.returnData).toHaveBeenCalledExactlyOnceWith({ data: { approved: false }, error: undefined });
  });
});
