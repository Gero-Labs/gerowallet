import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { Blockchain, Network, WalletType } from '@/models/types';
import { AGENT_PROPOSAL_VALIDITY_MS } from './config';

const stores = vi.hoisted(() => ({
  wallet: {} as Record<string, unknown>,
  network: {} as Record<string, unknown>,
  loading: {} as Record<string, unknown>,
  build: vi.fn(),
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: stores.wallet }));
vi.mock('@/stores/networkStore', () => ({ networkStore: stores.network }));
vi.mock('@/stores/loading', () => ({ loadingState: stores.loading }));
vi.mock('@/api/nexus-tx-api', async (original) => ({
  ...(await original<typeof import('@/api/nexus-tx-api')>()),
  nexusTxApi: { buildTransferTx: stores.build },
}));

import { proposalStoreDeps, proposalWalletFacts } from './proposalWiring';

const address = (byte: string, header = '60') => Cardano.Address.fromBytes(HexBlob(header + byte.repeat(28))).toBech32();
const OWN = address('02');
const CHANGE = address('03');
const FOREIGN = address('04');
const RECIPIENT = address('01');
const utxo = (tx: string, index: number, at: string, coins: bigint): Cardano.Utxo => [
  { txId: Cardano.TransactionId(tx.repeat(32)), index, address: Cardano.PaymentAddress(at) },
  { address: Cardano.PaymentAddress(at), value: { coins } },
];

beforeEach(() => {
  for (const key of Object.keys(stores.wallet)) delete stores.wallet[key];
  for (const key of Object.keys(stores.network)) delete stores.network[key];
  Object.assign(stores.loading, { syncPending: false, loadingTxs: false });
  Object.assign(stores.wallet, {
    loggedWallet: { id: 7, chain: Blockchain.CARDANO, network: Network.PREPROD, type: WalletType.Normal, baseAddress: OWN },
    isSyncing: false,
    keys: { payment: [{ address: OWN }], change: [{ address: CHANGE }] },
    utxos: [utxo('ab', 0, OWN, 6_000_000n), utxo('cd', 1, CHANGE, 4_000_000n), utxo('ef', 2, FOREIGN, 9_000_000n)],
    transactions: [],
    collateral: null,
  });
  Object.assign(stores.network, {
    tip: { slot: 1000, time: 1_800_000_000_000 },
    epochParams: { coinsPerUtxoByte: 4310 },
  });
  stores.build.mockReset();
});

describe('what proposals read from the wallet', () => {
  it('takes the network id from the registry and supports only a wallet opened with the spending password', () => {
    expect(proposalWalletFacts()).toEqual({ networkId: 0, supported: true, syncing: false });
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['network'] = Network.MAINNET;
    expect(proposalWalletFacts()?.networkId).toBe(1);
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['type'] = WalletType.Ledger;
    expect(proposalWalletFacts()?.supported).toBe(false);
    Object.assign(stores.wallet['loggedWallet'] as object, { type: WalletType.Normal, encryptionMethod: 'prf' });
    expect(proposalWalletFacts()?.supported).toBe(false);
    // A Google wallet's key is not opened with a spending password either.
    Object.assign(stores.wallet['loggedWallet'] as object, { encryptionMethod: 'mpc' });
    expect(proposalWalletFacts()?.supported).toBe(false);
    Object.assign(stores.wallet['loggedWallet'] as object, { encryptionMethod: 'password' });
    expect(proposalWalletFacts()?.supported).toBe(true);
    stores.wallet['loggedWallet'] = null;
    expect(proposalWalletFacts()).toBeNull();
  });

  it('counts only outputs at the wallet\'s own key addresses', () => {
    const funds = proposalStoreDeps().funds();
    expect([...funds!.ownAddresses].sort()).toEqual([OWN, CHANGE].sort());
    expect([...funds!.ownInputs.keys()].sort()).toEqual([`${'ab'.repeat(32)}#0`, `${'cd'.repeat(32)}#1`]);
    // Each with where it sits and what it holds: the built transaction is balanced against these.
    expect(funds!.ownInputs.get(`${'ab'.repeat(32)}#0`)).toMatchObject({ address: OWN, coins: 6_000_000n });
    expect(funds!.lovelace).toBe(10_000_000n);
    stores.wallet['keys'] = null;
    expect(proposalStoreDeps().funds()).toBeNull();
  });

  it('counts the validity end from the slot now, not from the tip the wallet last saw', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + 60_000);
    expect(proposalStoreDeps().validUntil()).toBe(1000 + 60 + AGENT_PROPOSAL_VALIDITY_MS / 1000);
    stores.network['tip'] = null;
    expect(proposalStoreDeps().validUntil()).toBeNull();
    now.mockRestore();
  });

  it('knows the least an output must hold from the network\'s parameters', () => {
    expect(proposalStoreDeps().minLovelace(RECIPIENT)).toBeGreaterThan(800_000n);
    stores.network['epochParams'] = null;
    expect(proposalStoreDeps().minLovelace(RECIPIENT)).toBeNull();
  });

  it('asks Nexus as Send does: change to the wallet, the validity end, no message', async () => {
    stores.build.mockResolvedValue({ tx_cbor: 'aa' });
    const signal = new AbortController().signal;
    expect(await proposalStoreDeps().build(RECIPIENT, 2_000_000n, 1960, signal)).toBe('aa');
    const [request, network, options] = stores.build.mock.calls[0];
    expect(request).toMatchObject({ changeAddress: OWN, ttl: 1960 });
    expect(request.outputs).toHaveLength(1);
    expect(request.outputs[0]).toMatchObject({ address: RECIPIENT });
    expect(request).not.toHaveProperty('metadata');
    expect(request.utxos).toHaveLength(3);
    expect(network).toBe(Network.PREPROD);
    expect(options).toEqual({ signal });
  });

  it('says so when the wallet cannot cover the payment, and fails for anything else', async () => {
    stores.build.mockRejectedValueOnce(new Error('Insufficient input in transaction'));
    await expect(proposalStoreDeps().build(RECIPIENT, 2_000_000n, 1960, new AbortController().signal)).rejects.toMatchObject({ code: 'INSUFFICIENT_FUNDS' });
    stores.build.mockRejectedValueOnce(new Error('Service down'));
    await expect(proposalStoreDeps().build(RECIPIENT, 2_000_000n, 1960, new AbortController().signal)).rejects.not.toHaveProperty('code');
    stores.build.mockResolvedValueOnce({ tx_cbor: '' });
    await expect(proposalStoreDeps().build(RECIPIENT, 2_000_000n, 1960, new AbortController().signal)).rejects.toThrow();
  });

  it('reads the fee rule from the network\'s parameters, and knows none without them', () => {
    expect(proposalStoreDeps().feeRule()).toBeNull();
    stores.network['epochParams'] = { coinsPerUtxoByte: 4310, minFeeCoefficient: 44, minFeeConstant: 155381 };
    expect(proposalStoreDeps().feeRule()).toEqual({ perByte: 44n, constant: 155_381n });
    stores.network['epochParams'] = { minFeeCoefficient: 0, minFeeConstant: 155381 };
    expect(proposalStoreDeps().feeRule()).toBeNull();
    stores.network['epochParams'] = null;
    expect(proposalStoreDeps().feeRule()).toBeNull();
  });

  it('knows the wallet\'s history through the block its sync last applied, and no further', () => {
    const { historyThrough } = proposalStoreDeps();
    expect(historyThrough()).toBe(1000);
    // A tip of a chain that counts no slots, or none at all, says nothing.
    stores.network['tip'] = { chain: 'BITCOIN', height: 900_000 };
    expect(historyThrough()).toBeNull();
    stores.network['tip'] = null;
    expect(historyThrough()).toBeNull();
  });

  it('says nothing about the history while the wallet is still catching up to the chain', () => {
    const { historyThrough } = proposalStoreDeps();
    // The answer to a SUBSCRIBE is not in yet: a newer block can be applied, and move the tip,
    // ahead of the transactions of the gap before it.
    stores.loading['syncPending'] = true;
    expect(historyThrough()).toBeNull();
    stores.loading['syncPending'] = false;
    // Stored, but the rows are still on their way into the list `confirmed` reads.
    stores.loading['loadingTxs'] = true;
    expect(historyThrough()).toBeNull();
    stores.loading['loadingTxs'] = false;
    expect(historyThrough()).toBe(1000);
  });

  it('calls a transaction confirmed only when the wallet\'s history shows it in a block', () => {
    stores.wallet['transactions'] = [
      { tx_hash: 'in', pending: false, block_height: 10 },
      { tx_hash: 'waiting', pending: true, block_height: 0 },
    ];
    const { confirmed } = proposalStoreDeps();
    expect(confirmed('in')).toBe(true);
    expect(confirmed('waiting')).toBe(false);
    expect(confirmed('unknown')).toBe(false);
  });
});
