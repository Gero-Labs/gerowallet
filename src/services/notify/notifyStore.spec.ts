import { describe, it, expect } from 'vitest';
import { createNotifyStore, memoryNotifyStorage, DEFAULT_DEVICE_STATE, type NotifyStorage, type NotifyWalletState } from './notifyStore';

const wallet = (tag: string): NotifyWalletState => ({
  walletTag: tag, eventKey: '11'.repeat(16), network: 'cardano-preprod', stakeAddress: 'stake_test1abc',
  paymentCreds: ['aa'.repeat(28)], credsHash: 'h', registeredAt: null, prefs: null, servedCategories: [], needsProof: false,
});

describe('notifyStore', () => {
  it('returns defaults for an empty store and merges device patches', async () => {
    const s = createNotifyStore(memoryNotifyStorage());
    expect(await s.getDevice()).toEqual(DEFAULT_DEVICE_STATE);
    await s.updateDevice({ browserEnabled: true, clockOffsetMs: 250 });
    expect(await s.getDevice()).toMatchObject({ browserEnabled: true, clockOffsetMs: 250, targetStatus: 'none' });
  });

  it('keeps wallets keyed by walletId and removes one without touching the others', async () => {
    const s = createNotifyStore(memoryNotifyStorage());
    await s.setWallet(4, wallet('a'.repeat(32)));
    await s.setWallet(7, wallet('b'.repeat(32)));
    expect((await s.getWallet(4))?.walletTag).toBe('a'.repeat(32));
    await s.removeWallet(4);
    expect(await s.getWallet(4)).toBeNull();
    expect(Object.keys(await s.getWallets())).toEqual(['7']);
  });

  it('the pending-delete queue is durable and deduplicated', async () => {
    const storage = memoryNotifyStorage();
    const s = createNotifyStore(storage);
    await s.enqueueDelete({ kind: 'wallet', walletTag: 't1', enqueuedAt: 1 });
    await s.enqueueDelete({ kind: 'wallet', walletTag: 't1', enqueuedAt: 2 });
    await s.enqueueDelete({ kind: 'device', enqueuedAt: 3 });
    expect(await s.getPendingDeletes()).toHaveLength(2);
    // A "restarted worker" reads the same storage.
    const again = createNotifyStore(memoryNotifyStorage(storage.dump()));
    expect(await again.getPendingDeletes()).toEqual([{ kind: 'wallet', walletTag: 't1', enqueuedAt: 1 }, { kind: 'device', enqueuedAt: 3 }]);
  });

  it('ignores corrupt values and survives a storage that throws', async () => {
    const broken: NotifyStorage = { get: async () => { throw new Error('quota'); }, set: async () => { throw new Error('quota'); }, remove: async () => { throw new Error('quota'); } };
    const logs: string[] = [];
    const s = createNotifyStore(broken, (m) => logs.push(m));
    expect(await s.getDevice()).toEqual(DEFAULT_DEVICE_STATE);
    expect(await s.getWallets()).toEqual({});
    await expect(s.updateDevice({ browserEnabled: true })).resolves.toMatchObject({ browserEnabled: true });
    expect(logs.length).toBeGreaterThan(0);
    const corrupt = createNotifyStore(memoryNotifyStorage({ notifyDevice: 'nope', notifyWallets: [1, 2], notifyPendingDeletes: 'x', notifyRetry: { dueAt: 'soon' } }));
    expect(await corrupt.getDevice()).toEqual(DEFAULT_DEVICE_STATE);
    expect(await corrupt.getWallets()).toEqual({});
    expect(await corrupt.getPendingDeletes()).toEqual([]);
    expect(await corrupt.getRetry()).toBeNull();
  });

  it('intro state is complete from nothing, merges patches and keeps earlier "offered" wallets', async () => {
    const s = createNotifyStore(memoryNotifyStorage());
    expect(await s.getIntro()).toEqual({ systemShownAt: null, dismissedAt: null, offered: {} });
    await s.updateIntro({ systemShownAt: 10 });
    await s.updateIntro({ offered: { '4': 20 } });
    expect(await s.updateIntro({ offered: { '5': 30 }, dismissedAt: 40 })).toEqual({ systemShownAt: 10, dismissedAt: 40, offered: { '4': 20, '5': 30 } });
    const corrupt = createNotifyStore(memoryNotifyStorage({ notifyIntro: 'x' }));
    expect(await corrupt.getIntro()).toEqual({ systemShownAt: null, dismissedAt: null, offered: {} });
  });

  it('config cache and retry round-trip, and null clears them', async () => {
    const s = createNotifyStore(memoryNotifyStorage());
    const config = { protocol: 1, protocols: [1], minClientProtocol: 1, enabled: true, vapidPublicKey: 'k', vapidKid: 'v1', categories: [], securityCategories: [], networks: [], servedCategories: {}, limits: { walletsPerDevice: 20, devicesPerWallet: 50, paymentCredsPerLink: 200, paymentCredsPerWallet: 200 }, serverTime: 1 };
    await s.setConfigCache({ config, fetchedAt: 5 });
    expect((await s.getConfigCache())?.fetchedAt).toBe(5);
    await s.setConfigCache(null);
    expect(await s.getConfigCache()).toBeNull();
    await s.setRetry({ dueAt: 10, attempt: 1, reason: 'nonce_store_unavailable' });
    expect(await s.getRetry()).toEqual({ dueAt: 10, attempt: 1, reason: 'nonce_store_unavailable' });
    await s.setRetry(null);
    expect(await s.getRetry()).toBeNull();
  });
});

describe('inbox (the bell, B-M3)', () => {
  const item = (e: string, ts: number, over: Partial<import('./notifyStore').NotifyInboxItem> = {}): import('./notifyStore').NotifyInboxItem => ({
    e, t: 'funds', c: 'funds', d: 'activity', walletId: 4, walletName: 'Daily', title: 'Funds Received', body: 'You received funds', ts, readAt: null, needsYou: false, ...over,
  });

  it('keeps rows newest first, replaces a repeated e, and caps at INBOX_MAX', async () => {
    const { INBOX_MAX } = await import('./notifyStore');
    const s = createNotifyStore(memoryNotifyStorage());
    await s.addInbox(item('a'.repeat(32), 1));
    await s.addInbox(item('b'.repeat(32), 2));
    expect((await s.getInbox()).map((i) => i.e[0])).toEqual(['b', 'a']);
    await s.addInbox(item('a'.repeat(32), 3, { readAt: null }));
    expect((await s.getInbox()).map((i) => [i.e[0], i.ts])).toEqual([['a', 3], ['b', 2]]);
    for (let n = 0; n < INBOX_MAX + 5; n++) await s.addInbox(item(n.toString(16).padStart(32, '0'), 10 + n));
    expect(await s.getInbox()).toHaveLength(INBOX_MAX);
  });

  it('marks one row or every row read, and clear empties it', async () => {
    const s = createNotifyStore(memoryNotifyStorage());
    await s.addInbox(item('a'.repeat(32), 1));
    await s.addInbox(item('b'.repeat(32), 2));
    await s.markInboxRead('a'.repeat(32), 100);
    expect((await s.getInbox()).map((i) => i.readAt)).toEqual([null, 100]);
    await s.markInboxRead(null, 200);
    expect((await s.getInbox()).map((i) => i.readAt)).toEqual([200, 100]);
    await s.clearInbox();
    expect(await s.getInbox()).toEqual([]);
  });

  it('ignores a malformed stored value', async () => {
    const s = createNotifyStore(memoryNotifyStorage({ notifyInbox: [{ nope: 1 }] }));
    expect(await s.getInbox()).toEqual([]);
  });
});

// Push handlers run concurrently (one per push event), so two pushes arriving together
// must not each read the old value and overwrite the other's write (B-M3: the bell lost a row).
describe('notifyStore concurrent updates', () => {
  /** Storage whose reads and writes take a turn of the event loop, as IndexedDB does. */
  const slowStorage = (): NotifyStorage => {
    const inner = memoryNotifyStorage();
    const later = <T>(fn: () => Promise<T>) => new Promise<T>((resolve, reject) => { setTimeout(() => { fn().then(resolve, reject); }, 0); });
    return { get: (k) => later(() => inner.get(k)), set: (k, v) => later(() => inner.set(k, v)), remove: (k) => later(() => inner.remove(k)) };
  };
  const row = (e: string, ts: number) => ({ e, t: 'tx_in', c: 'tx', d: 'home', walletId: 1, walletName: 'W', title: e, body: '', ts, readAt: null, needsYou: false });

  it('keeps every inbox row when pushes arrive together', async () => {
    const s = createNotifyStore(slowStorage());
    await Promise.all([s.addInbox(row('e1', 1)), s.addInbox(row('e2', 2)), s.addInbox(row('e3', 3))]);
    expect((await s.getInbox()).map((i) => i.e).sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('remembers every seen event, and a concurrent repeat is reported once as new', async () => {
    const s = createNotifyStore(slowStorage());
    const results = await Promise.all([s.markSeen('a', 1), s.markSeen('b', 1), s.markSeen('a', 2)]);
    expect(results).toEqual([false, false, true]);
    expect(await Promise.all([s.markSeen('a', 3), s.markSeen('b', 3)])).toEqual([true, true]);
  });

  it('a read mark does not undo a row added at the same time', async () => {
    const s = createNotifyStore(slowStorage());
    await s.addInbox(row('e1', 1));
    await Promise.all([s.markInboxRead('e1', 5), s.addInbox(row('e2', 2))]);
    const inbox = await s.getInbox();
    expect(inbox.map((i) => [i.e, i.readAt])).toEqual([['e2', null], ['e1', 5]]);
  });

  it('keeps every wallet and pending delete written together', async () => {
    const s = createNotifyStore(slowStorage());
    await Promise.all([s.setWallet(1, wallet('a'.repeat(32))), s.setWallet(2, wallet('b'.repeat(32)))]);
    expect(Object.keys(await s.getWallets()).sort()).toEqual(['1', '2']);
    await Promise.all([s.enqueueDelete({ kind: 'wallet', walletTag: 't1', enqueuedAt: 1 }), s.enqueueDelete({ kind: 'wallet', walletTag: 't2', enqueuedAt: 2 })]);
    expect(await s.getPendingDeletes()).toHaveLength(2);
  });

  it('removing sent deletes keeps one queued while they were in flight', async () => {
    const s = createNotifyStore(slowStorage());
    await s.enqueueDelete({ kind: 'wallet', walletTag: 't1', enqueuedAt: 1 });
    const sent = await s.getPendingDeletes();
    await s.enqueueDelete({ kind: 'wallet', walletTag: 't2', enqueuedAt: 2 });
    await s.removePendingDeletes(sent);
    expect(await s.getPendingDeletes()).toEqual([{ kind: 'wallet', walletTag: 't2', enqueuedAt: 2 }]);
  });

  it('a failed update does not block the next one', async () => {
    let fail = true;
    const inner = memoryNotifyStorage();
    const flaky: NotifyStorage = { get: inner.get, set: async (k, v) => { if (fail) { fail = false; throw new Error('quota'); } return inner.set(k, v); }, remove: inner.remove };
    const s = createNotifyStore(flaky);
    await Promise.all([s.addInbox(row('e1', 1)), s.addInbox(row('e2', 2))]);
    expect((await s.getInbox()).map((i) => i.e)).toEqual(['e2']);
  });
});

describe('vault request rows follow the request (GV-30)', () => {
  const V = 'c3'.repeat(32);
  const row = (e: string, t: string, proposalId: string, need?: string) => ({
    e, t, c: 'vault_proposal', d: 'vault', x: { vaultId: V, proposalId, ...(need ? { need } : {}) }, walletId: null, walletName: null, title: 'T', body: 'B', ts: 1, readAt: null, needsYou: true,
  });

  it('moves a push row out of Needs you, drops a reminder, and updates what a still-open request asks', async () => {
    const store = createNotifyStore(memoryNotifyStorage());
    await store.addInbox(row('p1', 'vault_proposal', 'aa'.repeat(16), 'sign'));
    await store.addInbox(row('r1', 'vault_reminder', 'aa'.repeat(16), 'sign'));
    await store.addInbox(row('p2', 'vault_proposal', 'bb'.repeat(16), 'sign'));
    await store.addInbox(row('r2', 'vault_reminder', 'bb'.repeat(16), 'sign'));
    await store.addInbox({ ...row('k', 'vault_proposal', ''), x: { vaultId: V, vaultTab: 'governance' } });
    await store.settleVaultRows(async () => new Map([[`${V}:${'bb'.repeat(16)}`, 'submit']]));
    const byE = new Map((await store.getInbox()).map((i) => [i.e, i]));
    expect(byE.get('p1')).toMatchObject({ needsYou: false, x: { vaultId: V, proposalId: 'aa'.repeat(16) } });
    expect(byE.get('p1')?.x).not.toHaveProperty('need');
    expect(byE.has('r1')).toBe(false);
    expect(byE.get('p2')).toMatchObject({ needsYou: true, x: { need: 'submit' } });
    // A reminder asks for a signature only.
    expect(byE.has('r2')).toBe(false);
    // A DRep key row names no request: left alone.
    expect(byE.get('k')?.needsYou).toBe(true);
  });

  it('keeps one Needs you row per request, the newest, and gives a row stored before `need` what it asks', async () => {
    const store = createNotifyStore(memoryNotifyStorage());
    await store.addInbox({ ...row('p1', 'vault_proposal', 'aa'.repeat(16), 'sign'), ts: 1 });
    await store.addInbox({ ...row('r1', 'vault_reminder', 'aa'.repeat(16), 'sign'), ts: 2 });
    await store.addInbox({ ...row('p2', 'vault_proposal', 'bb'.repeat(16)), ts: 1 });
    await store.settleVaultRows(async () => new Map([[`${V}:${'aa'.repeat(16)}`, 'sign'], [`${V}:${'bb'.repeat(16)}`, 'sign']]));
    const byE = new Map((await store.getInbox()).map((i) => [i.e, i]));
    expect(byE.get('r1')?.needsYou).toBe(true);
    expect(byE.get('p1')?.needsYou).toBe(false);
    expect(byE.get('p2')).toMatchObject({ needsYou: true, x: { need: 'sign' } });

    // A push after the reminder: the push is the row now, and the reminder goes.
    await store.addInbox({ ...row('p3', 'vault_proposal', 'aa'.repeat(16), 'sign'), ts: 3 });
    await store.settleVaultRows(async () => new Map([[`${V}:${'aa'.repeat(16)}`, 'sign'], [`${V}:${'bb'.repeat(16)}`, 'sign']]));
    const after = new Map((await store.getInbox()).map((i) => [i.e, i]));
    expect(after.get('p3')?.needsYou).toBe(true);
    expect(after.has('r1')).toBe(false);
  });

  it('changes nothing when what waits cannot be read, and does not ask when no row needs it', async () => {
    const store = createNotifyStore(memoryNotifyStorage());
    let asked = 0;
    await store.settleVaultRows(async () => { asked++; return new Map(); });
    expect(asked).toBe(0);
    await store.addInbox(row('p1', 'vault_proposal', 'aa'.repeat(16), 'sign'));
    await store.settleVaultRows(async () => null);
    expect((await store.getInbox())[0].needsYou).toBe(true);
  });

  it('never judges a row added while the answer was being read on that older answer', async () => {
    const store = createNotifyStore(memoryNotifyStorage());
    await store.addInbox(row('p1', 'vault_proposal', 'aa'.repeat(16), 'sign'));
    const settling = store.settleVaultRows(async () => new Map([[`${V}:${'aa'.repeat(16)}`, 'sign']]));
    const added = store.addInbox(row('p2', 'vault_proposal', 'bb'.repeat(16), 'sign'));
    await Promise.all([settling, added]);
    expect((await store.getInbox()).find((i) => i.e === 'p2')?.needsYou).toBe(true);
  });
});
