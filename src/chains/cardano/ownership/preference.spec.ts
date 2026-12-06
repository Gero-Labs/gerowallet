import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, expect, it, vi } from 'vitest';
import { clearDbCache, setWalletConfiguration } from '@/db/wallet-db';
import { isOwnershipEnabled, onOwnershipEnabledChange, setOwnershipEnabled } from './preference';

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
