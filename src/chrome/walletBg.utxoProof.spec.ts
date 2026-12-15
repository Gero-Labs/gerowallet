// src/chrome/walletBg.utxoProof.spec.ts
//
// Issue 1515: a UTxO reported at an own address becomes spendable only once the transaction that
// created it proves it, with that value and those tokens. Until then it is unconfirmed: not in
// `utxos` (so not offered to coin selection and not in the balance summed from them), and its
// lovelace is off the spendable `controlled_amount`.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));

import * as resolver from '@/shared/utils/resolver';
import { musicStore } from '@/stores/musicStore';
import NetworkStore from '@/stores/networkStore';
import { WalletBg } from './walletBg';
import { getAddress } from './serialization';
import WalletStore, { walletStore, hasLockedLovelace, type Account } from '@/stores/walletStore';
import { Blockchain, WalletType } from '@/models/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- minimal stand-in for the chrome namespace
(globalThis as any).chrome = {
  alarms: {
    getAll: (cb: (alarms: unknown[]) => void) => cb([]),
    clear: vi.fn(),
    create: vi.fn(),
    onAlarm: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  },
  storage: { local: { set: vi.fn(), get: vi.fn() } },
  runtime: {},
};

const XPUB = 'acct_xvk14hczmhwlqeadp0f3m7vzgda9suxdpl73hvwzk9jhmfm3kzv05hwhyxdd40a0hac6u39ws58ek3y0kkcvwx08ds6s80qhasqqgmtgyzcreur64';
const NETWORK = 'Preview';
const ownAddress = getAddress(XPUB, Blockchain.CARDANO, NETWORK, 0).toBech32();
const TOKEN = `${'a'.repeat(56)}474552` as Cardano.AssetId;

let walletSeq = 0;

function bootWallet(): WalletBg {
  walletSeq += 1;
  const wallet = { id: 930_000 + walletSeq, name: `proof-${walletSeq}`, chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB, type: WalletType.Normal };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  const bg = new WalletBg(wallet as any);
  bg.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
  WalletStore.setLoggedWallet({ id: wallet.id });
  return bg;
}

/** Real transaction paying 10 ADA and 7 TOKEN to the wallet (output 0). */
function creatingTx(seed: string) {
  const core = {
    id: '0'.repeat(64),
    body: {
      inputs: [{ txId: seed.repeat(64), index: 0 }],
      outputs: [{ address: ownAddress, value: { coins: 10_000_000n, assets: new Map([[TOKEN, 7n]]) } }],
      fee: 200_000n,
    },
    witness: { signatures: new Map() },
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: tx.toCbor(), hash: String(tx.getId()) };
}

function utxo(txId: string, coins: bigint, assets?: [Cardano.AssetId, bigint][]): Cardano.Utxo {
  return [
    { txId: Cardano.TransactionId(txId), index: 0, address: ownAddress as Cardano.PaymentAddress },
    { address: ownAddress as Cardano.PaymentAddress, value: { coins, ...(assets ? { assets: new Map(assets) } : {}) } },
  ] as Cardano.Utxo;
}

const refs = () => (walletStore.utxos as Cardano.Utxo[]).map(([txIn]) => String(txIn.txId));

describe('WalletBg: only proven UTxOs are spendable (issue 1515)', () => {
  beforeEach(() => {
    WalletStore.clearForWalletSwitch();
    WalletStore.setLocked(false);
  });

  it('publishes asset updates without registering or rescheduling the retired staking alarm', () => {
    const bg = bootWallet();
    vi.mocked(chrome.alarms.create).mockClear();
    vi.mocked(chrome.alarms.onAlarm.addListener).mockClear();
    bg.setAssets([]);
    bg.setAssets([utxo('b'.repeat(64), 10_000_000n)]);
    expect(chrome.alarms.create).not.toHaveBeenCalledWith('refreshStakingPools', expect.anything());
    expect(chrome.alarms.onAlarm.addListener).not.toHaveBeenCalled();
  });

  it.each([true, false])('clears the last music NFT when only ADA or nothing remains (ADA=%s)', (keepAda) => {
    const bg = bootWallet();
    const before = NetworkStore.state.assets;
    try {
      NetworkStore.setAssets({
        [TOKEN]: {
          asset: TOKEN, asset_name: '474552', policy_id: 'a'.repeat(56),
          onchain_metadata: {
            '721': {
              ['a'.repeat(56)]: {
                GER: { name: 'Song', files: [{ mediaType: 'audio/mp3', src: 'https://example.com/song.mp3' }] },
              },
            },
          },
        },
      });
      bg.setAssets([utxo('a'.repeat(64), 10_000_000n, [[TOKEN, 1n]])]);
      expect(Object.keys(walletStore.collections)).toHaveLength(1);
      expect(musicStore.musicPlaylist).toHaveLength(1);
      bg.setAssets(keepAda ? [utxo('b'.repeat(64), 10_000_000n)] : []);
      expect(walletStore.collections).toEqual({});
      expect(musicStore.musicPlaylist).toEqual([]);
      expect(Object.keys(walletStore.tokens)).toEqual(keepAda ? ['lovelace'] : []);
    } finally {
      NetworkStore.setAssets(before);
    }
  });

  it('resolves each unit once and reclassifies a second copy as a token', () => {
    const bg = bootWallet();
    const resolve = vi.spyOn(resolver, 'resolveAsset');
    try {
      const first = utxo('a'.repeat(64), 10_000_000n, [[TOKEN, 1n]]);
      bg.setAssets([first]);
      expect(Object.keys(walletStore.collections)).toHaveLength(1);
      expect(resolve).toHaveBeenCalledTimes(1);
      bg.setAssets([first, utxo('b'.repeat(64), 10_000_000n, [[TOKEN, 1n]])]);
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(walletStore.collections).toEqual({});
      expect(Number(walletStore.tokens[TOKEN].quantity)).toBe(2);
    } finally {
      resolve.mockRestore();
    }
  });

  it('keeps a made-up output unconfirmed and spends only the proven one', async () => {
    const real = creatingTx('1');
    // The wallet's own record of the transaction carries its CBOR (a send it submitted, or a synced one).
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    const bg = bootWallet();
    const madeUp = utxo('f'.repeat(64), 500_000_000n);

    await bg.applyUtxos([utxo(real.hash, 10_000_000n, [[TOKEN, 7n]]), madeUp]);

    await vi.waitFor(() => expect(refs()).toEqual([real.hash]));
    // Nothing contradicts the made-up output yet, so the user could still choose to spend it.
    expect(walletStore.unconfirmedFunds).toEqual({
      count: 1, lovelace: '500000000', units: [],
      acceptable: { count: 1, lovelace: '500000000', units: [] },
    });
    expect(Object.keys(walletStore.tokens)).toContain(TOKEN);

    // The provider's stake-level total counts the made-up output too; it is not spendable.
    WalletStore.setAccount({ controlled_amount: '510000000' } as Account);
    expect(walletStore.account?.controlled_amount).toBe('10000000');
    expect(hasLockedLovelace()).toBe(true);
  });

  it('shows nothing as spendable before the proof lands, then publishes it', async () => {
    const real = creatingTx('2');
    const bg = bootWallet();
    const report = utxo(real.hash, 10_000_000n, [[TOKEN, 7n]]);

    await bg.applyUtxos([report]);
    // No source has the transaction yet (gero-backend lags the tip): unconfirmed, not spendable.
    await vi.waitFor(() => expect(walletStore.unconfirmedFunds.count).toBe(1));
    expect(refs()).toEqual([]);
    expect(walletStore.tokens).toEqual({});

    // The transaction reaches the wallet's records; the next push proves it.
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    await bg.applyUtxos([report]);
    await vi.waitFor(() => expect(refs()).toEqual([real.hash]));
    expect(walletStore.unconfirmedFunds.count).toBe(0);
  });

  it('never spends a real output reported with an inflated value', async () => {
    const real = creatingTx('3');
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bg = bootWallet();

    await bg.applyUtxos([utxo(real.hash, 900_000_000n, [[TOKEN, 7n]])]);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(refs()).toEqual([]);
    expect(walletStore.unconfirmedFunds.lovelace).toBe('900000000');
    warn.mockRestore();
  });

  it('does not put UTxOs back into the store when the proof lands after a logout', async () => {
    const real = creatingTx('5');
    let release: (found: Map<string, string>) => void = () => {};
    const bg = bootWallet();
    const report = utxo(real.hash, 10_000_000n, [[TOKEN, 7n]]);
    // A backend that answers only once the wallet is gone.
    const { UtxoProofGate } = await import('./utxoProofGate');
    bg.utxoProofGate = new UtxoProofGate({
      sources: () => [() => new Promise((resolve) => { release = resolve; })],
      store: { load: async () => [], save: async () => {} },
    });

    await bg.applyUtxos([report]);
    expect(walletStore.unconfirmedFunds.count).toBe(1);
    WalletStore.setLoggedWallet(null);
    WalletStore.clearForWalletSwitch();
    release(new Map([[real.hash, real.cbor]]));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(refs()).toEqual([]);
    expect(walletStore.unconfirmedFunds.count).toBe(0);
  });

  it('keeps its backoff across pushes that bring the same unconfirmed outputs', async () => {
    const bg = bootWallet();
    // gero-backend's CBOR writer lags: every ask comes back empty.
    const asked = vi.fn(async () => new Map<string, string>());
    const { UtxoProofGate } = await import('./utxoProofGate');
    bg.utxoProofGate = new UtxoProofGate({ sources: () => [asked], store: { load: async () => [], save: async () => {} } });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    const waiting = utxo('a'.repeat(64), 3_000_000n);

    await bg.applyUtxos([waiting]);
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);

    // New blocks, same unconfirmed output: the scheduled retry is left to run, no ask per block.
    await bg.applyUtxos([waiting]);
    await bg.applyUtxos([waiting]);
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);

    // A push with a new unconfirmed output asks at once.
    await bg.applyUtxos([waiting, utxo('b'.repeat(64), 4_000_000n)]);
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('remembers a proof across a restart, so a login does not wait for it again', async () => {
    const real = creatingTx('4');
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    const first = bootWallet();
    const report = utxo(real.hash, 10_000_000n, [[TOKEN, 7n]]);
    await first.applyUtxos([report]);
    await vi.waitFor(() => expect(refs()).toEqual([real.hash]));

    // A new worker: same wallet id, no transaction records, no source that could prove anything.
    WalletStore.clearForWalletSwitch();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
    const second = new WalletBg({ id: first.id, name: 'proof', chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB, type: WalletType.Normal } as any);
    WalletStore.setLoggedWallet({ id: first.id });
    second.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
    await second.applyUtxos([report]);
    expect(refs()).toEqual([real.hash]);
    expect(walletStore.unconfirmedFunds.count).toBe(0);
  });
});

// The override: the user may spend funds before their proof ("Spend anyway"), so no Gero server
// being slow or down keeps anyone from their funds. What a proof contradicted stays refused.
describe('WalletBg: spending unconfirmed funds anyway (issue 1515 override)', () => {
  beforeEach(() => {
    WalletStore.clearForWalletSwitch();
    WalletStore.setLocked(false);
  });

  const waiting = () => vi.waitFor(() => expect(walletStore.unconfirmedFunds.acceptable?.count).toBe(1));

  it('spends unconfirmed funds once the user says so, and keeps proving them', async () => {
    const real = creatingTx('5');
    const bg = bootWallet();
    const report = utxo(real.hash, 10_000_000n, [[TOKEN, 7n]]);
    await bg.applyUtxos([report]);
    await waiting();
    const seen = walletStore.unconfirmedFunds.acceptable;
    expect(seen).toEqual({ count: 1, lovelace: '10000000', units: [TOKEN] });

    expect(await bg.spendUnconfirmed(seen)).toBe('ok');
    expect(refs()).toEqual([real.hash]);
    expect(walletStore.unconfirmedFunds).toEqual({ count: 0, lovelace: '0', units: [], accepted: seen });
    expect(Object.keys(walletStore.tokens)).toContain(TOKEN);
    // Nothing comes off the spendable total for it any more.
    WalletStore.setAccount({ controlled_amount: '10000000' } as Account);
    expect(walletStore.account?.controlled_amount).toBe('10000000');

    // The proof still runs: once the transaction is in the wallet's records, the output is proven.
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    await bg.applyUtxos([report]);
    await vi.waitFor(() => expect(walletStore.unconfirmedFunds.accepted).toBeUndefined());
    expect(refs()).toEqual([real.hash]);
  });

  it('accepts nothing when what waits is not what the page showed', async () => {
    const bg = bootWallet();
    await bg.applyUtxos([utxo('e'.repeat(64), 5_000_000n)]);
    await waiting();
    expect(await bg.spendUnconfirmed({ count: 1, lovelace: '4000000', units: [] })).toBe('CHANGED');
    expect(await bg.spendUnconfirmed({ count: 1, lovelace: '5000000', units: [TOKEN] })).toBe('CHANGED');
    expect(await bg.spendUnconfirmed(undefined)).toBe('CHANGED');
    expect(await bg.spendUnconfirmed({ count: '1', lovelace: 5_000_000, units: null })).toBe('CHANGED');
    expect(refs()).toEqual([]);
  });

  it('never spends an output its proof contradicted, whatever the user chooses', async () => {
    const real = creatingTx('6');
    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bg = bootWallet();
    await bg.applyUtxos([utxo(real.hash, 900_000_000n, [[TOKEN, 7n]])]);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    // The page is told it can no longer be accepted, so it offers nothing.
    await vi.waitFor(() => expect(walletStore.unconfirmedFunds).toEqual({ count: 1, lovelace: '900000000', units: [TOKEN] }));
    expect(await bg.spendUnconfirmed({ count: 1, lovelace: '900000000', units: [TOKEN] })).toBe('CHANGED');
    expect(refs()).toEqual([]);
    warn.mockRestore();
  });

  it('takes accepted funds out again when their proof contradicts the report', async () => {
    const real = creatingTx('7');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bg = bootWallet();
    const inflated = utxo(real.hash, 900_000_000n, [[TOKEN, 7n]]);
    await bg.applyUtxos([inflated]);
    await waiting();
    expect(await bg.spendUnconfirmed(walletStore.unconfirmedFunds.acceptable)).toBe('ok');
    expect(refs()).toEqual([real.hash]);

    WalletStore.setTransactions([{ tx_hash: real.hash, cbor: real.cbor }]);
    await bg.applyUtxos([inflated]);
    await vi.waitFor(() => expect(refs()).toEqual([]));
    expect(walletStore.unconfirmedFunds).toEqual({ count: 1, lovelace: '900000000', units: [TOKEN] });
    expect(walletStore.tokens).toEqual({});
    warn.mockRestore();
  });

  it('leaves accepted funds out again when the user asks', async () => {
    const bg = bootWallet();
    await bg.applyUtxos([utxo('d'.repeat(64), 5_000_000n)]);
    await waiting();
    const seen = walletStore.unconfirmedFunds.acceptable;
    await bg.spendUnconfirmed(seen);
    expect(refs()).toHaveLength(1);

    expect(await bg.leaveOutUnconfirmed()).toBe('ok');
    expect(refs()).toEqual([]);
    expect(walletStore.unconfirmedFunds).toEqual({ count: 1, lovelace: '5000000', units: [], acceptable: seen });
  });

  it('keeps the choice when one report leaves the output out (a stale or partial push)', async () => {
    const bg = bootWallet();
    const report = utxo('8'.repeat(64), 5_000_000n);
    const other = utxo('7'.repeat(64), 3_000_000n);
    await bg.applyUtxos([report]);
    await waiting();
    await bg.spendUnconfirmed(walletStore.unconfirmedFunds.acceptable);
    expect(refs()).toEqual(['8'.repeat(64)]);

    await bg.applyUtxos([other]);
    await vi.waitFor(() => expect(refs()).toEqual([]));
    await bg.applyUtxos([report, other]);
    await vi.waitFor(() => expect(refs()).toEqual(['8'.repeat(64)]));
    expect(walletStore.unconfirmedFunds.accepted?.lovelace).toBe('5000000');
  });

  it('changes nothing while the wallet is locked', async () => {
    const bg = bootWallet();
    await bg.applyUtxos([utxo('c'.repeat(64), 5_000_000n)]);
    await waiting();
    const seen = walletStore.unconfirmedFunds.acceptable;
    WalletStore.setLocked(true);
    expect(await bg.spendUnconfirmed(seen)).toBe('LOCKED');
    expect(await bg.leaveOutUnconfirmed()).toBe('LOCKED');
    WalletStore.setLocked(false);
    expect(refs()).toEqual([]);
  });

  it('remembers the choice across a worker restart', async () => {
    const first = bootWallet();
    const report = utxo('9'.repeat(64), 5_000_000n);
    await first.applyUtxos([report]);
    await waiting();
    await first.spendUnconfirmed(walletStore.unconfirmedFunds.acceptable);

    WalletStore.clearForWalletSwitch();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
    const second = new WalletBg({ id: first.id, name: 'proof', chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB, type: WalletType.Normal } as any);
    WalletStore.setLoggedWallet({ id: first.id });
    second.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
    await second.applyUtxos([report]);
    expect(refs()).toEqual(['9'.repeat(64)]);
    expect(walletStore.unconfirmedFunds.accepted?.count).toBe(1);
  });
});
