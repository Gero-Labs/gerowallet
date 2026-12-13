import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as store from '@/utils/privateStore';
import { clearRetiredOwnershipPairing } from './ownershipUpgrade';

const legacyKey = 'io.gerowallet.ownership.pairing.v1';

describe('retired Cardano ownership pairing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    store.resetPrivateStoreForTest();
  });

  it('deletes only the old pairing on extension updates, including repeat updates', async () => {
    await store.setPrivate(legacyKey, { id: 'old-pairing' });
    const preserved = ['io.gerowallet.ownership.pairing.v2', 'io.gerowallet.prover', 'other'];
    for (const key of preserved) await store.setPrivate(key, key);
    await clearRetiredOwnershipPairing('update');
    await clearRetiredOwnershipPairing('update');
    expect(await store.getPrivate(legacyKey)).toBeUndefined();
    for (const key of preserved) expect(await store.getPrivate(key)).toBe(key);
  });

  it.each(['install', 'chrome_update', 'shared_module_update'])('skips %s', async reason => {
    const remove = vi.spyOn(store, 'removePrivate');
    await clearRetiredOwnershipPairing(reason);
    expect(remove).not.toHaveBeenCalled();
  });

  it('handles storage errors and can retry on the next update', async () => {
    const remove = vi.spyOn(store, 'removePrivate').mockRejectedValueOnce(new Error('unavailable'));
    await expect(clearRetiredOwnershipPairing('update')).resolves.toBeUndefined();
    await clearRetiredOwnershipPairing('update');
    expect(remove.mock.calls).toEqual([[legacyKey], [legacyKey]]);
  });
});
