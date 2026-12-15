import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, expect, it, vi } from 'vitest';
import { clearDbCache, getDb, setWalletConfiguration } from '@/db/wallet-db';
import { isOwnershipEnabled, onOwnershipEnabledChange, recordOwnershipCheck, setOwnershipEnabled } from './preference';

afterEach(async () => {
  for (const id of [17, 18]) {
    clearDbCache(id);
    await Dexie.delete('wallet-' + id);
  }
});

it('starts off, only accepts a literal opt-in, and keeps it with one account', async () => {
  expect(await isOwnershipEnabled(17)).toBe(false);
  await setWalletConfiguration(17, 'cardanoOwnershipProofBeta', 'true');
  expect(await isOwnershipEnabled(17)).toBe(false);
  await setOwnershipEnabled(17, true);
  clearDbCache(17);
  expect(await isOwnershipEnabled(17)).toBe(true);
  expect(await isOwnershipEnabled(18)).toBe(false);
  expect(await isOwnershipEnabled(-1)).toBe(false);
  await expect(setOwnershipEnabled(NaN, true)).rejects.toThrow();
});

it('keeps only the latest successful check for this account, including after reopening', async () => {
  await setOwnershipEnabled(17, true);
  await setOwnershipEnabled(18, true);
  const key = 'cardanoOwnershipProofBeta';
  const publicKey = 'fixture-public-key';
  const before = Date.now();
  await recordOwnershipCheck(17, publicKey);
  clearDbCache(17);
  const db = await getDb(17);
  const row = await db!.table('config').get(key);
  expect(row.checkedAt).toBeGreaterThanOrEqual(before);
  expect(row).toEqual({ key, value: true, checkedAt: expect.any(Number), accountTag: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(JSON.stringify(row)).not.toContain(publicKey);
  const same = vi.fn(), other = vi.fn(), reused = vi.fn();
  const stops = [
    onOwnershipEnabledChange(17, same, publicKey),
    onOwnershipEnabledChange(18, other, publicKey),
    onOwnershipEnabledChange(17, reused, 'replacement-account'),
  ];
  try {
    await vi.waitFor(() => {
      expect(same).toHaveBeenLastCalledWith(true, row.checkedAt);
      expect(other).toHaveBeenLastCalledWith(true);
      expect(reused).toHaveBeenLastCalledWith(true);
    });
    await recordOwnershipCheck(17, publicKey);
    const updated = await db!.table('config').get(key);
    expect(updated.checkedAt).toBeGreaterThan(row.checkedAt);
    await vi.waitFor(() => expect(same).toHaveBeenLastCalledWith(true, updated.checkedAt));
    await setOwnershipEnabled(17, false);
    await recordOwnershipCheck(17, publicKey);
    await vi.waitFor(() => expect(same).toHaveBeenLastCalledWith(false));
    expect(await db!.table('config').get(key)).toEqual({ key, value: false });
    await setOwnershipEnabled(17, true);
    await vi.waitFor(() => expect(same).toHaveBeenLastCalledWith(true));
  } finally { stops.forEach(stop => stop()); }
});

it('notifies the running proof on disable and stops watching on unsubscribe', async () => {
  await setOwnershipEnabled(17, true);
  const change = vi.fn();
  const stop = onOwnershipEnabledChange(17, change);
  try {
    await vi.waitFor(() => expect(change).toHaveBeenLastCalledWith(true));
    await setOwnershipEnabled(17, false);
    await vi.waitFor(() => expect(change).toHaveBeenLastCalledWith(false));
  } finally { stop(); }
  await setOwnershipEnabled(17, true);
  expect(change).toHaveBeenLastCalledWith(false);
});
