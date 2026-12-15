// src/chrome/walletBg.rewardsBalance.spec.ts
//
// `controlled_amount` once had two meanings, depending on which writer ran last. A push or a REST
// read carrying the provider's account stored its stake-level total, withdrawable rewards included.
// A keep-alive push carries no account, and the rebuild from the UTxO set that runs then stored a
// total without the rewards. The balance every spend-sizing screen reads moved by the rewards
// between the two (seen on preprod, 2026-12-14: 7.562693 ADA).
//
// The meaning these tests pin:
//  - the `account` row holds the provider's total: every UTxO under the stake key plus the
//    withdrawable rewards, whichever writer wrote it;
//  - `walletStore.account.controlled_amount` is spendable lovelace: that total less the rewards
//    (their own field, spent only by a withdrawal) and less what is locked.
//
// A real WalletBg and SyncService against a real Dexie (fake-indexeddb); the stubs are the network
// reads and the cross-context messaging bus.
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/api/cip113-registry-api', () => ({ fetchAllPolicyAssets: vi.fn(async () => []) }));

import { WalletBg } from './walletBg';
import { trustingProofGate } from '@/chrome/utxoProofGate.testing';
import WalletStore, { walletStore, type Account } from '@/stores/walletStore';
import { getAddress, getStakeKey } from './serialization';
import { CIP113_BASE_PREVIEW } from '@/utils/cip113Deployments';
import { Blockchain } from '@/models/types';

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

// The figures of the account the defect was seen on.
const SPENDABLE_COINS = 10_079_981_018n;
const LOCKED_COINS = 1_236_970n;
const REWARDS = 7_562_693n;
/** What the provider reports: the UTxO balance, locked share included, plus the rewards. */
const PROVIDER_TOTAL = SPENDABLE_COINS + LOCKED_COINS + REWARDS;

const TOKEN = `${'a'.repeat(56)}${Buffer.from('LOCKED').toString('hex')}`;
const SPENDABLE_TX = '1'.repeat(64);
const PROGRAMMABLE_TX = '2'.repeat(64);

const ownAddress = getAddress(XPUB, Blockchain.CARDANO, NETWORK, 0).toBech32();
const programmableAddress = Cardano.BaseAddress.fromCredentials(
  Cardano.NetworkId.Testnet,
  { hash: Hash28ByteBase16(CIP113_BASE_PREVIEW[0]), type: Cardano.CredentialType.ScriptHash },
  { hash: Hash28ByteBase16(getStakeKey(XPUB, 0).hash().hex()), type: Cardano.CredentialType.KeyHash },
).toAddress().toBech32();

function utxo(txId: string, address: string, coins: bigint, assets?: [string, bigint][]): Cardano.Utxo {
  return [
    { txId: Cardano.TransactionId(txId), index: 0, address: address as Cardano.PaymentAddress },
    {
      address: address as Cardano.PaymentAddress,
      value: { coins, assets: assets ? new Map(assets.map(([u, q]) => [Cardano.AssetId(u), q])) : undefined },
    },
  ] as Cardano.Utxo;
}

const spendableUtxo = (coins = SPENDABLE_COINS) => utxo(SPENDABLE_TX, ownAddress, coins);
const programmableUtxo = () => utxo(PROGRAMMABLE_TX, programmableAddress, LOCKED_COINS, [[TOKEN, 7n]]);

/** The account as gero-sync pushes it and as the REST read returns it. */
const providerAccount = (total = PROVIDER_TOTAL, rewards = REWARDS) => ({
  controlled_amount: total.toString(),
  withdrawable_amount: rewards.toString(),
  rewards_sum: '50000000',
  pool_id: 'pool1existing',
  drep_id: 'drep_always_abstain',
});

/** The keep-alive SYNC_CHECK_OK as websocket.service hands it on: a block and nothing else. */
const keepAlive = (height: number) => ({ type: 'SYNC', block: { height, hash: `tip${height}`, slot: height * 20, epoch: 270 } });

let walletSeq = 0;

function boot() {
  walletSeq += 1;
  const wallet = { id: 910_000 + walletSeq, name: `rewards-${walletSeq}`, chain: Blockchain.CARDANO, network: NETWORK, publicKey: XPUB };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  const bg = new WalletBg(wallet as any);
  bg.syncService.syncAssets = vi.fn().mockResolvedValue(undefined);
  bg.utxoProofGate = trustingProofGate();
  // The network reads a push sets off. The REST account read fails unless a test answers it.
  const api = {
    getAccountInfo: vi.fn().mockRejectedValue(new Error('offline')),
    getAccountRewards: vi.fn().mockResolvedValue([]),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- replaces the private REST client
  (bg.syncService as any).api = api;
  vi.spyOn(bg.syncService, 'healMissingTxCbor').mockResolvedValue();
  return { bg, api };
}

/** What the account table's liveQuery (AccountLoader) does after every write of the row. */
async function rowIntoStore(bg: WalletBg) {
  const row = await bg.getAccountInfo();
  WalletStore.setAccount((row ?? null) as Account | null);
  return row;
}

/** Lets the REST repair a push starts in the background finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('controlled_amount and withdrawable rewards', () => {
  beforeEach(() => {
    WalletStore.clearForWalletSwitch();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads as the spendable UTxO balance when the provider reports rewards in its total', async () => {
    const { bg } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);

    await bg.syncService.setSync({ type: 'SYNC', account: providerAccount() });
    const row = await rowIntoStore(bg);

    expect(row?.controlled_amount).toBe(PROVIDER_TOTAL.toString());
    expect(walletStore.account?.controlled_amount).toBe(SPENDABLE_COINS.toString());
    expect(walletStore.account?.controlled_amount_total).toBe(PROVIDER_TOTAL.toString());
    expect(walletStore.account?.withdrawable_amount).toBe(REWARDS.toString());
  });

  // The defect: the keep-alive rebuilt the total from the UTxOs alone and dropped the rewards.
  it('gives the same row and the same balance after a keep-alive push with no account', async () => {
    const { bg } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    await bg.syncService.setSync({ type: 'SYNC', account: providerAccount() });
    await rowIntoStore(bg);
    const before = walletStore.account?.controlled_amount;

    await bg.syncService.setSync(keepAlive(100));
    await settle();
    const row = await rowIntoStore(bg);

    expect(row?.controlled_amount).toBe(PROVIDER_TOTAL.toString());
    expect(row?.withdrawable_amount).toBe(REWARDS.toString());
    expect(walletStore.account?.controlled_amount).toBe(before);
    expect(walletStore.account?.controlled_amount).toBe(SPENDABLE_COINS.toString());
  });

  it('gives the same balance whichever writer ran last: push, keep-alive or REST read', async () => {
    const { bg, api } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    const seen: Array<string | undefined> = [];
    const rows: Array<unknown> = [];
    const note = async () => {
      rows.push((await rowIntoStore(bg))?.controlled_amount);
      seen.push(walletStore.account?.controlled_amount);
    };

    await bg.syncService.setSync(keepAlive(100)); // before any account is known
    await settle();
    await note();
    await bg.syncService.setSync({ type: 'SYNC', account: providerAccount() });
    await note();
    await bg.syncService.setSync(keepAlive(101));
    await settle();
    await note();
    api.getAccountInfo.mockResolvedValue({ ...providerAccount(), active: true });
    await bg.syncService.refreshStakeAccountInfo();
    await note();
    await bg.syncService.setSync(keepAlive(102));
    await settle();
    await note();

    expect(seen).toEqual(Array(5).fill(SPENDABLE_COINS.toString()));
    // The first keep-alive knew of no rewards yet; every row after it is the provider's total.
    expect(rows).toEqual([
      (SPENDABLE_COINS + LOCKED_COINS).toString(),
      ...Array(4).fill(PROVIDER_TOTAL.toString()),
    ]);
  });

  it('follows the UTxO set on a keep-alive and keeps the rewards in the row', async () => {
    const { bg } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    await bg.syncService.setSync({ type: 'SYNC', account: providerAccount() });

    const received = 25_000_000n;
    await bg.applyUtxos([spendableUtxo(SPENDABLE_COINS + received), programmableUtxo()], true);
    await bg.syncService.setSync(keepAlive(100));
    await settle();
    const row = await rowIntoStore(bg);

    expect(row?.controlled_amount).toBe((PROVIDER_TOTAL + received).toString());
    expect(walletStore.account?.controlled_amount).toBe((SPENDABLE_COINS + received).toString());
  });

  // The REST account read is not under the sync mutex, so it can land between the rebuild's
  // read of the row and its write. The rebuild owns the total: it must not write the rest of
  // the row it read back over what the REST read just stored.
  it('does not undo an account read that lands while the total is rebuilt', async () => {
    const { bg } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    await bg.setAccountInfo({ ...providerAccount(), active: true });
    await bg.applyUtxos([spendableUtxo(SPENDABLE_COINS + 25_000_000n), programmableUtxo()], true);

    const read = bg.getAccountInfo.bind(bg);
    let landed = false;
    vi.spyOn(bg, 'getAccountInfo').mockImplementation(async () => {
      const row = await read();
      if (!landed) {
        landed = true;
        // The stake key was just deregistered: the REST read says so before the rebuild writes.
        await bg.setAccountInfo({ active: false, pool_id: null, drep_id: null });
      }
      return row;
    });
    await bg.syncService['reconcileControlledAmountFromUtxos']();
    const row = await read();

    expect(row).toMatchObject({ active: false, pool_id: null, drep_id: null });
    expect(row?.controlled_amount).toBe((PROVIDER_TOTAL + 25_000_000n).toString());
    expect(row?.withdrawable_amount).toBe(REWARDS.toString());
  });

  // api.getAccountInfo answers a 404 for an unregistered stake with the rewards at zero and no
  // total. The total moves with the rewards, or the balance would gain them until the next push.
  it('moves the total with the rewards when an update carries the rewards alone', async () => {
    const { bg } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    await bg.setAccountInfo(providerAccount());

    await bg.setAccountInfo({ active: false, pool_id: null, drep_id: null, rewards_sum: '0', withdrawable_amount: '0' });
    const row = await rowIntoStore(bg);

    expect(row?.controlled_amount).toBe((SPENDABLE_COINS + LOCKED_COINS).toString());
    expect(walletStore.account?.controlled_amount).toBe(SPENDABLE_COINS.toString());
  });

  it('keeps the rewards out of the lovelace balance made up from the account when no UTxO is known', async () => {
    const { bg } = boot();

    await bg.setAccountInfo(providerAccount(SPENDABLE_COINS + REWARDS));

    const tokens = walletStore.tokens as { lovelace?: { quantity?: string } };
    expect(tokens.lovelace?.quantity).toBe(SPENDABLE_COINS.toString());
  });

  it('preserves a rewards reset committed while rebuilding the total', async () => {
    const { bg, api } = boot();
    await bg.applyUtxos([spendableUtxo(), programmableUtxo()], true);
    await bg.setAccountInfo({ ...providerAccount(), active: true });
    await bg.applyUtxos([spendableUtxo(SPENDABLE_COINS + 25_000_000n), programmableUtxo()], true);
    const read = bg.getAccountInfo.bind(bg);
    api.getAccountInfo.mockResolvedValue({ active: false, pool_id: null, drep_id: null, rewards_sum: '0', withdrawable_amount: '0' });
    vi.spyOn(bg, 'getAccountInfo').mockImplementationOnce(async () => {
      const old = await read();
      await bg.syncService.refreshStakeAccountInfo();
      expect((await read())?.withdrawable_amount).toBe('0');
      return old;
    });
    await bg.syncService['reconcileControlledAmountFromUtxos']();
    const row = await rowIntoStore(bg);
    expect(walletStore.account?.controlled_amount).toBe((SPENDABLE_COINS + 25_000_000n).toString());
    expect(row).toMatchObject({ active: false, pool_id: null, drep_id: null, rewards_sum: '0', withdrawable_amount: '0',
      controlled_amount: (SPENDABLE_COINS + 25_000_000n + LOCKED_COINS).toString() });
  });
});
