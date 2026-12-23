import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { DialogShell, dialogControls, deferred } from '@test/helpers/dialogControls';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { PROPOSAL_WAIT_MS } from '@/services/walletConnect/pairingProgress';
import WalletConnectPairDialog from './WalletConnectPairDialog.vue';

const h = vi.hoisted(() => ({ send: vi.fn(), subscribe: vi.fn(), reset: vi.fn() }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: h.send } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: h.subscribe } }));
vi.mock('@/utils/assets', () => ({ default: { walletConnectLogo: '' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/components/AnimatedQRScanner.vue', () => ({ default: {
  methods: { reset: h.reset }, template: '<button id="scan" @click="$emit(\'scan\', \'https://other.example\')" />',
} }));

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', 'demo');
  h.subscribe.mockReturnValue(vi.fn());
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); vi.useRealTimers(); });

function render() {
  const slot = { template: '<div><slot /></div>' };
  return mount(WalletConnectPairDialog, { props: { modelValue: true }, global: {
    stubs: {
      ...dialogControls(async () => ({ valid: true, errors: [] })),
      BaseDialog: DialogShell, 'v-progress-circular': true, 'v-window': slot, 'v-window-item': slot, 'v-tab': slot,
      'v-tabs': { template: '<button id="tabs" @click="$emit(\'update:modelValue\', 1)" />' },
    },
    config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
  } });
}

async function submit(wrapper: ReturnType<typeof render>) {
  const field = wrapper.get('input');
  await field.setValue('wc:first@2?relay-protocol=irn');
  await field.trigger('keyup.enter');
  await flushPromises();
  return field;
}

describe('WalletConnect pairing', () => {
  it('shows availability before offering a link or camera', () => {
    vi.stubEnv('VITE_WALLETCONNECT_PROJECT_ID', ' ');
    const wrapper = render();
    expect(wrapper.text()).toContain('walletConnect.error.noProjectId');
    expect(wrapper.find('input').exists()).toBe(false);
    expect(wrapper.find('#tabs').exists()).toBe(false);
  });

  it.each(['WC_PAIR_USED', 'WC_PAIR_EXPIRED'])('prevents resubmission and clears %s on replacement', async error => {
    h.send.mockResolvedValue({ data: { error } });
    const wrapper = render();
    const field = await submit(wrapper);
    expect(field.attributes('error-messages')).toContain('walletConnect.error.uri');
    await field.trigger('keyup.enter');
    expect(h.send).toHaveBeenCalledOnce();
    await field.setValue('wc:second@2');
    expect(field.attributes('error-messages')).toBe('');
    await field.trigger('keyup.enter');
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it('ignores late replies to a replaced link', async () => {
    const response = deferred<unknown>();
    h.send.mockReturnValue(response.promise);
    const field = await submit(render());
    await field.setValue('wc:second@2');
    response.resolve({ data: { error: 'WC_PAIR_USED' } });
    await flushPromises();
    expect(field.attributes('error-messages')).toBe('');
  });

  it('lets the user restart a stopped scanner after a non-WalletConnect QR', async () => {
    const wrapper = render();
    await wrapper.get('#tabs').trigger('click');
    await wrapper.get('#scan').trigger('click');
    expect(wrapper.text()).toContain('walletConnect.invalidQr');
    await wrapper.get('[data-test="wc-scan-again"]').trigger('click');
    expect(h.reset).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
  });

  it('waits for a matching session before announcing success', async () => {
    h.send.mockResolvedValue({ data: { success: true } });
    const wrapper = render();
    await submit(wrapper);
    const notify = h.subscribe.mock.calls[0][1];
    const id = h.send.mock.calls[0][0].id;
    notify({ id: 'unrelated', stage: 'connected' });
    await flushPromises();
    expect(wrapper.text()).toContain('walletConnect.waiting');
    notify({ id, stage: 'reviewing' });
    await flushPromises();
    expect(wrapper.text()).toContain('walletConnect.reviewing');
    notify({ id, stage: 'connected' });
    await flushPromises();
    expect(wrapper.text()).toContain('walletConnect.connected');
  });

  it('preserves an early proposal and ignores an old attempt after reopening', async () => {
    const response = deferred<unknown>();
    h.send.mockReturnValue(response.promise);
    const wrapper = render();
    await submit(wrapper);
    const notify = h.subscribe.mock.calls[0][1];
    const id = h.send.mock.calls[0][0].id;
    notify({ id, stage: 'reviewing' });
    response.resolve({ data: { success: true } });
    await flushPromises();
    expect(wrapper.text()).toContain('walletConnect.reviewing');
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true });
    notify({ id, stage: 'connected' });
    await flushPromises();
    expect(wrapper.text()).not.toContain('walletConnect.connected');
    expect(wrapper.get('input').element.value).toBe('');
  });

  it('times out without a proposal', async () => {
    vi.useFakeTimers();
    h.send.mockResolvedValue({ data: { success: true } });
    const wrapper = render();
    await submit(wrapper);
    await vi.advanceTimersByTimeAsync(PROPOSAL_WAIT_MS);
    expect(wrapper.text()).toContain('walletConnect.timeout');
  });
});
