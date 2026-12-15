import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ConfirmingFundsChip from './ConfirmingFundsChip.vue';
import { walletStore } from '@/stores/walletStore';
import { CONFIRMING_OVERDUE_MS, isConfirmingOverdue } from '@/shared/utils/confirmingFunds';

const t = (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`;
// Every mounted chip follows the store, so each test takes its own down again.
const mounted: { unmount(): void }[] = [];
const render = (props: { compact?: boolean } = {}) => {
  const wrapper = mount(ConfirmingFundsChip, {
    props,
    global: { mocks: { $t: t }, stubs: { 'v-icon': true } },
  });
  mounted.push(wrapper);
  return wrapper;
};
const NOW = 1_800_000_000_000;

describe('ConfirmingFundsChip', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount();
    vi.useRealTimers();
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
    walletStore.config = { ...(walletStore.config ?? {}), hideBalances: false };
  });

  it('shows nothing when every output is proven', () => {
    expect(render().find('[data-test="confirming-chip"]').exists()).toBe(false);
  });

  it('shows nothing for funds that were left out: those have their own note', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '900000000', units: [] };
    expect(render().html()).not.toContain('confirming-chip');
  });

  it('names the ADA being confirmed, and says it is in the balance and usable', () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW } };
    const chip = render().find('[data-test="confirming-chip"]');
    expect(chip.text()).toMatch(/wallet\.unconfirmedFunds\.confirming\|\S*2\.5/);
    expect(chip.attributes('title')).toMatch(/wallet\.unconfirmedFunds\.confirmingHint\|\S*2\.5/);
    expect(chip.attributes('aria-label')).toBe(chip.attributes('title'));
    expect(chip.attributes('role')).toBe('status');
  });

  it('says tokens are being confirmed too', () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '1500000', units: ['ab'], since: NOW } };
    expect(render().find('[data-test="confirming-chip"]').attributes('title')).toContain('wallet.unconfirmedFunds.confirmingHintTokens|');
  });

  it('is the word alone where space is short', () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW } };
    expect(render({ compact: true }).find('[data-test="confirming-chip"]').text()).toContain('wallet.unconfirmedFunds.confirmingShort|');
  });

  it('never names the figure while balances are hidden', () => {
    walletStore.config = { ...(walletStore.config ?? {}), hideBalances: true };
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW } };
    const chip = render().find('[data-test="confirming-chip"]');
    expect(chip.text()).toContain('wallet.unconfirmedFunds.confirmingShort|');
    expect(chip.html()).not.toContain('2.5');
  });

  it('changes its words and tone once the check has stayed unanswered for long, and not before', async () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: ['ab'], since: NOW } };
    const wrapper = render();
    await vi.advanceTimersByTimeAsync(CONFIRMING_OVERDUE_MS - 20_000);
    expect(wrapper.find('[data-test="confirming-chip"]').exists()).toBe(true);

    await vi.advanceTimersByTimeAsync(40_000);
    const chip = wrapper.find('[data-test="confirming-chip-overdue"]');
    expect(chip.text()).toMatch(/wallet\.unconfirmedFunds\.overdue\|\S*2\.5/);
    expect(chip.attributes('title')).toContain('wallet.unconfirmedFunds.overdueHintTokens|');
    expect(chip.classes()).toContain('confirming-chip--overdue');
  });

  it('is overdue at once for funds first reported long ago (a reopened page)', () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW - CONFIRMING_OVERDUE_MS } };
    expect(render({ compact: true }).find('[data-test="confirming-chip-overdue"]').text()).toContain('wallet.unconfirmedFunds.overdueShort|');
  });

  it('stops its clock when nothing is confirming and when it is removed', async () => {
    // Follow this component's own interval by its id.
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const started = () => set.mock.results.filter((_, i) => set.mock.calls[i]?.[1] === 15_000).map((r) => r.value);
    const stopped = (id: unknown) => clear.mock.calls.some(([arg]) => arg === id);

    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW } };
    const wrapper = render();
    expect(started()).toHaveLength(1);
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
    await wrapper.vm.$nextTick();
    expect(stopped(started()[0])).toBe(true);

    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 1, lovelace: '2500000', units: [], since: NOW } };
    await wrapper.vm.$nextTick();
    expect(started()).toHaveLength(2);
    expect(stopped(started()[1])).toBe(false);
    wrapper.unmount();
    expect(stopped(started()[1])).toBe(true);
    set.mockRestore();
    clear.mockRestore();
  });
});

describe('isConfirmingOverdue', () => {
  it('is false for no funds and before the limit, true from it', () => {
    expect(isConfirmingOverdue(0, NOW)).toBe(false);
    expect(isConfirmingOverdue(NOW, NOW + CONFIRMING_OVERDUE_MS - 1)).toBe(false);
    expect(isConfirmingOverdue(NOW, NOW + CONFIRMING_OVERDUE_MS)).toBe(true);
  });
});
