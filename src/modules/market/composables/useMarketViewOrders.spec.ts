// The Orders view: the logged wallet's DEX orders, open ones first, then the recent closed ones,
// newest first. The proxy may ignore `status` and `page` until a backend follow-up lands, so the
// open read is filtered here and a page the server did not honour turns the pagination off.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';
import type { DexOrder } from '@/api/market-terminal-api';

const PKH = 'ab'.repeat(28);
const POLICY = 'cd'.repeat(28);
const SNEK = `${POLICY}534e454b`;

const getOwnerOrders = vi.hoisted(() => vi.fn());
vi.mock('@/api/market-terminal-api', () => ({ default: { getOwnerOrders } }));
vi.mock('@/shared/utils/resolver', () => ({ resolvePaymentKeyHash: () => ({ toString: () => PKH }) }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1base' }, config: {} }) };
});
vi.mock('@/modules/market/composables/useMarketData', async () => {
  const { ref } = await import('vue');
  return { marketTokensRef: ref([]) };
});
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (v: number) => v, getCurrencySymbol: () => '$' }),
}));

import { walletStore } from '@/stores/walletStore';
import {
  mergeOrders, orderPriceAda, orderTokenUnit, pageHonoured, sortOrders, useMarketViewOrders,
} from './useMarketViewOrders';
import { labelOfUnit } from './useMarketViewTokens';

function order(extra: Partial<DexOrder>): DexOrder {
  return {
    txHash: 'aa'.repeat(32), outputIndex: 0, dex: 'MINSWAP_V2', orderType: 'BUY', status: 'FILLED',
    executionType: 'LIMIT', offerPolicyId: '', offerAssetName: '', offerAmount: 10_000_000,
    requestPolicyId: POLICY, requestAssetName: '534e454b', requestAmount: 2_000, price: null,
    ownerPkh: null, destinationPaymentPkh: null, ownerAddress: null, ownerStakeAddress: null,
    contractAddress: null, slot: 1, blockNumber: 1, blockTime: 1_000, spentTxHash: null, spentSlot: null,
    spentBlockTime: null, aggregator: null, closedBy: null, cancellable: false,
    ...extra,
  };
}
const page = (orders: DexOrder[], pageNo = 0, totalPages = 1) =>
  ({ state: 'ready' as const, data: { orders, page: pageNo, size: 25, totalElements: orders.length, totalPages } });

describe('ordering', () => {
  it('puts open orders first, then newest first inside each group', () => {
    const rows = sortOrders([
      order({ txHash: 'old-filled', blockTime: 100 }),
      order({ txHash: 'old-open', status: 'OPEN', blockTime: 50 }),
      order({ txHash: 'new-cancelled', status: 'CANCELLED', blockTime: 300 }),
      order({ txHash: 'new-open', status: 'OPEN', blockTime: 200 }),
    ]);
    expect(rows.map(o => o.txHash)).toEqual(['new-open', 'old-open', 'new-cancelled', 'old-filled']);
  });

  it('keeps only OPEN rows from the open read (a proxy that ignores status sends everything)', () => {
    const rows = mergeOrders(
      [order({ txHash: 'o1', status: 'OPEN', blockTime: 5 }), order({ txHash: 'f1', status: 'FILLED', blockTime: 9 })],
      [order({ txHash: 'f1', status: 'FILLED', blockTime: 9 })],
    );
    expect(rows.map(o => o.txHash)).toEqual(['o1', 'f1']);
  });

  it('lifts an open order found in the history page into the open section, once', () => {
    const open = order({ txHash: 'o1', status: 'OPEN', blockTime: 1 });
    const rows = mergeOrders([open], [order({ txHash: 'c1', status: 'CANCELLED', blockTime: 9 }), open, order({ txHash: 'o2', status: 'OPEN', blockTime: 2 })]);
    expect(rows.map(o => o.txHash)).toEqual(['o2', 'o1', 'c1']);
  });

  it('knows when the server answered another page than the one asked', () => {
    expect(pageHonoured(2, { page: 2 })).toBe(true);
    expect(pageHonoured(2, { page: 0 })).toBe(false);
  });
});

describe('token side and price', () => {
  const lookup = (unit: string) => (unit === SNEK ? { unit, ticker: 'SNEK', name: 'Snek', img: '', decimals: 0 } as never : undefined);

  it('opens the token that is not ADA, whichever side it is on', () => {
    expect(orderTokenUnit(order({}))).toBe(SNEK);
    expect(orderTokenUnit(order({
      orderType: 'SELL', offerPolicyId: POLICY, offerAssetName: '534e454b', requestPolicyId: '', requestAssetName: '',
    }))).toBe(SNEK);
  });

  it('works the price out from the amounts: ADA per whole token', () => {
    const o = order({});
    expect(orderPriceAda(o, labelOfUnit('lovelace', lookup), labelOfUnit(SNEK, lookup))).toBeCloseTo(0.005);
  });

  it('has no price when the token decimals are unknown or neither side is ADA', () => {
    const unknown = (u: string) => labelOfUnit(u, () => undefined);
    expect(orderPriceAda(order({}), unknown('lovelace'), unknown(SNEK))).toBeNull();
    expect(orderPriceAda(order({ offerPolicyId: POLICY }), labelOfUnit(SNEK, lookup), labelOfUnit(SNEK, lookup))).toBeNull();
  });
});

describe('useMarketViewOrders', () => {
  beforeEach(() => {
    getOwnerOrders.mockReset();
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1base' } as never;
  });

  const run = () => effectScope().run(() => useMarketViewOrders())!;

  it('reads with the owner key hash: the open orders in one page and one page of history', async () => {
    getOwnerOrders.mockResolvedValue(page([]));
    run();
    await vi.waitFor(() => expect(getOwnerOrders).toHaveBeenCalledTimes(2));
    expect(getOwnerOrders).toHaveBeenCalledWith(PKH, { status: 'OPEN', page: 0, size: 100 });
    expect(getOwnerOrders).toHaveBeenCalledWith(PKH, { page: 0, size: 25 });
  });

  it('turns the pagination off when the server ignores page', async () => {
    getOwnerOrders.mockResolvedValue(page([order({})], 0, 4));
    const view = run();
    await vi.waitFor(() => expect(view.loading.value).toBe(false));
    expect(view.totalPages.value).toBe(4);
    await view.load(2);
    expect(view.totalPages.value).toBe(1);
    expect(view.page.value).toBe(0);
  });

  it('hides the view on unavailable and shows an error on a failure', async () => {
    getOwnerOrders.mockResolvedValue({ state: 'unavailable', status: 404 });
    const view = run();
    await vi.waitFor(() => expect(view.unavailable.value).toBe(true));
    expect(view.failed.value).toBe(false);

    getOwnerOrders.mockReset().mockRejectedValue(new Error('500'));
    const failing = run();
    await vi.waitFor(() => expect(failing.failed.value).toBe(true));
  });

  it('asks nothing for a wallet off Cardano mainnet', async () => {
    walletStore.loggedWallet = { chain: 'Cardano', network: 'Preprod', baseAddress: 'addr_test1' } as never;
    run();
    await nextTick();
    expect(getOwnerOrders).not.toHaveBeenCalled();
  });
});
