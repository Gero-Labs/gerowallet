import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

// No market logos here: these tests are about rows, not images (the logo lookup imports market data).
vi.mock('@/modules/market/composables/useMarketData', () => ({ getTokenByUnit: () => undefined }));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({
  transactions: [], loggedWallet: { chain: 'Cardano', network: 'Preprod' }, keys: {}, contacts: {}, config: {},
}) }));
vi.mock('@/stores/priceStore', () => ({ priceStore: Vue.reactive({ adaUsd: null }) }));
vi.mock('@/stores/stakingStore', () => ({ default: { loadPoolById: vi.fn().mockResolvedValue(null), state: {} } }));
vi.mock('@/api/blockchain-api', () => ({ default: { getPoolById: vi.fn(), getDRepById: vi.fn() } }));
vi.mock('@/db', () => ({ getBlockchainDb: vi.fn() }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key) }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({ useCurrencyConverter: () => ({ convertFiat: (n: number) => n, getCurrencySymbol: () => '$' }) }));
vi.mock('@/shared/composables/useCnightDustRegistration', () => ({ DUST_MAPPING_VALIDATOR: {} }));
vi.mock('@/shared/dialogs/ReportDialog.vue', () => ({ default: { template: '<div />' } }));

import TransactionDetails from './TransactionDetails.vue';
import { walletStore } from '@/stores/walletStore';
import { getBlockchainDb } from '@/db';
import stakingStoreActions from '@/stores/stakingStore';
import { Cardano } from '@cardano-sdk/core';

const pending = {
  id: 'tx-pending-then-confirmed', tx_hash: 'tx-pending-then-confirmed', pending: true,
  tx_timestamp: Math.floor(Date.now() / 1000) - 30, tx_size: 400,
  ada: -2_000_000, sentAmount: 2_000_000, receivedAmount: 0,
  assets: [], sentAssets: [], receivedAssets: [], utxo: null, body: { inputs: [], outputs: [], fee: 170000 },
};

describe('transaction details', () => {
  it('follows the confirmed record when the pending one the pane was opened with is replaced', async () => {
    walletStore.transactions = [pending];
    // The pane keeps the object that was clicked; the store replaces it on confirmation
    const wrapper = mount(TransactionDetails, { props: { transactionInfo: pending }, global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } } });
    try {
      expect(wrapper.find('.tx-status').text()).toContain('transactions.pending');

      walletStore.transactions = [{
        ...pending, pending: false, block_height: 4_100_000, block_hash: 'b'.repeat(64), epoch_no: 250,
        utxo: { inputs: [], outputs: [] },
      }];
      await nextTick();

      expect(wrapper.find('.tx-status').text()).toContain('transactions.confirmed');
      expect(wrapper.text()).toContain('4,100,000');
    } finally {
      wrapper.unmount();
    }
  });
});

describe('vote delegation title', () => {
  const voteDelegation = (dRep: Cardano.DelegateRepresentative) => ({
    id: 'tx-vote-delegation', tx_hash: 'tx-vote-delegation', pending: false, block_height: 1,
    tx_timestamp: Math.floor(Date.now() / 1000) - 60, ada: -180_000, assets: [], sentAssets: [], receivedAssets: [], utxo: null,
    body: {
      inputs: [], outputs: [], fee: 180000,
      certificates: [{
        __typename: Cardano.CertificateType.VoteDelegation,
        stakeCredential: { type: Cardano.CredentialType.KeyHash, hash: 'a'.repeat(56) },
        dRep,
      }],
    },
  });
  const mountTx = (tx: ReturnType<typeof voteDelegation>) => {
    walletStore.transactions = [tx];
    return mount(TransactionDetails, { props: { transactionInfo: tx }, global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } } });
  };

  it('names the DRep the stake now follows, by its given name once resolved', async () => {
    vi.mocked(getBlockchainDb).mockResolvedValue({
      dreps: { get: vi.fn().mockResolvedValue({ metadata: { meta_json: { body: { givenName: 'Alice DRep' } } } }) },
    } as never);
    const wrapper = mountTx(voteDelegation({ type: Cardano.CredentialType.KeyHash, hash: 'b'.repeat(56) } as Cardano.DelegateRepresentative));
    try {
      await vi.waitFor(() => expect(wrapper.find('.tx-hero__title').text()).toContain('Alice DRep'));
      expect(wrapper.find('.tx-hero__title').text()).toContain('transactions.delegatingVotesTo');
    } finally {
      wrapper.unmount();
    }
  });

  it('names both the pool and the DRep of a delegation that moves the stake and the vote', async () => {
    vi.mocked(getBlockchainDb).mockResolvedValue({
      dreps: { get: vi.fn().mockResolvedValue({ metadata: { meta_json: { body: { givenName: 'Alice DRep' } } } }) },
    } as never);
    let resolvePool!: (pool: { ticker: string }) => void;
    vi.mocked(stakingStoreActions.loadPoolById).mockReturnValueOnce(new Promise(resolve => { resolvePool = resolve; }) as never);
    const tx = voteDelegation({ type: Cardano.CredentialType.KeyHash, hash: 'b'.repeat(56) } as Cardano.DelegateRepresentative);
    Object.assign(tx.body.certificates[0], { __typename: Cardano.CertificateType.StakeVoteDelegation, poolId: 'pool1gero' });
    const wrapper = mountTx(tx);
    try {
      await nextTick();
      // Naming only the DRep while the pool loads would hide that the stake moved too.
      expect(wrapper.find('.tx-hero__title').text()).toBe('gerovault.ledger.sign.cert.stakeVoteDelegate');
      resolvePool({ ticker: 'GERO' });
      await vi.waitFor(() => expect(wrapper.find('.tx-hero__title').text())
        .toBe('transactions.delegatingTo {"pool":"GERO"}, transactions.delegatingVotesTo {"drep":"Alice DRep"}'));
    } finally {
      wrapper.unmount();
    }
  });

  it('shows the DRep id until a name resolves', async () => {
    vi.mocked(getBlockchainDb).mockResolvedValue({ dreps: { get: vi.fn().mockResolvedValue(null) } } as never);
    const wrapper = mountTx(voteDelegation({ type: Cardano.CredentialType.KeyHash, hash: 'c'.repeat(56) } as Cardano.DelegateRepresentative));
    try {
      await nextTick();
      expect(wrapper.find('.tx-hero__title').text()).toMatch(/transactions\.delegatingVotesTo \{"drep":"drep1.+\.\.\..+"\}/);
    } finally {
      wrapper.unmount();
    }
  });

  it('names No Confidence as the certificate section does', async () => {
    const wrapper = mountTx(voteDelegation({ __typename: 'AlwaysNoConfidence' } as Cardano.DelegateRepresentative));
    try {
      await nextTick();
      expect(wrapper.find('.tx-hero__title').text()).toContain('governance.alwaysNoConfidence');
    } finally {
      wrapper.unmount();
    }
  });

  it('names a predefined option instead of an id', async () => {
    const wrapper = mountTx(voteDelegation({ __typename: 'AlwaysAbstain' } as Cardano.DelegateRepresentative));
    try {
      await nextTick();
      expect(wrapper.find('.tx-hero__title').text()).toContain('governance.alwaysAbstain');
    } finally {
      wrapper.unmount();
    }
  });
});
