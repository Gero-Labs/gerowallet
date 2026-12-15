// The drawer's Orders tab: "Manage orders in Swap" opens the Swap widget the way the header's
// quick action does (the shared quick-action dialog state), not the Swap page; hidden while Swap
// is switched off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';

const swapEnabled = vi.hoisted(() => ({ value: true }));
const push = vi.hoisted(() => vi.fn());
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isSwapEnabled: () => swapEnabled.value } }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/modules/market/composables/useNativeCurrency', async () => {
  const { ref } = await import('vue');
  return { useNativeCurrency: () => ({ currencySymbol: ref('₳'), currencyTicker: ref('ADA') }) };
});

import TokenOrdersTab from './TokenOrdersTab.vue';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';

enableAutoUnmount(afterEach);
const quickActions = useQuickActionDialogs();

beforeEach(() => {
  swapEnabled.value = true;
  push.mockReset();
  quickActions.closeDialog();
});

function render() {
  return mount(TokenOrdersTab, {
    props: { orders: [], unit: 'ab'.repeat(28), ticker: 'SNEK', decimals: 0 },
    global: { plugins: [createTestVuetify(), i18nPlugin] },
  });
}

describe('TokenOrdersTab manage link', () => {
  it('opens the Swap dialog, not the Swap page', async () => {
    const wrapper = render();
    const link = wrapper.get('[data-test="token-orders-manage"]');
    expect(link.text()).toContain('Manage orders in Swap');
    await link.trigger('click');
    expect(quickActions.state.activeDialog).toBe('SWAP');
    expect(push).not.toHaveBeenCalled();
  });

  it('is hidden while Swap is switched off', () => {
    swapEnabled.value = false;
    expect(render().find('[data-test="token-orders-manage"]').exists()).toBe(false);
  });
});
