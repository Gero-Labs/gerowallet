import { expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { ref } from 'vue';

const mocks = vi.hoisted(() => ({ scanTx: vi.fn() }));
vi.mock('@/api/cardano-shield-api', () => ({ default: { scanTx: mocks.scanTx } }));
vi.mock('@/shared/composables/useProvenApprovalUtxos', () => ({ useProvenApprovalUtxos: () => ({ ownUtxos: ref([]), misreported: ref(false) }) }));
vi.mock('@/shared/utils/txApprovalSummary', async (original) => ({
  ...await original<object>(),
  buildTxApprovalSummary: () => ({ outputs: [{ address: 'other', isOwn: false, assets: [] }, { address: 'own', isOwn: true, assets: [] }] }),
  toTransactionDetailsCardProps: () => ({ outputs: [], totals: {}, withdrawal: null }),
}));
vi.mock('@/shared/utils/approvalRisk', () => ({ approvalRisk: () => null, approvalRiskBadge: (_: unknown, badge: unknown) => badge }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import BatchTxReviewItem from './BatchTxReviewItem.vue';
import TransactionDetailsCard from './TransactionDetailsCard.vue';
import WalletStore from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';

it('tells Cardano Shield which outputs of each transaction are the wallet\'s own, and shows its reasons', async () => {
  mocks.scanTx.mockResolvedValue({ score: 'high', reasons: [{ code: 'drains_wallet', share: 95 }] });
  WalletStore.state.loggedWallet = { chain: Blockchain.CARDANO, network: Network.MAINNET, baseAddress: 'own' } as never;
  const view = shallowMount(BatchTxReviewItem, {
    props: { txCbor: 'a10080', tx: { body: {} }, index: 0, total: 2, chained: [], batchRecords: [], website: 'https://dapp.example', tokenInfo: (unit: string) => ({ name: unit, decimals: 0 }) } as never,
    global: { mocks: { $t: (key: string) => key } },
  });
  await flushPromises();
  expect(mocks.scanTx.mock.calls[0][0]).toMatchObject({ toAddress: 'other', ownOutputs: [1] });
  expect(view.getComponent(TransactionDetailsCard).props('riskReasons')).toEqual([{ key: 'signTx.reason.sendsShare', params: { share: 95 } }]);
});
