import { describe, it, expect, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import UnconfirmedFundsNote from './UnconfirmedFundsNote.vue';
import { walletStore } from '@/stores/walletStore';

const t = (key: string, params?: Record<string, unknown>) => `${key}|${params?.['amount'] ?? ''}`;
const render = () => mount(UnconfirmedFundsNote, {
  global: { mocks: { $t: t }, stubs: { 'v-icon': true } },
});

describe('UnconfirmedFundsNote', () => {
  afterEach(() => {
    walletStore.unconfirmedFunds = { count: 0, lovelace: '0', units: [] };
  });

  it('shows nothing when every output is proven', () => {
    expect(render().find('[data-test="unconfirmed-funds-note"]').exists()).toBe(false);
  });

  it('names the ADA still waiting for proof', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '2500000', units: [] };
    const text = render().text();
    expect(text).toContain('wallet.unconfirmedFunds.note|');
    expect(text).toContain('2.5');
  });

  it('says tokens are waiting too', () => {
    walletStore.unconfirmedFunds = { count: 1, lovelace: '1500000', units: ['ab'] };
    expect(render().text()).toContain('wallet.unconfirmedFunds.noteTokens|');
  });
});
