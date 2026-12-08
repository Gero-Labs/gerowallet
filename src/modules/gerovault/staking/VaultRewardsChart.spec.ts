// The Staking tab's rewards chart: twenty epochs of bars, then the coming payouts at the estimate,
// drawn apart; no estimate and no chart before anything was paid; a read that failed offers a retry.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { epochStartMs, type RewardRow } from './rewardMath';
import VaultRewardsChart from './VaultRewardsChart.vue';

enableAutoUnmount(afterEach);
const $t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
const NOW = epochStartMs('preprod', 330) + 1000;

const mountChart = (rows: RewardRow[], extra: Record<string, unknown> = {}) => mount(VaultRewardsChart, {
  props: { rows, state: 'ready', network: 'preprod', registered: true, now: () => NOW, ...extra },
  global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
});

describe('the rewards chart', () => {
  it('draws twenty epochs then three expected payouts at the average, and says the estimate', () => {
    const w = mountChart([{ epoch: 326, lovelace: 3_000_000n }, { epoch: 327, lovelace: 1_000_000n }]);
    const bars = w.findAll('rect');
    expect(bars).toHaveLength(23);
    expect(bars.filter(b => b.attributes('data-projected') === 'true')).toHaveLength(3);
    expect(w.get('[data-test="vault-rewards-estimate"]').text()).toContain('"amount":"2"');
    expect(w.get('[data-test="vault-rewards-chart"]').attributes('aria-label')).toBeTruthy();
  });

  it('shows no chart and no estimate before the first payout, and why', () => {
    const w = mountChart([]);
    expect(w.find('[data-test="vault-rewards-chart"]').exists()).toBe(false);
    expect(w.get('[data-test="vault-rewards-none"]').text()).toContain('noneYet');
    expect(mountChart([], { registered: false }).get('[data-test="vault-rewards-none"]').text()).toContain('notStaking');
  });

  it('offers a retry when the history could not be read', async () => {
    const w = mountChart([], { state: 'error' });
    expect(w.find('[data-test="vault-rewards-none"]').exists()).toBe(false);
    expect(w.text()).toContain('gerovault.staking.chart.failed');
  });
});
