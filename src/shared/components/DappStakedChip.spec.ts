import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import DappStakedChip from './DappStakedChip.vue';

// A holdings row whose token is partly staked in an allowlisted dApp says how much, and where,
// under its quantity (the quantity itself is available + staked).
enableAutoUnmount(afterEach);

function render(props: { dappName: string; balance: number; ticker: string; compact?: boolean }) {
  return mount(DappStakedChip, { props, global: { plugins: [createTestVuetify()] } });
}

describe('DappStakedChip', () => {
  it('shows the staked amount with two decimals and the dApp', () => {
    const chip = render({ dappName: 'FluidTokens', balance: 2083.786213, ticker: 'FLDT' });
    expect(chip.find('[data-test="dapp-staked-chip"]').text()).toBe('2,083.79 staked · FluidTokens');
  });

  it('carries an accessible label naming the token', () => {
    const chip = render({ dappName: 'FluidTokens', balance: 2083.786213, ticker: 'FLDT' });
    const el = chip.find('[data-test="dapp-staked-chip"]');
    expect(el.attributes('aria-label')).toBe('2,083.79 FLDT staked · FluidTokens');
    expect(el.attributes('role')).toBe('note');
  });

  it('shows the lock icon', () => {
    const chip = render({ dappName: 'FluidTokens', balance: 1, ticker: 'FLDT' });
    expect(chip.find('.mdi-lock-outline').exists()).toBe(true);
  });

  it('shows only the lock and the amount when compact, the dApp staying in the label', () => {
    const full = render({ dappName: 'FluidTokens', balance: 1, ticker: 'FLDT' });
    expect(full.find('.dapp-staked-chip--compact').exists()).toBe(false);
    expect(full.find('[data-test="dapp-staked-chip"]').text()).toBe('1.00 staked · FluidTokens');

    const compact = render({ dappName: 'FluidTokens', balance: 1, ticker: 'FLDT', compact: true });
    const chip = compact.find('[data-test="dapp-staked-chip"]');
    expect(chip.classes()).toContain('dapp-staked-chip--compact');
    expect(chip.classes()).not.toContain('glass-tier');
    expect(chip.text()).toBe('1.00 staked');
    expect(chip.attributes('title')).toBe('1.00 FLDT staked · FluidTokens');
  });
});
