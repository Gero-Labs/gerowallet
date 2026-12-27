import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { dialogControls } from '@test/helpers/dialogControls';
// @ts-ignore: tsconfig ships no `*.vue` shim; vite resolves this fine.
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import { useWcRequestExpired } from '@/shared/composables/useWcRequestExpired';

const route = vi.hoisted(() => ({ query: {} as Record<string, string> }));
vi.mock('vue-router', () => ({ useRoute: () => route }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanUrl: vi.fn(async () => 'low') } }));
vi.mock('@/shared/components/Select.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

enableAutoUnmount(afterEach);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('useWcRequestExpired', () => {
  const run = (initial: unknown) => {
    const state = reactive({ at: initial });
    const wrapper = mount({ setup: () => ({ expired: useWcRequestExpired(() => state.at) }), template: '<i>{{ expired }}</i>' });
    return { state, wrapper };
  };

  it('turns true when the deadline passes, and starts over for the next request', async () => {
    const { state, wrapper } = run(1_005_000);
    expect(wrapper.text()).toBe('false');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(wrapper.text()).toBe('false');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wrapper.text()).toBe('true');
    state.at = 1_060_000;
    await nextTick();
    expect(wrapper.text()).toBe('false');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wrapper.text()).toBe('true');
  });

  it('is true at once for a request already past its deadline', () => {
    expect(run(999_000).wrapper.text()).toBe('true');
  });

  it('never expires a request without a readable deadline', async () => {
    for (const value of [undefined, null, '', 'soon', 0]) {
      const { wrapper } = run(value);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(wrapper.text()).toBe('false');
    }
  });
});

describe('an approval popup for a WalletConnect request', () => {
  const popup = () => mount(PopupHeader, {
    props: { title: 'Sign', disabled: true },
    slots: { default: '<button data-test="sign">sign</button>' },
    global: {
      stubs: { ...dialogControls(async () => ({ valid: true, errors: [] })), 'v-progress-circular': true, 'v-avatar': true },
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    },
  });

  it('takes the signing controls away once the website stopped waiting, and only closes', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    route.query = { website: 'https://app.example', wc: 'verified', wcExpires: '1005000' };
    const wrapper = popup();
    expect(wrapper.find('[data-test="sign"]').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(wrapper.find('[data-test="sign"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('walletConnect.requestExpired');
    await wrapper.get('[data-test="request-notice-action"]').trigger('click');
    expect(close).toHaveBeenCalledOnce();
  });

  it('leaves other popups alone', async () => {
    route.query = { website: 'https://app.example' };
    const wrapper = popup();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(wrapper.find('[data-test="sign"]').exists()).toBe(true);
  });
});
