// Plain ADA as the display currency, through the real converter, market cache and valuation: an ADA
// balance is valued in USD and converted back, so both steps must use the same ADA price.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeLastKnown } from '@/shared/utils/lastKnown';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { useMarketData, type MarketToken } from '@/modules/market/composables/useMarketData';
import { useCurrencyConverter } from './useCurrencyConverter';
import { useHoldingsValuation } from './useHoldingsValuation';

vi.mock('@/api/api', () => ({ Api: class { fetchFiatRates = async () => ({ ada: 8 }); } }));
// The first market list never arrives by itself.
vi.mock('@/api/market-api', () => ({ default: { getAdaPrice: () => new Promise(() => {}) } }));
vi.mock('@/api/market-terminal-api', () => ({ default: {} }));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({
    loggedWallet: null, config: {}, tokens: {}, programmableTokens: {}, utxos: [], collateral: null, dappStaked: {},
  }),
  totalProgrammableLockedLovelace: () => 0n,
  totalListedLockedLovelace: () => 0n,
}));
vi.mock('@/stores/priceStore', async () => ({ priceStore: (await import('vue')).reactive({ adaUsd: null }) }));
vi.mock('@/stores/tokenMetadataStore', () => ({ tokenMetadataStore: { tokens: {} } }));
vi.mock('@/chrome/serialization', () => ({ getBalance: () => ({ coin: () => 0n }) }));

const STAKE = 'stake1uplainada';
const adaRow = (price: number) => ({ unit: 'lovelace', price, priceAda: 1, isNative: true }) as MarketToken;
let market: ReturnType<typeof useMarketData>;

beforeEach(() => {
  Object.assign(walletStore, {
    loggedWallet: { chain: 'Cardano', network: 'Mainnet', stakeAddress: STAKE },
    config: { currency: 'ada' },
    tokens: { lovelace: { unit: 'lovelace', quantity: '100000000', metadata: { decimals: 6 } } },
  });
  Object.assign(priceStore, { adaUsd: { lastPrice: 0.4 } });
  market = useMarketData();
  market.allTokens.value = [];
});
afterEach(() => {
  market.allTokens.value = [];
  market.cleanup();
  localStorage.clear();
});

describe('an ADA balance shown in plain ADA', () => {
  const shown = () => useCurrencyConverter().convertFiat(useHoldingsValuation().holdings.value[0].value ?? 0);

  it('is the balance while the market list loads and the holdings use the last-known price', () => {
    writeLastKnown('heldPrices', STAKE, [adaRow(0.5)]);

    expect(useHoldingsValuation().nativePriceUsd.value).toBe(0.5);
    expect(shown()).toBeCloseTo(100, 8);
  });

  it('is the balance with the list loaded, and with the ticker alone', () => {
    expect(shown()).toBeCloseTo(100, 8);

    market.allTokens.value = [adaRow(0.6)];
    expect(useHoldingsValuation().nativePriceUsd.value).toBe(0.6);
    expect(shown()).toBeCloseTo(100, 8);
  });
});
