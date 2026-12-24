import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { Blockchain, Network, WalletType } from '@/models/types';
import { AGENT_PROPOSAL_VALIDITY_MS } from './config';

const stores = vi.hoisted(() => ({
  wallet: {} as Record<string, unknown>,
  network: {} as Record<string, unknown>,
  loading: {} as Record<string, unknown>,
  /** What the history checkpoint says, by wallet id. */
  checkpoint: new Map<number, number>(),
  build: vi.fn(),
  /** Stands for the read of the wallet's stored signing settings. */
  readSettings: vi.fn(),
}));
vi.mock('@/services/crossDevice/crossDeviceSettings', () => ({ readRemoteSigningSettings: stores.readSettings }));
vi.mock('@/stores/walletStore', () => ({ walletStore: stores.wallet }));
vi.mock('@/stores/networkStore', () => ({ networkStore: stores.network }));
vi.mock('@/stores/loading', () => ({ loadingState: stores.loading }));
vi.mock('@/services/historyCheckpoint', () => ({
  historyCheckpoint: { through: (walletId: unknown) => (typeof walletId === 'number' ? stores.checkpoint.get(walletId) ?? null : null) },
}));
vi.mock('@/api/nexus-tx-api', async (original) => ({
  ...(await original<typeof import('@/api/nexus-tx-api')>()),
  nexusTxApi: { buildTransferTx: stores.build },
}));

import { proposalStoreDeps, proposalWalletFacts, readTrustedDeviceRule } from './proposalWiring';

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
  stores.checkpoint.clear();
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
  stores.readSettings.mockReset();
});

describe('whether only a trusted device may approve', () => {
  const settings = (enabled: boolean, policy: 'ask' | 'require_remote') => ({ enabled, policy, trustedDevices: {}, serveProofs: false });
  const NOTHING = settings(false, 'ask');

  it('says so at once when the worker already holds that rule', async () => {
    expect(await readTrustedDeviceRule(7, settings(true, 'require_remote'))).toBe('required');
    expect(stores.readSettings).not.toHaveBeenCalled();
  });

  it('asks the wallet\'s stored settings before it says that nothing is required', async () => {
    // What the worker holds may be the defaults of a load that has not run, or that failed.
    stores.readSettings.mockResolvedValueOnce(settings(true, 'require_remote'));
    expect(await readTrustedDeviceRule(7, NOTHING)).toBe('required');
    expect(stores.readSettings).toHaveBeenCalledWith(7);
    stores.readSettings.mockResolvedValueOnce(settings(true, 'ask'));
    expect(await readTrustedDeviceRule(7, NOTHING)).toBe('not_required');
    // Never set: the first-use default, read successfully.
    stores.readSettings.mockResolvedValueOnce(NOTHING);
    expect(await readTrustedDeviceRule(7, NOTHING)).toBe('not_required');
  });

  it('does not know when the stored settings cannot be read', async () => {
    // The reader answers null for a read that failed.
    stores.readSettings.mockResolvedValueOnce(null);
    expect(await readTrustedDeviceRule(7, NOTHING)).toBe('unknown');
    // And a reader that throws has not found out either.
    stores.readSettings.mockRejectedValueOnce(new Error('config unavailable'));
    expect(await readTrustedDeviceRule(7, NOTHING)).toBe('unknown');
  });
});

describe('what proposals read from the wallet', () => {
  it('takes the network id from the registry, and says which wallets take a request and which the spending password opens', () => {
    expect(proposalWalletFacts()).toEqual({ networkId: 0, supported: true, password: true, passkey: false, syncing: false });
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['network'] = Network.MAINNET;
    expect(proposalWalletFacts()?.networkId).toBe(1);
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['type'] = WalletType.Ledger;
    expect(proposalWalletFacts()).toMatchObject({ supported: false, password: false, passkey: false });
    // A PassKey wallet has no spending password. Its own copy on the owner's phone can approve
    // (the phone signs, and nothing here needs the key), and a PassKey prompt in a page opens it here.
    Object.assign(stores.wallet['loggedWallet'] as object, { type: WalletType.Normal, encryptionMethod: 'prf' });
    expect(proposalWalletFacts()).toMatchObject({ supported: true, password: false, passkey: true });
    // A wallet that carries a PassKey-protected key is read the same way, whatever else it says.
    Object.assign(stores.wallet['loggedWallet'] as object, { encryptionMethod: 'password', prfEncryptedPrivateKey: 'sealed' });
    expect(proposalWalletFacts()).toMatchObject({ supported: true, password: false, passkey: true });
    // A hardware wallet with a PassKey-protected key on record is still a hardware wallet.
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['type'] = WalletType.Ledger;
    expect(proposalWalletFacts()).toMatchObject({ supported: false, password: false, passkey: false });
    (stores.wallet['loggedWallet'] as Record<string, unknown>)['type'] = WalletType.Normal;
    // A Google wallet is no wallet the phone app holds, and neither a spending password nor a PassKey prompt opens its key.
    Object.assign(stores.wallet['loggedWallet'] as object, { encryptionMethod: 'mpc', prfEncryptedPrivateKey: undefined });
    expect(proposalWalletFacts()).toMatchObject({ supported: false, password: false, passkey: false });
    Object.assign(stores.wallet['loggedWallet'] as object, { encryptionMethod: 'password' });
    expect(proposalWalletFacts()).toMatchObject({ supported: true, password: true, passkey: false });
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

  it('takes how far the history is complete from the open wallet\'s checkpoint, never from the tip', () => {
    const { historyThrough } = proposalStoreDeps();
    // The tip is at slot 1000, and the sync moves it past a block it could not store.
    expect(historyThrough()).toBeNull();
    stores.checkpoint.set(7, 900);
    expect(historyThrough()).toBe(900);
    // Another wallet's checkpoint says nothing about this one, and no wallet has none.
    stores.checkpoint.clear();
    stores.checkpoint.set(8, 900);
    expect(historyThrough()).toBeNull();
    stores.checkpoint.set(7, 900);
    stores.wallet['loggedWallet'] = null;
    expect(historyThrough()).toBeNull();
  });

  it('says nothing about the history while the wallet is still catching up to the chain', () => {
    const { historyThrough } = proposalStoreDeps();
    stores.checkpoint.set(7, 1000);
    // The answer to a SUBSCRIBE is not in the store yet.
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
