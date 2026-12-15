import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import DappStakedBreakdown from './DappStakedBreakdown.vue';

// The unstake hint names what is staked: tokens on a token row, ADA on the ADA row.
enableAutoUnmount(afterEach);

function render(props: { available: number; parts: { dappName: string; balance: number }[]; ticker: string; ada?: boolean }) {
  return mount(DappStakedBreakdown, { props, global: { plugins: [createTestVuetify(), i18nPlugin] } });
}

describe('DappStakedBreakdown', () => {
  it('speaks of tokens on a token row', () => {
    const view = render({ available: 1, parts: [{ dappName: 'FluidTokens', balance: 2 }], ticker: 'FLDT' });
    expect(view.find('.dapp-staked-breakdown__hint').text()).toBe(
      'These tokens are held by FluidTokens\'s contract. Unstake them in FluidTokens to send them.',
    );
  });

  it('speaks of ADA on the ADA row, below its available line', () => {
    const view = render({ available: 10, parts: [{ dappName: 'FluidTokens', balance: 2.61186 }], ticker: 'ADA', ada: true });
    expect(view.find('[data-test="dapp-staked-available"]').exists()).toBe(true);
    expect(view.find('.dapp-staked-breakdown__hint').text()).toBe(
      'This ADA is held by FluidTokens\'s contract. Unstake it in FluidTokens to send it.',
    );
  });
});
