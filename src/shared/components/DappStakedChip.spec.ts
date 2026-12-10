import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import DappStakedChip from './DappStakedChip.vue';

// A holdings row whose token is partly staked in an allowlisted dApp says how much, and where,
// under its quantity (the quantity itself is available + staked).
enableAutoUnmount(afterEach);

function render(props: { dappName: string; balance: number; ticker: string; wrap?: boolean }) {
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

  it('truncates by default, and wraps instead when asked (a narrow table column)', () => {
    const truncated = render({ dappName: 'FluidTokens', balance: 1, ticker: 'FLDT' });
    expect(truncated.find('.text-truncate').exists()).toBe(true);
    expect(truncated.find('.dapp-staked-chip--wrap').exists()).toBe(false);

    const wrapped = render({ dappName: 'FluidTokens', balance: 1, ticker: 'FLDT', wrap: true });
    expect(wrapped.find('.dapp-staked-chip--wrap').exists()).toBe(true);
    expect(wrapped.find('.text-truncate').exists()).toBe(false);
    expect(wrapped.find('[data-test="dapp-staked-chip"]').text()).toBe('1.00 staked · FluidTokens');
  });
});
