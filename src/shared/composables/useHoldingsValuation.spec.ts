// src/shared/composables/useHoldingsValuation.spec.ts
//
// Covers the CIP-113 display path: a token in walletStore.programmableTokens must
// surface as a holdings row, flagged and keyed so the dashboard can render it
// alongside spendable holdings. This is the layer between "the background has the
// data" and "the user sees it", and it had no coverage.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Cardano } from '@cardano-sdk/core';

const market = vi.hoisted(() => ({ tokens: [] as Array<Record<string, unknown>> }));
vi.mock('@/modules/market/composables/useMarketData', () => ({
  useMarketData: () => ({
    allTokens: { get value() { return market.tokens; } },
    getTokenByUnit: (unit: string) => market.tokens.find(t => t['unit'] === unit),
  }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ usdToEurRate: { value: 1 } }),
}));
vi.mock('@/modules/market/composables/useNativeCurrency', () => ({
  useNativeCurrency: () => ({
    currencyName: { value: 'Cardano' },
    currencyTicker: { value: 'ADA' },
  }),
}));
vi.mock('@/stores/priceStore', () => ({ priceStore: { adaUsd: { lastPrice: 0.4 } } }));
vi.mock('@/stores/networkStore', () => ({ networkStore: { price: { lastPrice: 0.4 } } }));
vi.mock('@/stores/coinGeckoStore', () => ({ coinGeckoStore: { cache: {} } }));
vi.mock('@/stores/tokenMetadataStore', () => ({ tokenMetadataStore: { tokens: {} } }));

import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { useHoldingsValuation } from './useHoldingsValuation';
import { REALFI_ASSETS } from '@/modules/realfi/assets';
import { tokenRowKey } from '@/shared/utils/tokenRowKey';
import { writeLastKnown } from '@/shared/utils/lastKnown';

const PROGRAMMABLE_UNIT = '8f85b5bbdee80ace3a9f75140818d8fd0f9d9672802c4006e0bee92654657374313233';
const SPENDABLE_UNIT = 'aaaabbbbccccddddeeeeffff00001111222233334444555566667777';

function resetStore() {
  walletStore.loggedWallet = { chain: 'Cardano', network: 'Preview' };
  walletStore.utxos = [];
  walletStore.collateral = null;
  walletStore.tokens = {};
  walletStore.programmableTokens = {};
  walletStore.programmableLockedLovelace = '0';
  walletStore.listedListings = [];
  walletStore.dappStaked = {};
  tokenMetadataStore.tokens = {};
  market.tokens = [];
}

describe('Mini Gero portfolio during a worker restart', () => {
  beforeEach(() => {
    resetStore();
    market.tokens = [{ unit: 'lovelace', price: 0.5 }];
    walletStore.tokens = { lovelace: {
      unit: 'lovelace', quantity: '2916623695', metadata: { decimals: 6 },
    } };
  });

  it('uses the market quote consistently even when the price store has a different tick', () => {
    const { totals, nativePriceUsd, holdings } = useHoldingsValuation();
    expect(nativePriceUsd.value).toBe(0.5);
    expect(holdings.value[0].price).toBe(0.5);
    expect(totals.value.ada).toBeCloseTo(2916.623695, 6);
    expect(totals.value.usd).toBeCloseTo(2916.623695 * 0.5, 6);
  });

  it('keeps the available amount when the price store is reconnecting', () => {
    const previous = priceStore.adaUsd;
    try {
      priceStore.adaUsd = null;
      const { totals } = useHoldingsValuation();
      expect(totals.value.ada).toBeCloseTo(2916.623695, 6);
      expect(totals.value.usd).toBeCloseTo(2916.623695 * 0.5, 6);
    } finally {
      priceStore.adaUsd = previous;
    }
  });

  it('matches the token row before and after the raw token cache arrives, excluding collateral once', () => {
    const output = (index: number, coins: bigint) => [
      { txId: 'a'.repeat(64), index }, { value: { coins } },
    ] as Cardano.Utxo;
    const reserve = output(0, 10_000_000n);
    walletStore.utxos = [reserve, output(1, 2_916_623_695n)];
    walletStore.collateral = reserve;
    walletStore.tokens = {};
    const { totals, holdings } = useHoldingsValuation();
    expect(totals.value.ada).toBeCloseTo(2916.623695, 6);
    const raw = { unit: 'lovelace', quantity: '2926623695', metadata: { decimals: 6 } };
    walletStore.tokens = { lovelace: raw };
    expect(holdings.value.filter(row => row.unit === 'lovelace')).toHaveLength(1);
    expect(totals.value.ada).toBeCloseTo(2916.623695, 6);
    expect(raw.quantity).toBe('2926623695');
    walletStore.collateral = null;
    expect(totals.value.ada).toBeCloseTo(2926.623695, 6);
  });

  it('retains ADA without quotes, including deposits once, and clears it on a wallet switch', () => {
    const previous = priceStore.adaUsd;
    try {
      market.tokens = [];
      priceStore.adaUsd = null;
      walletStore.programmableLockedLovelace = '2000000';
      const { totals } = useHoldingsValuation();
      expect(totals.value.ada).toBeCloseTo(2918.623695, 6);
      walletStore.tokens = {};
      walletStore.programmableLockedLovelace = '0';
      expect(totals.value.ada).toBe(0);
    } finally {
      priceStore.adaUsd = previous;
    }
  });
});

describe('useHoldingsValuation — CIP-113 holdings', () => {
  beforeEach(resetStore);

  it('surfaces a programmable token as a holdings row', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: {
        unit: PROGRAMMABLE_UNIT,
        name: 'Test123',
        quantity: '10',
        policy_id: '8f85b5bbdee80ace3a9f75140818d8fd0f9d9672802c4006e0bee926',
        isProgrammable: true,
      },
    };

    const { holdings } = useHoldingsValuation();
    const row = holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT);

    expect(row, 'programmable token produced no holdings row').toBeDefined();
    expect(row!.isProgrammable).toBe(true);
    expect(row!.balance).toBe(10);
  });

  it('gives the row a name so it does not render blank', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '10' },
    };
    const row = useHoldingsValuation().holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT);
    expect(row!.ticker).toBe('Test123');
  });

  it('keeps locked token holdings out of the portfolio total', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '10' },
    };
    const { holdings, totals } = useHoldingsValuation();
    const row = holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT);
    expect(row!.value).toBe(0);
    expect(totals.value.usd).toBe(0);
  });

  it('gives spendable and locked rows of the same unit distinct keys', () => {
    walletStore.tokens = {
      [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Dual', quantity: '5' },
    };
    walletStore.programmableTokens = {
      [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Dual', quantity: '7' },
    };

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === SPENDABLE_UNIT);
    expect(rows).toHaveLength(2);
    // v-data-table keys on rowKey; identical keys collide and drop a row.
    expect(new Set(rows.map(r => r.rowKey)).size).toBe(2);
    expect(rows.some(r => r.isProgrammable)).toBe(true);
    expect(rows.some(r => !r.isProgrammable)).toBe(true);
  });

  it('every row carries a rowKey, so item-key never resolves to undefined', () => {
    walletStore.tokens = {
      [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Plain', quantity: '5' },
    };
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '10' },
    };
    const rows = useHoldingsValuation().holdings.value;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => typeof r.rowKey === 'string' && r.rowKey.length > 0)).toBe(true);
  });

  it('surfaces locked ADA as its own row, keyed apart from spendable ADA', () => {
    walletStore.programmableLockedLovelace = '2500000';

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === 'lovelace');
    const locked = rows.find(r => r.isProgrammable);

    expect(locked, 'locked lovelace produced no row').toBeDefined();
    expect(locked!.rowKey).toBe('lovelace#locked');
    // 6 decimals — the row must read 2.5 ADA, not 2500000.
    expect(locked!.balance).toBe(2.5);
  });

  it('prices locked ADA at the native rate and counts it in the portfolio total', () => {
    walletStore.programmableLockedLovelace = '2500000';

    const { holdings, totals } = useHoldingsValuation();
    const locked = holdings.value.find(r => r.unit === 'lovelace' && r.isProgrammable);

    // It is the user's ADA at the native price — zeroing it would understate holdings.
    expect(locked!.price).toBe(0.4);
    expect(locked!.value).toBeCloseTo(1.0);
    expect(totals.value.usd).toBeCloseTo(1.0);
  });

  it('still leaves locked TOKENS unpriced — position at the PLB address proves nothing', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '10' },
    };
    const { holdings, totals } = useHoldingsValuation();
    const row = holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT);

    expect(row!.price).toBe(0);
    expect(row!.value).toBe(0);
    expect(totals.value.usd).toBe(0);
  });

  it('renders no locked-ADA row when nothing is locked', () => {
    walletStore.programmableLockedLovelace = '0';

    const rows = useHoldingsValuation().holdings.value;
    expect(rows.find(r => r.unit === 'lovelace' && r.isProgrammable)).toBeUndefined();
  });

  it('drops zero-quantity entries rather than rendering an empty row', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '0' },
    };
    expect(useHoldingsValuation().holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT)).toBeUndefined();
  });
});

// The wallet's own Gero NFT market listings hold lovelace too (the deposit that returns to the
// seller): the user's, not Gero-spendable, inside no spendable figure. Like the locked CIP-113
// ADA it is a row of its own, keyed apart from spendable ADA and from the CIP-113 row, priced at
// the native rate and counted in the portfolio total.
describe('useHoldingsValuation — own listing deposits', () => {
  beforeEach(resetStore);

  /** The wallet's own listings holding these deposits: the locked total is derived from them. */
  const listedWith = (...deposits: string[]) => {
    walletStore.listedListings = deposits.map((depositLovelace, i) => ({
      ref: `${String(i + 1).repeat(64)}#0`,
      unit: `${'a'.repeat(56)}${i.toString(16).padStart(2, '0')}`,
      datum: { owner: '0'.repeat(56), sellerAddress: 'addr_test1seller', price: 100_000_000n, royalties: [], buyer: null },
      depositLovelace,
      deploymentVersion: 1,
    }));
  };

  it('surfaces the listed lovelace as its own row, keyed apart from spendable ADA', () => {
    listedWith('3500000');

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === 'lovelace');
    const listed = rows.find(r => r.isListed);

    expect(listed, 'listed lovelace produced no row').toBeDefined();
    expect(listed!.rowKey).toBe('lovelace#listed');
    expect(listed!.balance).toBe(3.5);
    expect(listed!.isProgrammable).toBe(false);
  });

  it('prices it at the native rate and counts it in the portfolio total', () => {
    listedWith('2500000');

    const { holdings, totals } = useHoldingsValuation();
    const listed = holdings.value.find(r => r.isListed);

    expect(listed!.price).toBe(0.4);
    expect(listed!.value).toBeCloseTo(1.0);
    expect(totals.value.usd).toBeCloseTo(1.0);
  });

  it('keeps it apart from the locked CIP-113 ADA row', () => {
    walletStore.programmableLockedLovelace = '2500000';
    listedWith('1000000');

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === 'lovelace');

    expect(rows.map(r => r.rowKey).sort()).toEqual(['lovelace#listed', 'lovelace#locked']);
    expect(rows.find(r => r.isListed)!.balance).toBe(1);
    expect(rows.find(r => r.isProgrammable)!.balance).toBe(2.5);
  });

  it('names it "ADA in your listings", so it never reads as a second unlabeled ADA row', () => {
    listedWith('3500000');
    walletStore.programmableLockedLovelace = '2500000';
    walletStore.utxos = [];

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === 'lovelace');
    const listed = rows.find(r => r.isListed)!;

    expect(listed.name).toBe('ADA in your listings');
    // Still ADA: the ticker, and so every place that matches on it, is unchanged.
    expect(listed.ticker).toBe('ADA');
    // The CIP-113 row keeps its own wording.
    expect(rows.find(r => r.isProgrammable)!.name).not.toBe('ADA in your listings');
  });

  it('sums the deposits of every listing into the one row', () => {
    listedWith('2000000', '1500000');
    expect(useHoldingsValuation().holdings.value.find(r => r.isListed)!.balance).toBe(3.5);
  });

  it('renders no listed-ADA row when nothing is listed, or the stored value is unreadable', () => {
    listedWith('0');
    expect(useHoldingsValuation().holdings.value.find(r => r.isListed)).toBeUndefined();

    listedWith('not-a-number');
    expect(useHoldingsValuation().holdings.value.find(r => r.isListed)).toBeUndefined();
  });
});

// RealFi's USDrf/sUSDrf are canonical but new at launch, so neither the market API nor
// DexHunter vouches for them. The portfolio's verified-only filter (the mainnet
// default) would otherwise hide a user's staked balance from their own holdings.
// Issue 1267: a token at the PLB address counts as CIP-113 only when the registry lists its
// policy. Anything else is shown as an ordinary unverified token, still locked.
describe('useHoldingsValuation — CIP-113 registry', () => {
  beforeEach(resetStore);

  const UNREGISTERED_UNIT = 'd'.repeat(56) + '41495244524f50';
  const held = (unit: string, cip113Registered?: boolean) => ({
    unit, name: unit.slice(56), quantity: '10', policy_id: unit.slice(0, 56), isProgrammable: true,
    ...(cip113Registered === undefined ? {} : { cip113Registered }),
  });

  it('marks the token the registry lists, and only that one', () => {
    walletStore.programmableTokens = {
      [PROGRAMMABLE_UNIT]: held(PROGRAMMABLE_UNIT, true),
      [UNREGISTERED_UNIT]: held(UNREGISTERED_UNIT, false),
    };

    const { holdings } = useHoldingsValuation();
    expect(holdings.value.find(r => r.unit === PROGRAMMABLE_UNIT)?.cip113Registered).toBe(true);
    const spam = holdings.value.find(r => r.unit === UNREGISTERED_UNIT);
    expect(spam?.cip113Registered).toBe(false);
    expect(spam?.isProgrammable).toBe(true);
  });

  it('shows an unregistered locked token as unverified whatever its metadata says', () => {
    tokenMetadataStore.tokens = { [UNREGISTERED_UNIT]: { verified: true } };
    walletStore.programmableTokens = { [UNREGISTERED_UNIT]: held(UNREGISTERED_UNIT) };

    const { holdings } = useHoldingsValuation();
    expect(holdings.value.find(r => r.unit === UNREGISTERED_UNIT)?.verified).toBe(false);
  });

  it('leaves the same token spendable elsewhere as verified as its metadata says', () => {
    tokenMetadataStore.tokens = { [UNREGISTERED_UNIT]: { verified: true } };
    walletStore.tokens = { [UNREGISTERED_UNIT]: { quantity: '3', policy_id: 'd'.repeat(56) } };

    const { holdings } = useHoldingsValuation();
    const row = holdings.value.find(r => r.unit === UNREGISTERED_UNIT);
    expect(row?.verified).toBe(true);
    expect(row?.cip113Registered).toBe(false);
  });
});

describe('useHoldingsValuation — RealFi assets', () => {
  beforeEach(resetStore);

  it('counts USDrf and sUSDrf as verified before any market source lists them', () => {
    const { usdr, susdr } = REALFI_ASSETS.mainnet;
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet' };
    walletStore.tokens = {
      [usdr]: { unit: usdr, name: 'USDrf', quantity: '1000000' },
      [susdr]: { unit: susdr, name: 'sUSDrf', quantity: '1000000' },
      [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Unlisted', quantity: '5' },
    };

    const rows = useHoldingsValuation().holdings.value;

    expect(rows.find(r => r.unit === usdr)?.verified).toBe(true);
    expect(rows.find(r => r.unit === susdr)?.verified).toBe(true);
    // The allowlist is exactly these assets — an unlisted token stays unverified.
    expect(rows.find(r => r.unit === SPENDABLE_UNIT)?.verified).toBe(false);
  });
});

describe('useHoldingsValuation — a token being wound down (issue 1780)', () => {
  beforeEach(resetStore);

  it('carries the market row\'s sunset onto the holding, so the row shows the badge', () => {
    const sunset = { sunsetAt: '2026-12-31T23:59:00Z', notice: 'COTI is winding down DJED.', url: 'https://djed.xyz/', woundDown: false };
    market.tokens = [{ unit: SPENDABLE_UNIT, ticker: 'DJED', sunset }];
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'DJED', quantity: '5' } };

    const row = useHoldingsValuation().holdings.value.find(r => r.unit === SPENDABLE_UNIT);
    expect(row?.sunset).toEqual(sunset);
  });

  it('leaves it null for a token with no wind-down', () => {
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Other', quantity: '5' } };
    expect(useHoldingsValuation().holdings.value.find(r => r.unit === SPENDABLE_UNIT)?.sunset).toBeNull();
  });
});

describe('useHoldingsValuation — market figures the feed may not know', () => {
  beforeEach(resetStore);
  const holding = () => useHoldingsValuation().holdings.value.find(r => r.unit === SPENDABLE_UNIT);

  it('keeps an unknown 1h/7d/30d change unknown instead of reading it as 0 %', () => {
    market.tokens = [{ unit: SPENDABLE_UNIT, ticker: 'TOK', change1h: null, change24h: 1.5, change7d: null, change30d: null }];
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'TOK', quantity: '5' } };
    expect(holding()).toMatchObject({ change1h: null, change24h: 1.5, change7d: null, change30d: null });
  });

  it('carries a known change, a real zero included', () => {
    market.tokens = [{ unit: SPENDABLE_UNIT, ticker: 'TOK', change1h: 0, change24h: 0, change7d: -3.2, change30d: 12 }];
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'TOK', quantity: '5' } };
    expect(holding()).toMatchObject({ change1h: 0, change7d: -3.2, change30d: 12 });
  });

  it('has no change at all for a token the market does not list', () => {
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Other', quantity: '5' } };
    expect(holding()).toMatchObject({ change1h: null, change24h: 0, change7d: null, change30d: null });
  });

  it('reports the policy lock only where the feed knew it', () => {
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'TOK', quantity: '5' } };
    market.tokens = [{ unit: SPENDABLE_UNIT, ticker: 'TOK', policyLocked: false, policyLockKnown: true }];
    expect(holding()).toMatchObject({ policyLocked: false, policyLockKnown: true });
    market.tokens = [{ unit: SPENDABLE_UNIT, ticker: 'TOK', policyLocked: false, policyLockKnown: false }];
    expect(holding()?.policyLockKnown).toBe(false);
    market.tokens = [];
    expect(holding()?.policyLockKnown).toBe(false);
  });
});

// Tokens staked in an allowlisted dApp (FluidTokens) are the user's but sit at the dApp's script:
// the holding shows available + staked, priced as the token, with the parts kept apart so
// Send and max read only the available quantity. Staked ADA gets its own row, like the locked
// CIP-113 and listed ADA rows.
describe('useHoldingsValuation — dApp-staked holdings', () => {
  beforeEach(resetStore);

  const FLDT = '577f0b1342f8f8f4aed3388b80a8535812950c7a892495c0ecdf0f1e0014df10464c4454';
  const fldtMarket = () => { market.tokens = [{ unit: FLDT, ticker: 'FLDT', name: 'FLDT', price: 0.021627, decimals: 6 }]; };
  const staked = (units: Record<string, string>, lovelace = '0') => {
    walletStore.dappStaked = { 'fluidtokens-staking': { dappName: 'FluidTokens', lovelace, units } };
  };

  it('folds the staked quantity into the one spendable row', () => {
    fldtMarket();
    walletStore.tokens = { [FLDT]: { unit: FLDT, name: 'FLDT', quantity: '1190256298', policy_id: FLDT.slice(0, 56) } };
    staked({ [FLDT]: '2083786213' });

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === FLDT);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.balance).toBeCloseTo(3274.042511, 6);
    expect(row.availableBalance).toBeCloseTo(1190.256298, 6);
    expect(row.stakedInDapps).toHaveLength(1);
    expect(row.stakedInDapps![0].dappName).toBe('FluidTokens');
    expect(row.stakedInDapps![0].balance).toBeCloseTo(2083.786213, 6);
    expect(row.stakedInDapps![0].value).toBeCloseTo(2083.786213 * 0.021627, 6);
    expect(row.value).toBeCloseTo(3274.042511 * 0.021627, 6);
    expect(row.rowKey).toBe(FLDT);
  });

  // Two allowlisted deployments of one dApp: one part, summed, so the row names the dApp once.
  it('merges two deployments of the same dApp into one staked part', () => {
    fldtMarket();
    walletStore.tokens = { [FLDT]: { unit: FLDT, name: 'FLDT', quantity: '1190256298', policy_id: FLDT.slice(0, 56) } };
    walletStore.dappStaked = {
      'fluidtokens-staking': { dappName: 'FluidTokens', lovelace: '0', units: { [FLDT]: '2000000000' } },
      'fluidtokens-staking-v2': { dappName: 'FluidTokens', lovelace: '0', units: { [FLDT]: '83786213' } },
    };

    const row = useHoldingsValuation().holdings.value.find(r => r.unit === FLDT)!;
    expect(row.stakedInDapps).toHaveLength(1);
    expect(row.stakedInDapps![0].dappName).toBe('FluidTokens');
    expect(row.stakedInDapps![0].balance).toBeCloseTo(2083.786213, 6);
    expect(row.stakedInDapps![0].value).toBeCloseTo(2083.786213 * 0.021627, 6);
    expect(row.balance).toBeCloseTo(3274.042511, 6);
  });

  it('gives a unit held only staked a row with nothing available', () => {
    fldtMarket();
    staked({ [FLDT]: '2083786213' });

    const row = useHoldingsValuation().holdings.value.find(r => r.unit === FLDT);
    expect(row, 'staked-only unit produced no row').toBeDefined();
    expect(row!.availableBalance).toBe(0);
    expect(row!.balance).toBeCloseTo(2083.786213, 6);
    expect(row!.decimals).toBe(6);
  });

  it('names a staked-only unit from its asset name when no market source knows it', () => {
    staked({ [FLDT]: '2083786213' });
    const row = useHoldingsValuation().holdings.value.find(r => r.unit === FLDT);
    expect(row!.ticker).toBe('FLDT');
  });

  /** The wallet's spendable ADA, as walletBg records it in walletStore.tokens. */
  const spendableAda = (lovelace: string) => {
    walletStore.tokens = {
      ...walletStore.tokens,
      lovelace: { unit: 'lovelace', name: 'Cardano', quantity: lovelace, policy_id: '', metadata: { name: 'Cardano', ticker: 'ADA', decimals: 6 } },
    };
  };

  it('folds the staked ADA into the one spendable ADA row, counted once in the totals', () => {
    fldtMarket();
    spendableAda('10000000');
    staked({ [FLDT]: '2083786213' }, '2611860');

    const { holdings, totals } = useHoldingsValuation();
    const rows = holdings.value.filter(r => r.unit === 'lovelace');
    expect(rows).toHaveLength(1);
    const ada = rows[0];
    expect(ada.rowKey).toBe('lovelace');
    expect(ada.balance).toBeCloseTo(12.61186, 6);
    expect(ada.availableBalance).toBeCloseTo(10, 6);
    expect(ada.price).toBe(0.4);
    expect(ada.ticker).toBe('ADA');
    expect(ada.stakedInDapps).toHaveLength(1);
    expect(ada.stakedInDapps![0].dappName).toBe('FluidTokens');
    expect(ada.stakedInDapps![0].balance).toBeCloseTo(2.61186, 6);
    expect(ada.stakedInDapps![0].value).toBeCloseTo(2.61186 * 0.4, 6);
    expect(ada.value).toBeCloseTo(12.61186 * 0.4, 6);
    expect(totals.value.usd).toBeCloseTo(12.61186 * 0.4 + 2083.786213 * 0.021627, 6);
  });

  it('sums the staked ADA of two deployments of one dApp into one part', () => {
    spendableAda('10000000');
    walletStore.dappStaked = {
      'fluidtokens-staking': { dappName: 'FluidTokens', lovelace: '2000000', units: {} },
      'fluidtokens-staking-v2': { dappName: 'FluidTokens', lovelace: '611860', units: {} },
    };

    const { holdings, totals } = useHoldingsValuation();
    const ada = holdings.value.filter(r => r.unit === 'lovelace');
    expect(ada).toHaveLength(1);
    expect(ada[0].stakedInDapps).toHaveLength(1);
    expect(ada[0].stakedInDapps![0].balance).toBeCloseTo(2.61186, 6);
    expect(ada[0].balance).toBeCloseTo(12.61186, 6);
    expect(totals.value.usd).toBeCloseTo(12.61186 * 0.4, 6);
  });

  it('gives each dApp its own part of the ADA row, beside the locked ADA row', () => {
    spendableAda('10000000');
    walletStore.dappStaked = {
      'fluidtokens-staking': { dappName: 'FluidTokens', lovelace: '2611860', units: {} },
      'other-staking': { dappName: 'Other', lovelace: '1500000', units: {} },
    };
    walletStore.programmableLockedLovelace = '1000000';

    const { holdings, totals } = useHoldingsValuation();
    const ada = holdings.value.find(r => r.rowKey === 'lovelace')!;
    expect(ada.stakedInDapps!.map(p => p.dappName)).toEqual(['FluidTokens', 'Other']);
    expect(ada.stakedInDapps!.map(p => p.balance)).toEqual([2.61186, 1.5]);
    expect(ada.availableBalance).toBe(10);
    // The CIP-113 locked ADA stays its own row; nothing staked joins it.
    const locked = holdings.value.find(r => r.rowKey === 'lovelace#locked')!;
    expect(locked.balance).toBe(1);
    expect(locked.stakedInDapps).toBeUndefined();
    expect(totals.value.usd).toBeCloseTo((10 + 2.61186 + 1.5 + 1) * 0.4, 6);

    // PortfolioPage dedupes holdings by tokenRowKey(unit, isProgrammable, isListed): every row must
    // survive it.
    const keys = holdings.value.map(r => tokenRowKey(r.unit, r.isProgrammable, r.isListed));
    expect(new Set(keys).size).toBe(holdings.value.length);
    expect(keys.every((key, i) => key === holdings.value[i].rowKey)).toBe(true);
  });

  it('makes a staked-only ADA row when nothing of the ADA is spendable', () => {
    staked({}, '2611860');

    const { holdings, totals } = useHoldingsValuation();
    const ada = holdings.value.filter(r => r.unit === 'lovelace');
    expect(ada).toHaveLength(1);
    expect(ada[0].rowKey).toBe('lovelace');
    expect(ada[0].availableBalance).toBe(0);
    expect(ada[0].balance).toBeCloseTo(2.61186, 6);
    expect(ada[0].ticker).toBe('ADA');
    expect(ada[0].decimals).toBe(6);
    expect(totals.value.usd).toBeCloseTo(2.61186 * 0.4, 6);
  });

  it('keeps a CIP-113 row of the same unit as its own row', () => {
    fldtMarket();
    walletStore.programmableTokens = { [FLDT]: { unit: FLDT, name: 'FLDT', quantity: '5000000' } };
    staked({ [FLDT]: '2083786213' });

    const rows = useHoldingsValuation().holdings.value.filter(r => r.unit === FLDT);
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.isProgrammable)!.balance).toBe(5);
    expect(rows.find(r => r.isProgrammable)!.stakedInDapps).toBeUndefined();
    expect(rows.find(r => !r.isProgrammable)!.availableBalance).toBe(0);
  });

  it('leaves the rows exactly as before when nothing is staked', () => {
    fldtMarket();
    walletStore.tokens = {
      [FLDT]: { unit: FLDT, name: 'FLDT', quantity: '1190256298', policy_id: FLDT.slice(0, 56) },
      [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'Plain', quantity: '5' },
    };
    walletStore.programmableTokens = { [PROGRAMMABLE_UNIT]: { unit: PROGRAMMABLE_UNIT, name: 'Test123', quantity: '10' } };
    walletStore.programmableLockedLovelace = '2500000';
    walletStore.dappStaked = {};

    const { holdings, totals } = useHoldingsValuation();
    expect(holdings.value).toMatchSnapshot();
    expect(totals.value).toMatchSnapshot();
  });

  it('ignores a malformed staked quantity', () => {
    fldtMarket();
    walletStore.tokens = { [FLDT]: { unit: FLDT, name: 'FLDT', quantity: '1190256298', policy_id: FLDT.slice(0, 56) } };
    staked({ [FLDT]: 'not-a-number' }, 'nope');

    const rows = useHoldingsValuation().holdings.value;
    expect(rows.find(r => r.unit === 'lovelace')).toBeUndefined();
    const row = rows.find(r => r.unit === FLDT)!;
    expect(row.balance).toBeCloseTo(1190.256298, 6);
    expect(row.stakedInDapps).toBeUndefined();
  });
});

// Until the token price list arrives the holdings had no price, so the portfolio value was the
// ADA balance alone. The wallet's own units now carry their last-known prices until it arrives.
describe('useHoldingsValuation — last-known prices while the price list loads', () => {
  const STAKE = 'stake1uxlastknown';
  beforeEach(() => {
    resetStore();
    localStorage.clear();
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', stakeAddress: STAKE };
    walletStore.tokens = { [SPENDABLE_UNIT]: { unit: SPENDABLE_UNIT, name: 'TOK', quantity: '100' } };
    writeLastKnown('heldPrices', STAKE, [
      { unit: SPENDABLE_UNIT, ticker: 'TOK', price: 2, priceAda: 4 },
      { unit: 'lovelace', price: 0.5, priceAda: 1, isNative: true },
    ]);
  });

  it('values the holdings at their last-known prices before the list loads', () => {
    const { holdings, totals } = useHoldingsValuation();
    expect(holdings.value.find(r => r.unit === SPENDABLE_UNIT)?.value).toBe(200);
    expect(totals.value.ada).toBe(400);
  });

  it('uses the loaded list once it has token rows', () => {
    market.tokens = [
      { unit: 'lovelace', price: 0.5, priceAda: 1, isNative: true },
      { unit: SPENDABLE_UNIT, ticker: 'TOK', price: 3, priceAda: 6 },
    ];
    expect(useHoldingsValuation().holdings.value.find(r => r.unit === SPENDABLE_UNIT)?.value).toBe(300);
  });

  it('never uses another wallet\'s prices', () => {
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', stakeAddress: 'stake1uxother' };
    expect(useHoldingsValuation().holdings.value.find(r => r.unit === SPENDABLE_UNIT)?.value).toBe(0);
  });
});
