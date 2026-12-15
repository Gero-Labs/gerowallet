import { describe, it, expect, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import RefusedFundsNote from './RefusedFundsNote.vue';
import { walletStore } from '@/stores/walletStore';

const t = (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`;
const render = () => mount(RefusedFundsNote, {
  global: { mocks: { $t: t }, stubs: { 'v-icon': true } },
});

describe('RefusedFundsNote', () => {
  afterEach(() => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
  });

  it('shows nothing when no report was contradicted', () => {
    expect(render().find('[data-test="refused-funds-note"]').exists()).toBe(false);
  });

  // Funds that are only being confirmed stay in the balance: no line above the page for them.
  it('shows nothing for funds that are still being confirmed', () => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [], confirming: { count: 3, lovelace: '9000000', units: ['ab'], since: 1 } };
    expect(render().find('[data-test="refused-funds-note"]').exists()).toBe(false);
  });

  it('names the ADA that was left out', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '2500000', units: [] };
    const text = render().text();
    expect(text).toContain('wallet.unconfirmedFunds.refused|');
    expect(text).toContain('2.5');
  });

  it('says tokens were left out too', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '1500000', units: ['ab'] };
    expect(render().text()).toContain('wallet.unconfirmedFunds.refusedTokens|');
  });
});
