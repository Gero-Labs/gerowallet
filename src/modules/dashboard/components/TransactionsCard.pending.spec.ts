import { mockGlobalProperties } from '@test/helpers/globalProperties';
// No market logos here: these tests are about rows, not images (the logo lookup imports market data).
vi.mock('@/modules/market/composables/useMarketData', () => ({ getTokenByUnit: () => undefined }));
vi.mock('vue-router', () => ({ useRoute: () => ({ path: '/transactions', query: {} }), useRouter: () => ({ push: vi.fn() }) }));
import * as Vue from 'vue';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';

vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  transactions: [], loggedWallet: { chain: 'Cardano', network: 'Preprod' }, keys: {}, contacts: {}, config: {},
}) }));
vi.mock('@/stores/networkStore', () => ({ networkStore: Vue.reactive({ assets: {} }) }));
vi.mock('@/stores/loading', () => ({ loadingState: Vue.reactive({ loadingTxs: false }) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ adaUsd: null }) }));
vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: vi.fn() } }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string, params?: { pool?: string }) => params?.pool ? `${key}:${params.pool}` : key }) }));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }) }));
vi.mock('@/shared/composables/useCnightDustRegistration', () => ({ DUST_MAPPING_VALIDATOR: '' }));
vi.mock('@/modules/dashboard/dialogs/TransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/dialogs/BitcoinTransactionDetailsDialog.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/modules/dashboard/components/StackedTokens.vue', () => ({ default: { template: '<div />' } }));

import TransactionsCard from './TransactionsCard.vue';
import RecentTransactionsCard from './RecentTransactionsCard.vue';
import { walletStore } from '@/stores/walletStore';
import staking from '@/stores/stakingStore';
import blockchainApi from '@/api/blockchain-api';

function mountHistory(isFullList = false) {
  return mount(TransactionsCard, { props: { isFullList }, global: { config: { globalProperties: mockGlobalProperties({ $route: { path: '/transactions' }, $t: (key: string, params?: { pool?: string }) => params?.pool ? `${key}:${params.pool}` : key }) }, stubs: {
        'v-data-table': { props: ['items'], template: '<div><div v-for="item in items" :key="item.id" :data-id="item.id"><slot name="item.tx_timestamp" :item="item" /></div></div>' },
        'v-tooltip': { template: '<span><slot name="activator" :on="{}" :attrs="{}" /></span>' },
        'v-menu': true, 'v-select': true, 'v-text-field': true, 'v-pagination': true,
      } } });
}

describe('pending history rows', () => {
  it('shows a submitted transaction while pool metadata for an older row is still loading', async () => {
    let release!: (pool: { ticker: string }) => void;
    const metadata = new Promise<{ ticker: string }>(resolve => { release = resolve; });
    vi.mocked(blockchainApi.getPoolById).mockReturnValue(metadata);
    const base = { tx_timestamp: Math.floor(Date.now() / 1000), ada: -200000, sentAmount: 200000, receivedAmount: 0,
      assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] }, body: { inputs: [], outputs: [] },
    };
    walletStore.transactions = [{ ...base, id: 'older-delegation', pending: false, body: {
      ...base.body, certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, poolId: 'pool-test' }],
    } }];
    const wrapper = mountHistory();
    try {
      await vi.waitFor(() => expect(blockchainApi.getPoolById).toHaveBeenCalled());
      walletStore.transactions = [...walletStore.transactions, { ...base, id: 'new-send', pending: true, tx_timestamp: base.tx_timestamp + 1 }];
      await nextTick();
      expect(wrapper.find('[data-id="new-send"]').exists()).toBe(true);
      expect(wrapper.find('[data-id="new-send"] .pending-indicator').exists()).toBe(true);
      walletStore.transactions = walletStore.transactions.map(tx => ({ ...tx, pending: false }));
      await nextTick();
      expect(wrapper.find('[data-id="new-send"] .pending-indicator').exists()).toBe(false);
      release({ ticker: 'POOL' });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(wrapper.find('[data-id="older-delegation"]').text()).toContain('transactions.delegatingTo');
      expect(wrapper.find('[data-id="new-send"]').exists()).toBe(true);
      expect(wrapper.find('[data-id="new-send"] .pending-indicator').exists()).toBe(false);
    } finally {
      release({ ticker: 'POOL' });
      wrapper.unmount();
    }
  });
});


describe('recent pending rows', () => {
  it('shows a new row and a pending indicator, then clears the indicator on confirmation', async () => {
    walletStore.transactions = [];
    const wrapper = mount(RecentTransactionsCard, { global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string, params?: { pool?: string }) => params?.pool ? `${key}:${params.pool}` : key }) }, stubs: { 'router-link': true, 'v-progress-circular': { template: '<span role="progressbar" v-bind="$attrs" />' } } } });
    try {
      walletStore.transactions = [{ id: 'new-send', pending: true, tx_timestamp: Math.floor(Date.now() / 1000),
        ada: -200000, sentAmount: 200000, receivedAmount: 0, assets: [],
      }];
      await nextTick();
      expect(wrapper.findAll('.recent-tx-row')).toHaveLength(1);
      expect(wrapper.find('[role="progressbar"]').attributes('aria-label')).toBe('dashboard.transactionPendingConfirmation');
      walletStore.transactions = walletStore.transactions.map(tx => ({ ...tx, pending: false }));
      await nextTick();
      expect(wrapper.findAll('.recent-tx-row')).toHaveLength(1);
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });
});


describe('transaction history CSV', () => {
  const approved = {
    id: 'approved', pending: false, tx_timestamp: 1700000000, ada: -1250000, sentAmount: 1250000, receivedAmount: 0,
    assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] }, body: { inputs: [], outputs: [] },
  };

  async function exportedHistory() {
    let file!: Blob;
    const view = mountHistory();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    vi.stubGlobal('URL', { createObjectURL: (blob: Blob) => { file = blob; return 'blob:history'; }, revokeObjectURL: vi.fn() });
    try {
      (view.vm as unknown as { exportToCsv: () => void }).exportToCsv();
      expect(click).toHaveBeenCalledOnce();
      return await file.text();
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
      view.unmount();
    }
  }

  it('exports a public message in one quoted column and leaves the other row blank', async () => {
    walletStore.transactions = [
      { ...approved, auxiliaryData: { blob: { 674: { msg: ['=sum(1,2)', 'paid "today"'] } } } },
      { ...approved, id: 'ordinary', tx_timestamp: 1699999999 },
    ];
    const csv = await exportedHistory();
    expect(csv.split('\n')[0]).toBe('Date,Type,Amount (ADA),Transaction ID,Public message');
    expect(csv).toContain(",-1.250000,approved,\"'=sum(1,2)\npaid \"\"today\"\"\"");
    expect(csv).toMatch(/,-1\.250000,ordinary,$/);
  });

  it('removes CIP-20 byte wraps but preserves paragraphs, quotes and Unicode in one cell', async () => {
    const msg = ['CIP-20 Preprod QA 2013 · GeroWallet public message beyond the ', 'first 64 bytes 🧾', '', 'Test line two, "בדיקה"'];
    walletStore.transactions = [{ ...approved, auxiliaryData: { blob: { 674: { msg } } } }];
    expect(await exportedHistory()).toContain(',"CIP-20 Preprod QA 2013 · GeroWallet public message beyond the first 64 bytes 🧾\n\nTest line two, ""בדיקה"""');
  });

  it('keeps the four original columns for a history with no readable public messages', async () => {
    walletStore.transactions = [{ ...approved, auxiliaryData: { blob: { 674: { enc: '1', msg: ['ciphertext'] } } } }];
    const csv = await exportedHistory();
    expect(csv.split('\n')[0]).toBe('Date,Type,Amount (ADA),Transaction ID');
    expect(csv).not.toContain('ciphertext');
    expect(csv).toMatch(/,-1\.250000,approved$/);
  });
});

describe('pool lookup isolation', () => {
  it('returns each concurrent request own pool even when currentPool changes before callers resume', async () => {
    let resolveA!: (value: { ticker: string }) => void;
    let resolveB!: (value: { ticker: string }) => void;
    vi.mocked(blockchainApi.getPoolById)
      .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve; }));
    const wallet = { chain: 'Cardano', network: 'Preprod' };
    const resultA = staking.loadPoolById(wallet, 'pool-a');
    const resultB = staking.loadPoolById(wallet, 'pool-b');
    resolveA({ ticker: 'AAA' });
    resolveB({ ticker: 'BBB' });
    const [a, b] = await Promise.all([resultA, resultB]);
    expect(a).toEqual({ ticker: 'AAA' });
    expect(b).toEqual({ ticker: 'BBB' });
    expect(staking.state.currentPool).toEqual({ ticker: 'BBB' });
  });

  it.each(['missing', 'failed'])('returns null for a %s lookup instead of a previous pool', async (mode) => {
    staking.setCurrentPool({ ticker: 'PREVIOUS' });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      if (mode === 'missing') vi.mocked(blockchainApi.getPoolById).mockResolvedValueOnce(null);
      else vi.mocked(blockchainApi.getPoolById).mockRejectedValueOnce(new Error('offline'));
      expect(await staking.loadPoolById({ chain: 'Cardano', network: 'Preprod' }, 'new-pool')).toBeNull();
    } finally { errorLog.mockRestore(); }
  });
});


it('names the pool of a combined pool and vote delegation, and finds it under the delegation filter', async () => {
  vi.mocked(blockchainApi.getPoolById).mockResolvedValue({ ticker: 'GERO' } as never);
  const row = (id: string, certificates: unknown[]) => ({
    id, pending: true, tx_timestamp: Math.floor(Date.now() / 1000), ada: -200000, sentAmount: 200000, receivedAmount: 0,
    assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] },
    body: { inputs: [], outputs: [], certificates },
  });
  walletStore.transactions = [
    row('both', [{ __typename: Cardano.CertificateType.StakeVoteDelegation, poolId: 'pool-gero' }]),
    row('vote', [{ __typename: Cardano.CertificateType.VoteDelegation }]),
  ] as never;
  const wrapper = mountHistory();
  try {
    await vi.waitFor(() => expect(wrapper.find('[data-id="both"]').text()).toContain('transactions.delegatingTo:GERO'));
    (wrapper.vm as unknown as { filterTypes: string[] }).filterTypes = ['delegation'];
    await nextTick();
    expect(wrapper.findAll('[data-id]').map(r => r.attributes('data-id'))).toEqual(['both']);
  } finally {
    wrapper.unmount();
  }
});

it('keeps labels tied to their pool across overlapping history batches', async () => {
  const resolvers = new Map<string, (pool: { ticker: string }) => void>();
  const responses = new Map(['pool-a', 'pool-b'].map(id => [id,
    new Promise<{ ticker: string }>(resolve => resolvers.set(id, resolve)),
  ]));
  vi.mocked(blockchainApi.getPoolById).mockImplementation(id => responses.get(id)!);
  const delegation = (id: string, timestamp: number) => ({
    id, pending: true, tx_timestamp: timestamp, ada: -200000, sentAmount: 200000, receivedAmount: 0,
    assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] },
    body: { inputs: [], outputs: [], certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, poolId: id }] },
  });
  walletStore.transactions = [delegation('pool-a', Math.floor(Date.now() / 1000))];
  const wrapper = mountHistory();
  try {
    await vi.waitFor(() => expect(blockchainApi.getPoolById).toHaveBeenCalledWith('pool-a', 'Cardano', 'Preprod'));
    walletStore.transactions = [...walletStore.transactions, delegation('pool-b', Math.floor(Date.now() / 1000) + 1)];
    await nextTick();
    expect(blockchainApi.getPoolById).toHaveBeenCalledWith('pool-b', 'Cardano', 'Preprod');
    // Settle both requests in the same turn: both store writes happen before
    // the waiting history callers resume. Reading currentPool here gives B twice.
    resolvers.get('pool-a')!({ ticker: 'AAA' });
    resolvers.get('pool-b')!({ ticker: 'BBB' });
    await vi.waitFor(() => {
      expect(wrapper.find('[data-id="pool-a"]').text()).toContain('transactions.delegatingTo:AAA');
      expect(wrapper.find('[data-id="pool-b"]').text()).toContain('transactions.delegatingTo:BBB');
    });
  } finally {
    for (const resolve of resolvers.values()) resolve({ ticker: 'cleanup' });
    wrapper.unmount();
  }
});


function historyRow(id: string, offset = 0) {
  return {
    id, tx_timestamp: Math.floor(Date.now() / 1000) - offset, pending: false,
    ada: -3_000_000, sentAmount: 3_000_000, receivedAmount: 0,
    assets: [], sentAssets: [], receivedAssets: [], utxo: { inputs: [], outputs: [] },
    body: { inputs: [], outputs: [] },
  };
}

describe('history refresh', () => {
  it('refreshes a confirmed row and reacts to late body data under the same ID', async () => {
    walletStore.transactions = [{ ...historyRow('same'), pending: true }];
    const view = mountHistory();
    try {
      await nextTick();
      await nextTick();
      const row = () => view.get('[data-id="same"]');
      expect(row().text()).toContain('transactions.sentFunds');
      walletStore.transactions = [{ ...historyRow('same'), sentAmount: 0, receivedAmount: 3_000_000 }];
      await nextTick();
      expect(row().find('.pending-indicator').exists()).toBe(false);
      expect(row().text()).toContain('transactions.receivedFunds');
      walletStore.transactions[0].body.certificates = [{ __typename: Cardano.CertificateType.VoteDelegation }];
      await nextTick();
      expect(row().text()).toContain('transactions.voteDelegation');
    } finally {
      view.unmount();
    }
  });

  it('does not attach a late pool ticker to a replacement under the same ID', async () => {
    let finish!: (value: { ticker: string }) => void;
    vi.mocked(blockchainApi.getPoolById).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const row = historyRow('replace');
    walletStore.transactions = [{ ...row, body: { ...row.body, certificates: [
      { __typename: Cardano.CertificateType.StakeDelegation, poolId: 'retired' },
    ] } }];
    const view = mountHistory();
    try {
      await vi.waitFor(() => expect(finish).toBeDefined());
      walletStore.transactions = [row];
      await nextTick();
      finish({ ticker: 'OLD' });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(view.get('[data-id="replace"]').text()).toContain('transactions.sentFunds');
      expect(view.text()).not.toContain('OLD');
    } finally {
      view.unmount();
    }
  });

  it('shares a pool lookup across rows and ignores a response from the previous wallet', async () => {
    const previous = walletStore.loggedWallet;
    const lookup = vi.mocked(blockchainApi.getPoolById);
    lookup.mockClear();
    let finish!: (value: { ticker: string }) => void;
    lookup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    lookup.mockResolvedValueOnce({ ticker: 'NEW' });
    walletStore.transactions = ['one', 'two'].map(id => ({
      ...historyRow(id),
      body: { inputs: [], outputs: [], certificates: [
        { __typename: Cardano.CertificateType.StakeDelegation, poolId: 'same-pool' },
      ] },
    }));
    const view = mountHistory();
    try {
      await nextTick();
      expect(lookup).toHaveBeenCalledTimes(1);
      walletStore.loggedWallet = { ...previous, id: 17, network: 'Mainnet' };
      await vi.waitFor(() => expect(view.text()).toContain('transactions.delegatingTo:NEW'));
      finish({ ticker: 'OLD' });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(view.text()).not.toContain('transactions.delegatingTo:OLD');
      expect(lookup).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      walletStore.loggedWallet = previous;
    }
  });

  it('keeps a scrolled batch on data replacement and resets once for a filter, sort or wallet change', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    const previous = walletStore.loggedWallet;
    const rows = Array.from({ length: 60 }, (_, i) => ({
      ...historyRow('row-' + i, i),
      ...(i % 2 === 0 ? { sentAmount: 0, receivedAmount: 3_000_000 } : {}),
    }));
    walletStore.transactions = rows;
    const view = mountHistory(true);
    const vm = view.vm as unknown as { filterTypes: string[]; sortDesc: boolean; loadMoreTransactions: () => void };
    try {
      await nextTick();
      await nextTick();
      const scroller = view.get('.tx-list__scroll').element;
      const setTop = vi.fn();
      Object.defineProperty(scroller, 'scrollTop', { get: () => 300, set: setTop, configurable: true });
      vm.loadMoreTransactions();
      await nextTick();
      expect(view.findAll('[data-id]')).toHaveLength(40);
      walletStore.transactions = rows.map(row => ({ ...row }));
      await nextTick();
      expect(view.findAll('[data-id]')).toHaveLength(40);
      expect(setTop).not.toHaveBeenCalled();
      vm.filterTypes = ['received'];
      await nextTick();
      expect(view.findAll('[data-id]')).toHaveLength(20);
      expect(setTop).toHaveBeenCalledExactlyOnceWith(0);
      vm.loadMoreTransactions();
      await nextTick();
      expect(view.findAll('[data-id]')).toHaveLength(30);
      vm.sortDesc = false;
      await nextTick();
      expect(view.find('[data-id]').attributes('data-id')).toBe('row-58');
      expect(setTop).toHaveBeenCalledTimes(2);
      vm.loadMoreTransactions();
      walletStore.loggedWallet = { ...previous, id: 21 };
      await nextTick();
      expect(view.findAll('[data-id]')).toHaveLength(20);
      expect(setTop).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
      walletStore.loggedWallet = previous;
      vi.unstubAllGlobals();
    }
  });

  it('does not traverse offscreen bodies on a sort of 2,000 transactions', async () => {
    let reads = 0;
    walletStore.transactions = Array.from({ length: 2000 }, (_, i) => {
      const row = historyRow('id-' + i, i);
      if (i === 1000) Object.defineProperty(row.body, 'extra', { enumerable: true, get() { ++reads; return 1; } });
      return row;
    });
    const view = mountHistory();
    try {
      await nextTick();
      const vm = view.vm as unknown as { sortDesc: boolean; currentPage: number };
      vm.sortDesc = false;
      await nextTick();
      expect(view.find('[data-id]').attributes('data-id')).toBe('id-1999');
      expect(reads).toBe(0);
      vm.currentPage = 2;
      await nextTick();
      expect(view.find('[data-id]').attributes('data-id')).toBe('id-1989');
    } finally {
      view.unmount();
    }
  });
});

// Block times can run ahead of the clock (Testnet4 by up to two hours), which put a payment just
// sent below ones that confirmed before it.
describe('order of pending payments', () => {
  const ids = (view: ReturnType<typeof mountHistory>) => view.findAll('[data-id]').map(row => row.attributes('data-id'));

  it('puts a pending payment first, or last when the oldest come first', async () => {
    walletStore.transactions = [historyRow('ahead', -5400), { ...historyRow('sent', 60), pending: true }, historyRow('old', 600)];
    const view = mountHistory(true);
    try {
      await nextTick();
      expect(ids(view)).toEqual(['sent', 'ahead', 'old']);
      (view.vm as unknown as { sortDesc: boolean }).sortDesc = false;
      await nextTick();
      expect(ids(view)).toEqual(['old', 'ahead', 'sent']);
    } finally {
      view.unmount();
    }
  });

  it('leaves a failed Cardano payment in its place', async () => {
    walletStore.transactions = [historyRow('new'), { ...historyRow('failed', 7200), pending: true }];
    const view = mountHistory(true);
    try {
      await nextTick();
      expect(ids(view)).toEqual(['new', 'failed']);
    } finally {
      view.unmount();
    }
  });

  it('gives a day that shows up twice two separate groups', async () => {
    const day = 86_400;
    walletStore.transactions = [historyRow('today'), historyRow('before', 3 * day), { ...historyRow('low-fee', 3 * day), type: 'send', pending: true }];
    const view = mountHistory(true);
    try {
      await nextTick();
      const groups = (view.vm as unknown as { groupedTransactions: { key: string }[] }).groupedTransactions;
      expect(groups).toHaveLength(3);
      expect(new Set(groups.map(group => group.key)).size).toBe(3);
      expect(ids(view)).toEqual(['low-fee', 'today', 'before']);
    } finally {
      view.unmount();
    }
  });
});
