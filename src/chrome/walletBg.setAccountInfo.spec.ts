// src/chrome/walletBg.setAccountInfo.spec.ts
//
// setAccountInfo() takes either the fields to merge over the stored account row or an updater that
// derives them from the row as stored at write time. The read, the merge and the write run in one
// Dexie read/write transaction, so concurrent writers of the row never lose each other's update.
// A real WalletBg against a real Dexie (fake-indexeddb).
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/chrome/storeMessagingBg', () => ({ default: { broadcastUpdate: vi.fn() } }));
vi.mock('@/services/storeMessaging.service', () => ({ default: { subscribe: vi.fn() } }));
vi.mock('@/stores/priceStore', () => ({ default: { initialize: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@/api/cip113-registry-api', () => ({ fetchAllPolicyAssets: vi.fn(async () => []) }));

import { WalletBg } from './walletBg';
import WalletStore from '@/stores/walletStore';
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

let walletSeq = 0;

function boot() {
  walletSeq += 1;
  const wallet = { id: 920_000 + walletSeq, name: `account-${walletSeq}`, chain: Blockchain.CARDANO, network: 'Preview', publicKey: XPUB };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture stands in for the persisted Wallet record
  return new WalletBg(wallet as any);
}

const lovelaceToken = () => (WalletStore.state.tokens as { lovelace?: { quantity?: string } }).lovelace;

describe('WalletBg.setAccountInfo', () => {
  beforeEach(() => {
    WalletStore.setUtxos([]);
    WalletStore.setTokens({});
  });

  it('merges an object update over the stored row, as before', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '15000000', withdrawable_amount: '5000000', pool_id: 'pool1a', drep_id: 'drep1a' });
    const saved = await bg.setAccountInfo({ controlled_amount: '16000000', drep_id: null });
    const row = await bg.getAccountInfo();
    expect(row).toMatchObject({ walletId: bg.id, controlled_amount: '16000000', withdrawable_amount: '5000000', pool_id: 'pool1a', drep_id: null });
    expect(saved).toMatchObject({ id: row?.id, controlled_amount: '16000000', pool_id: 'pool1a' });
    // The synthesized balance is the total less the rewards when no UTxOs are loaded.
    expect(lovelaceToken()?.quantity).toBe('11000000');
  });

  it('moves the total with a rewards-only update in both call forms', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '15000000', withdrawable_amount: '5000000' });
    await bg.setAccountInfo({ withdrawable_amount: '0' });
    expect(await bg.getAccountInfo()).toMatchObject({ controlled_amount: '10000000', withdrawable_amount: '0' });
    await bg.setAccountInfo(() => ({ withdrawable_amount: '2000000' }));
    expect(await bg.getAccountInfo()).toMatchObject({ controlled_amount: '12000000', withdrawable_amount: '2000000' });
  });

  it('hands the updater the row as stored, or undefined when there is none', async () => {
    const bg = boot();
    const seen: unknown[] = [];
    await bg.setAccountInfo((stored) => { seen.push(stored); return { controlled_amount: '1000000' }; });
    await bg.setAccountInfo((stored) => { seen.push(stored); return { rewards_sum: '7' }; });
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toMatchObject({ walletId: bg.id, controlled_amount: '1000000' });
    expect(await bg.getAccountInfo()).toMatchObject({ controlled_amount: '1000000', rewards_sum: '7' });
  });

  it('writes nothing and synthesizes nothing when the updater returns undefined', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '15000000', withdrawable_amount: '5000000' });
    const before = await bg.getAccountInfo();
    WalletStore.setTokens({});
    const db = await bg.getDb();
    const put = vi.spyOn(db.table('account'), 'put');
    expect(await bg.setAccountInfo(() => undefined)).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
    expect(await bg.getAccountInfo()).toEqual(before);
    expect(lovelaceToken()).toBeUndefined();
  });

  it('loses no update when updaters run concurrently', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '0' });
    const bump = () => bg.setAccountInfo((stored) => ({ controlled_amount: (BigInt(stored?.controlled_amount ?? '0') + 1n).toString() }));
    await Promise.all(Array.from({ length: 10 }, bump));
    expect((await bg.getAccountInfo())?.controlled_amount).toBe('10');
  });

  it('does not replay cached rewards over a refresh during login', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '15000000', withdrawable_amount: '5000000', rewards_sum: '9000000' });
    WalletStore.setTokens({});
    const read = bg.getAccountInfo.bind(bg);
    vi.spyOn(bg, 'getAccountInfo').mockImplementationOnce(async () => {
      const cached = await read();
      await bg.setAccountInfo({ withdrawable_amount: '0', rewards_sum: '0' });
      return cached;
    });
    await bg.loadCachedAccount();
    expect(await read()).toMatchObject({ controlled_amount: '10000000', withdrawable_amount: '0', rewards_sum: '0' });
    expect(lovelaceToken()?.quantity).toBe('10000000');
  });

  it('reads a write that commits first inside the transaction it derives from', async () => {
    const bg = boot();
    await bg.setAccountInfo({ controlled_amount: '15000000', withdrawable_amount: '5000000', rewards_sum: '9' });
    // Both start together; the object write's transaction is queued first, so the updater's read
    // sees its committed rewards reset, not the row as it was when the updater was handed in.
    const reset = bg.setAccountInfo({ withdrawable_amount: '0', rewards_sum: '0' });
    const rebuild = bg.setAccountInfo((stored) => ({
      controlled_amount: (10_000_000n + BigInt(stored?.withdrawable_amount ?? '0')).toString(),
      withdrawable_amount: stored?.withdrawable_amount ?? '0',
      rewards_sum: stored?.rewards_sum ?? '0',
    }));
    await Promise.all([reset, rebuild]);
    expect(await bg.getAccountInfo()).toMatchObject({ controlled_amount: '10000000', withdrawable_amount: '0', rewards_sum: '0' });
  });
});
