// The holdings and market tables show money in the wallet's display currency, not always in dollars.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '../../../../test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';
import type { MarketToken } from '../composables/useMarketData';

const money = vi.hoisted(() => ({ rate: 1, symbol: '$' }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake_fixture' }, config: {}, tokens: {} } }));
vi.mock('@/modules/market/composables/useWatchlist', () => ({ useWatchlist: () => ({ isWatched: () => false, toggleWatchlist: vi.fn() }) }));
vi.mock('@/modules/market/composables/useColumnPreferences', () => ({ useColumnPreferences: () => ({ isColumnVisible: () => true }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd * money.rate, getCurrencySymbol: () => money.symbol }),
}));
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({ useNativeCurrency: () => ({ currencySymbol: 'ADA' }) }));
vi.mock('@/utils/networks', () => ({ default: { resolveCurrencyImage: () => '' } }));
vi.mock('@/shared/composables/useCnightDustRegistration', () => ({ CNIGHT_ASSETS: {}, isDustLineDismissed: () => false, dismissDustLineFor: vi.fn() }));
vi.mock('@/modules/dashboard/components/DustGenerationLine.vue', () => ({ default: { template: '<div />' } }));

import MarketTokenTable from './MarketTokenTable.vue';

enableAutoUnmount(afterEach);
beforeEach(() => Object.assign(money, { rate: 1, symbol: '$' }));

const SNEK: MarketToken = {
  unit: 'snek', rowKey: 'snek', name: 'Snek', ticker: 'SNEK', img: '', verified: false, price: 0.5, priceAda: 1, priceEur: 1,
  change1h: 0, change24h: 0, change7d: 0, volume24h: 20_000, volume7d: 300_000, mcap: 4_000_000, tvl: null, liquidity: 0,
  holders: 0, isNew: false, policyLocked: false, fingerprint: '', decimals: 0, allocation: 100, balance: 1000, value: 500,
};
const rowText = () => mount(MarketTokenTable, {
  props: { tokens: [SNEK], showHoldingsColumns: true },
  global: { plugins: [createTestVuetify(), i18nPlugin] },
}).findAll('tbody tr')[0].text();

describe('market table currency', () => {
  it('shows dollars as before', () => {
    const text = rowText();

    for (const amount of ['$0.5000', '$20.0K', '$300.0K', '$4.00M', '$500.00']) expect(text).toContain(amount);
  });

  it('shows price, volumes, market cap and value in the chosen currency', () => {
    Object.assign(money, { rate: 1.5, symbol: 'A$' });
    const text = rowText();

    for (const amount of ['A$0.7500', 'A$30.0K', 'A$450.0K', 'A$6.00M', 'A$750.00']) expect(text).toContain(amount);
    expect(text).not.toMatch(/(^|[^A])\$/);
  });

  it('shows a small yen value without decimals', () => {
    Object.assign(money, { rate: 1.6, symbol: '¥' });

    expect(rowText()).toMatch(/¥800(?!\.)/);
  });
});
