// The panel's Earn page: Staking has a page in the panel, everything else opens in the dashboard.
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({ push: vi.fn(), openFullDashboard: vi.fn() }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: spies.push }) }));
vi.mock('@/shared/utils/openFullDashboard', () => ({ openFullDashboard: spies.openFullDashboard }));
vi.mock('@/modules/earn/EarnHub.vue', () => ({
  default: { name: 'EarnHub', emits: ['open', 'navigate', 'withdraw'], template: '<section data-test="hub" />' },
}));

import EarnPage from './EarnPage.vue';

describe('side panel Earn page', () => {
  beforeEach(() => {
    spies.push.mockReset();
    spies.openFullDashboard.mockReset();
  });

  it('shows the Earn hub and opens Staking in the panel', () => {
    const page = mount(EarnPage);
    expect(page.find('[data-test="hub"]').exists()).toBe(true);
    page.getComponent({ name: 'EarnHub' }).vm.$emit('navigate', '/staking');
    expect(spies.push).toHaveBeenCalledWith('/staking');
    expect(spies.openFullDashboard).not.toHaveBeenCalled();
  });

  it('opens the other pages and the partner tabs in the dashboard', () => {
    const hub = mount(EarnPage).getComponent({ name: 'EarnHub' });
    hub.vm.$emit('navigate', '/cashback');
    hub.vm.$emit('open', 'realfi');
    hub.vm.$emit('withdraw');
    expect(spies.openFullDashboard.mock.calls).toEqual([['#/cashback', true], ['#/realfi?tab=realfi', true], ['#/staking', true]]);
    expect(spies.push).not.toHaveBeenCalled();
  });
});
