import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';

const address = (byte: string) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
  type: Cardano.CredentialType.KeyHash,
  hash: Hash28ByteBase16(byte.repeat(28)),
}).toAddress().toBech32();
const OWN = address('11');
const OTHER = address('22');

vi.mock('@/stores/walletStore', () => ({ default: { state: { keys: null as unknown } } }));
// Each item stands in for the real review of one transaction and reports blocked or clear.
vi.mock('@/shared/components/BatchTxReviewItem.vue', () => ({ default: {
  name: 'BatchTxReviewItem',
  props: ['txCbor', 'tx', 'index', 'total', 'chained', 'batchRecords', 'website', 'tokenInfo', 'primaryColor'],
  emits: ['update:blocked'],
  template: '<div><button :data-testid="`clear-${index}`" @click="$emit(\'update:blocked\', false)">clear</button></div>',
} }));

import BatchTxReview from './BatchTxReview.vue';
import WalletStore from '@/stores/walletStore';

WalletStore.state.keys = { payment: [{ address: OWN, cred: '11'.repeat(28), path: "m/1852'/1815'/0'/0/0" }] } as never;

function txCbor(inputs: { txId: string; index: number }[], outputs: { address: string; coins: bigint }[]): string {
  return Serialization.Transaction.fromCore({
    id: undefined as never,
    body: {
      inputs: inputs.map((i) => ({ txId: Cardano.TransactionId(i.txId), index: i.index })),
      outputs: outputs.map((o) => ({ address: Cardano.PaymentAddress(o.address), value: { coins: o.coins } })),
      fee: 170000n,
    },
    witness: { signatures: new Map() },
  }).toCbor();
}
const tx0 = txCbor([{ txId: 'a'.repeat(64), index: 0 }], [{ address: OWN, coins: 5_000_000n }, { address: OTHER, coins: 2_000_000n }]);
const tx0Id = String(Serialization.Transaction.fromCbor(Serialization.TxCBOR(tx0)).getId());
const tx1 = txCbor([{ txId: tx0Id, index: 0 }], [{ address: OTHER, coins: 4_800_000n }]);

enableAutoUnmount(afterEach);

async function render(txCbors: string[]) {
  const view = mount(BatchTxReview, {
    props: { txCbors, website: 'https://dapp.example', tokenInfo: (unit: string) => ({ name: unit, decimals: 0 }) },
    global: { mocks: { $t: (key: string, params?: { count?: number }) => `${key}:${params?.count ?? ''}` } },
  });
  await flushPromises();
  return view;
}
const items = (view: Awaited<ReturnType<typeof render>>) => view.findAllComponents({ name: 'BatchTxReviewItem' });
const lastBlocked = (view: Awaited<ReturnType<typeof render>>) => view.emitted('update:blocked')!.at(-1)![0];

describe('BatchTxReview', () => {
  it('says how many transactions one approval signs, and reviews each in order', async () => {
    const view = await render([tx0, tx1]);
    expect(view.find('[data-test="batch-tx-count"]').text()).toBe('signTxs.count:2');
    expect(items(view).map((item) => [item.props('index'), item.props('total'), item.props('txCbor')])).toEqual([[0, 2, tx0], [1, 2, tx1]]);
  });

  it('gives a later transaction the wallet\'s outputs of earlier ones, and nothing paid to someone else', async () => {
    const view = await render([tx0, tx1]);
    expect(items(view)[0].props('chained')).toEqual([]);
    const chained = items(view)[1].props('chained') as Cardano.Utxo[];
    expect(chained).toHaveLength(1);
    expect(String(chained[0][0].txId)).toBe(tx0Id);
    expect(String(chained[0][1].address)).toBe(OWN);
    expect(items(view)[1].props('batchRecords')).toHaveLength(2);
  });

  it('stays blocked until every transaction is clear', async () => {
    const view = await render([tx0, tx1]);
    expect(lastBlocked(view)).toBe(true);
    await view.find('[data-testid="clear-0"]').trigger('click');
    expect(lastBlocked(view)).toBe(true);
    await view.find('[data-testid="clear-1"]').trigger('click');
    expect(lastBlocked(view)).toBe(false);
  });

  it('reviews a transaction that does not decode as such, and chains nothing from it', async () => {
    const view = await render(['deadbeef', tx1]);
    expect(items(view)[0].props('tx')).toBeNull();
    expect(items(view)[1].props('chained')).toEqual([]);
  });
});
