import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { DexOrder } from '@/api/market-terminal-api';

const mocks = vi.hoisted(() => ({
  getOwnerOrders: vi.fn(),
  resolvePaymentKeyHash: vi.fn(),
  wallet: { loggedWallet: null as Record<string, unknown> | null },
}));
vi.mock('@/api/market-terminal-api', () => ({ default: { getOwnerOrders: mocks.getOwnerOrders } }));
vi.mock('@/shared/utils/resolver', () => ({ resolvePaymentKeyHash: mocks.resolvePaymentKeyHash }));
vi.mock('@/stores/walletStore', () => ({ walletStore: mocks.wallet }));

import { mergeOrders, ordersForToken, ownerPaymentKeyHash, sortOrders, useTokenOrders } from './useTokenOrders';
import { resetTokenRouteAvailability } from './useTokenRouteAvailability';

const POLICY = 'b'.repeat(56);
const UNIT = POLICY + '4e';
const PKH = 'c'.repeat(56);

function order(overrides: Partial<DexOrder> = {}): DexOrder {
  return {
    txHash: 'd'.repeat(64), outputIndex: 0, dex: 'MINSWAP_V2', orderType: 'BUY', status: 'FILLED', executionType: 'LIMIT',
    offerPolicyId: '', offerAssetName: '', offerAmount: 10_000_000, requestPolicyId: POLICY, requestAssetName: '4e',
    requestAmount: 500, price: null, ownerPkh: PKH, destinationPaymentPkh: null, ownerAddress: null, ownerStakeAddress: null,
    contractAddress: null, slot: 1, blockNumber: 1, blockTime: 100, spentTxHash: null, spentSlot: null, spentBlockTime: null,
    aggregator: null, closedBy: null, cancellable: false,
    ...overrides,
  };
}
const page = (orders: DexOrder[]) => ({ state: 'ready', data: { orders, page: 0, size: 100, totalElements: orders.length, totalPages: 1 } });

beforeEach(() => {
  mocks.getOwnerOrders.mockReset();
  mocks.resolvePaymentKeyHash.mockReset().mockReturnValue({ toString: () => PKH });
  mocks.wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1qx' };
  resetTokenRouteAvailability();
});

describe('orders of one token', () => {
  it('keeps the orders that offer or request the token, and no other', () => {
    const buy = order({ txHash: '1' });
    const sell = order({ txHash: '2', orderType: 'SELL', offerPolicyId: POLICY, offerAssetName: '4e', requestPolicyId: '', requestAssetName: '' });
    const other = order({ txHash: '3', requestPolicyId: 'e'.repeat(56) });
    expect(ordersForToken([buy, sell, other], UNIT).map(o => o.txHash)).toEqual(['1', '2']);
  });

  it('lists open orders first, then the newest', () => {
    const sorted = sortOrders([
      order({ txHash: 'old-filled', blockTime: 10 }),
      order({ txHash: 'new-filled', blockTime: 30 }),
      order({ txHash: 'old-open', status: 'OPEN', blockTime: 5 }),
    ]);
    expect(sorted.map(o => o.txHash)).toEqual(['old-open', 'new-filled', 'old-filled']);
  });

  it('merges pages, each order once', () => {
    const a = order({ txHash: 'a' });
    expect(mergeOrders([a], [a, order({ txHash: 'a', outputIndex: 1 })])).toHaveLength(2);
  });
});

describe('owner key', () => {
  it('reads the payment key hash from the base address of a Cardano mainnet wallet only', () => {
    expect(ownerPaymentKeyHash()).toBe(PKH);
    expect(mocks.resolvePaymentKeyHash).toHaveBeenCalledWith('addr1qx');
    mocks.wallet.loggedWallet = { chain: 'Cardano', network: 'Preprod', baseAddress: 'addr_test1' };
    expect(ownerPaymentKeyHash()).toBeNull();
    mocks.wallet.loggedWallet = { chain: 'Bitcoin', network: 'Mainnet', baseAddress: 'bc1q' };
    expect(ownerPaymentKeyHash()).toBeNull();
    mocks.wallet.loggedWallet = { chain: 'Cardano', network: 'Mainnet', baseAddress: 'addr1qx' };
    mocks.resolvePaymentKeyHash.mockImplementation(() => { throw new Error('script address'); });
    expect(ownerPaymentKeyHash()).toBeNull();
  });
});

describe('useTokenOrders', () => {
  function host(unit = UNIT) {
    let state!: ReturnType<typeof useTokenOrders>;
    const wrapper = mount(defineComponent({
      setup() {
        state = useTokenOrders(ref(unit));
        return () => null;
      },
    }));
    return { wrapper, state: () => state };
  }

  it("shows the token's orders, open ones first, read from both the open and the recent page", async () => {
    mocks.getOwnerOrders.mockImplementation(async (_pkh: string, query: { status?: string }) => (query.status === 'OPEN'
      ? page([order({ txHash: 'open', status: 'OPEN', blockTime: 1 })])
      : page([order({ txHash: 'filled', blockTime: 50 }), order({ txHash: 'elsewhere', requestPolicyId: 'e'.repeat(56) })])));
    const { state } = host();
    await flushPromises();
    expect(state().tabVisible.value).toBe(true);
    expect(state().orders.value.map(o => o.txHash)).toEqual(['open', 'filled']);
    expect(mocks.getOwnerOrders).toHaveBeenCalledWith(PKH, { status: 'OPEN', size: 100 });
  });

  it('hides the tab while the route is unavailable, and for a wallet without such a key', async () => {
    mocks.getOwnerOrders.mockResolvedValue({ state: 'unavailable', status: 404 });
    const first = host();
    await flushPromises();
    expect(first.state().state.value).toBe('unavailable');
    expect(first.state().tabVisible.value).toBe(false);

    resetTokenRouteAvailability();
    mocks.getOwnerOrders.mockClear();
    mocks.wallet.loggedWallet = { chain: 'Midnight', network: 'Mainnet' };
    const second = host();
    await flushPromises();
    expect(second.state().state.value).toBe('noKey');
    expect(mocks.getOwnerOrders).not.toHaveBeenCalled();
  });
});
