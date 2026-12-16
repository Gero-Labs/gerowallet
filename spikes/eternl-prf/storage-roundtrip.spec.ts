import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beginWalletRestore } from '@/modules/welcome/backup/restore';
import { listWalletBackups, sealWalletBackup } from '@/shared/utils/walletBackup';
import * as webauthn from '@/shared/utils/webauthn-prf';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllWallets, getDb } from '@/db/gero-db';
import { Network, type Wallet } from '@/models/types';
import { reviewBackup } from '@/modules/welcome/eternl/backup';
import { confirmAndSave, verifyAfterRestart } from '@/modules/welcome/eternl/storageCheck';

vi.mock('@/stores/geroStore', () => ({ default: { setWallets: vi.fn() } }));

// Only checked-in public Preview fixtures. The PRF provider and session
// lifetime are simulated. Dexie, authenticated encryption and Ed25519 are real.
const samples = {
  'public-batch': 'c6b8e867d32867177d1b614d6efee64f99ea0933660dd2145a3048dbac050ff4',
  'ui-protected-app': 'd930e7e300f926589ef316635b3209811bd9e8b5a491eb2928cd4c5d3f326e6c',
  'ui-protected-single': 'e2561eb36332fe265cf21a3bc4f0282c51c2eb0e07771d78d28ceb6920d251ec',
  'mismatched-account': 'c0440761c1492b65896d295d742c8087cc2b77efeb392c0051be4be4182c9ca3',
};
const signal = new AbortController().signal;
const credential = { id: 1, webAuthnCredentialId: 'Y3JlZGVudGlhbC1pZC1ieXRlcw==' };
const field = (value: string) => Object.assign(document.createElement('input'), { type: 'password', value });
const storageArea = () => {
  const store: Record<string, unknown> = {};
  return {
    get: async () => structuredClone(store),
    set: async (update: object) => Object.assign(store, structuredClone(update)),
  };
};
let storage: { local: ReturnType<typeof storageArea>; session: ReturnType<typeof storageArea> };
const output = vi.fn(async (id: string) => new Uint8Array(32).fill(11 + Number(id)).buffer);
vi.mock('@/modules/welcome/eternl/registration', () => ({ explicitPrf: (_: unknown, id: string) => output(id) }));

async function loadSample(name: keyof typeof samples) {
  const bytes = readFileSync('spikes/eternl-prf/fixtures/' + name + '.v2');
  const hash = createHash('sha256').update(bytes).digest('hex');
  expect(hash).toBe(samples[name]);
  const file = new File([Uint8Array.from(bytes)], 'sample.json');
  const input = field('TEST ONLY - synthetic file');
  const list = await reviewBackup(file, input, Network.PREVIEW, hash, signal);
  expect(input.value).toBe('');
  return list;
}

describe('Eternl V2 → Gero database → local message', () => {
  beforeEach(async () => {
    storage = { local: storageArea(), session: storageArea() };
    vi.stubGlobal('chrome', { storage });
    output.mockClear();
    await (await getDb()).table('wallets').clear();
  });
  afterEach(() => vi.unstubAllGlobals());
  it.each(['ui-protected-app', 'ui-protected-single'] as const)(
    'round trips %s through account 0 and 7',
    async name => {
      const [sample] = await loadSample(name);
      expect(sample.name).toBe('Public test vector');
      const input = field('TEST ONLY - synthetic spending');
      const protect = await sample.prepare([0, 7], 'cardano', credential);
      const protectedRecord = await protect(input);
      expect(input.value).toBe('');
      expect(await getAllWallets()).toEqual({});
      await confirmAndSave([protectedRecord], signal);
      const saved = Object.values((await getAllWallets()) as Record<number, Wallet>);
      expect(saved.map(row => row.name)).toEqual(['Public test vector', 'Public test vector · 7']);
      expect(saved.map(row => row.accountIndex)).toEqual([0, 7]);
      expect(saved.map(row => row.publicKey)).toEqual(sample.accounts.map(a => a.publicKey));
      expect(saved[1].parentWalletId).toBe(saved[0].id);
      expect(output).toHaveBeenCalledTimes(2);
      await expect(verifyAfterRestart(signal)).rejects.toThrow();
      expect(output).toHaveBeenCalledTimes(2);
      storage.session = storageArea();
      await expect(verifyAfterRestart(signal)).resolves.toMatchObject({
        signatureVerified: true,
        alteredMessageRejected: true,
        transactionSubmitted: false,
      });
      expect(output).toHaveBeenCalledTimes(3);
      await (await getDb()).table('wallets').update(saved[1].id, { publicKey: saved[0].publicKey });
      await expect(verifyAfterRestart(signal)).rejects.toThrow();
      expect(output).toHaveBeenCalledTimes(3);
    }
  );
  it('rejects a mismatched secondary account even if only #0 is selected', async () => {
    const [sample] = await loadSample('mismatched-account');
    const input = field('TEST ONLY - synthetic spending');
    const protect = await sample.prepare([0], 'cardano', credential);
    await expect(protect(input)).rejects.toMatchObject({ reason: 'mismatch' });
    expect(input.value).toBe('');

    expect(await getAllWallets()).toEqual({});
  });

  it('checks the passkey before password entry and allows retry with the same credential', async () => {
    const [one] = await loadSample('ui-protected-app');
    output.mockRejectedValueOnce(new Error('no-prf')).mockRejectedValueOnce(new Error('unavailable'));
    await expect(one.prepare([0], 'cardano', credential)).rejects.toMatchObject({ reason: 'unsupported' });
    await expect(one.prepare([0], 'cardano', credential)).rejects.toMatchObject({ reason: 'lookup' });
    await expect(one.prepare([0], 'cardano', credential)).resolves.toBeTypeOf('function');
    expect(await getAllWallets()).toEqual({});
  });
  it('reopens a restored Gero JSON batch in a fresh session with the same synthetic provider', async () => {
    const [first, second] = await loadSample('public-batch');
    const one = await first.prepare([0, 7], 'cardano', { ...credential, id: 41 });
    const two = await second.prepare([0, 7], 'cardano', { ...credential, id: 42 });
    await confirmAndSave(
      [await one(field('TEST ONLY - spending 1')), await two(field('TEST ONLY - spending 2'))],
      signal
    );
    const source = Object.values((await getAllWallets()) as Record<number, Wallet>);
    const choices = listWalletBackups(source);
    expect(choices).toHaveLength(2);
    const password = 'Public sample archive only';
    const json = sealWalletBackup(source, choices, password);
    // Model a clean destination inside fake-indexeddb. Keep the source
    // checkpoint to require identical account identities after restore.
    const db = await getDb();
    await db.table('wallets').clear();
    const inventory = vi.spyOn(Dexie, 'getDatabaseNames').mockResolvedValue([]);
    const provider = vi.spyOn(webauthn, 'evaluatePrfForWallet').mockImplementation(async (_, id) => output(id));
    try {
      const session = await beginWalletRestore(json, password, signal);
      expect(session.choices.map(c => c.issue)).toEqual([undefined, undefined]);
      for (const choice of session.choices) await session.verify(choice.index, '');
      await session.save(session.choices.map(c => c.index));
    } finally {
      inventory.mockRestore();
      provider.mockRestore();
    }
    db.close();
    await db.open();
    storage.session = storageArea();
    output.mockClear();
    await expect(verifyAfterRestart(signal)).resolves.toMatchObject({
      signatureVerified: true,
      alteredMessageRejected: true,
      transactionSubmitted: false,
    });
    expect(output.mock.calls).toEqual([['41'], ['42']]);
  });

  it('imports two roots together and checks every account after a fresh session', async () => {
    const [first, second, duplicate] = await loadSample('public-batch');
    expect(first.skipped).toBe(1);
    expect(first.name).toBe('Everyday');
    expect(second.name).toBe('Eternl 2');
    expect([first.duplicate, second.duplicate, duplicate.duplicate]).toEqual([false, false, true]);
    const protect1 = await first.prepare([0, 7], 'cardano', credential);
    const one = await protect1(field('TEST ONLY - spending 1'));
    const protect2 = await second.prepare([0, 7], 'cardano', { ...credential, id: 2 });
    const wrong = field('wrong public fixture value');
    await expect(protect2(wrong)).rejects.toMatchObject({ reason: 'password' });
    expect(wrong.value).toBe('');
    expect(await getAllWallets()).toEqual({});
    const two = await protect2(field('TEST ONLY - spending 2'));
    output.mockResolvedValueOnce(new Uint8Array(32).fill(12).buffer).mockRejectedValueOnce(new Error('unavailable'));
    await expect(confirmAndSave([one, two], signal)).rejects.toMatchObject({ reason: 'lookup' });
    expect(await getAllWallets()).toEqual({});
    await confirmAndSave([one, { ...two, name: 'Savings' }], signal);
    const rows = Object.values((await getAllWallets()) as Record<number, Wallet>);
    expect(rows).toHaveLength(4);
    expect(rows.map(row => row.name)).toEqual(['Everyday', 'Savings', 'Everyday · 7', 'Savings · 7']);
    // Editing a display name later must have no effect on PRF or signature verification.
    await (await getDb()).table('wallets').update(2, { name: 'Rainy day' });
    expect(rows.filter(w => w.parentWalletId).map(w => w.parentWalletId)).toEqual([1, 2]);
    expect(rows.filter(w => !w.parentWalletId).map(w => w.webAuthnCredentialId)).toEqual([
      credential.webAuthnCredentialId,
      credential.webAuthnCredentialId,
    ]);
    await expect(verifyAfterRestart(signal)).rejects.toThrow();
    storage.session = storageArea();
    output.mockClear();
    const progress = vi.fn();
    await expect(verifyAfterRestart(signal, progress)).resolves.toMatchObject({
      signatureVerified: true,
      alteredMessageRejected: true,
      transactionSubmitted: false,
    });
    expect(output.mock.calls).toEqual([['1'], ['2']]);
    expect(progress.mock.calls).toEqual([
      [1, 2],
      [2, 2],
    ]);
    await (await getDb()).table('wallets').delete(2);
    await expect(verifyAfterRestart(signal)).rejects.toThrow();
    expect(output).toHaveBeenCalledTimes(2);
  });
});
