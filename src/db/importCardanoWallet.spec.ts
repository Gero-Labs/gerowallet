import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import { Network, type Wallet } from '@/models/types';
import { getAllWallets, getDb, DuplicateWalletError } from './gero-db';
import { insertCardanoImport, insertCardanoImports, type ProtectedImport } from './importCardanoWallet';
import { withGroupSecrets } from '@/shared/utils/walletAccount';

const example = (id = 1): ProtectedImport => ({
  id,
  name: 'Gero wallet ' + id,
  network: Network.PREVIEW,
  icon: 'cardano',
  accounts: [
    { index: 0, publicKey: 'xpub1fixture0' },
    { index: 7, publicKey: 'xpub1fixture7' },
  ],
  webAuthnCredentialId: 'fixture-device-' + id,
  webAuthnTransports: ['internal'],
  prfEncryptedPrivateKey: 'ab'.repeat(124),
});

beforeEach(async () => {
  await (await getDb()).table('wallets').clear();
});

describe('Cardano external recovery records', () => {
  it('writes only protected parent fields, with sparse children resolving the parent id', async () => {
    const data = { ...example(), password: 'untrusted', encryptedMnemonic: 'untrusted' };
    const [parentId, childId] = await insertCardanoImport(data);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(rows[parentId]).toMatchObject({
      id: 1,
      type: 'Normal',
      accountIndex: 0,
      recoverySource: 'eternl',
      encryptionMethod: 'prf',
      webAuthnTransports: ['internal'],
      publicKey: 'xpub1fixture0',
    });
    expect(rows[childId]).toMatchObject({ accountIndex: 7, parentWalletId: 1, publicKey: 'xpub1fixture7' });
    expect(rows[childId].prfEncryptedPrivateKey).toBeUndefined();
    expect(rows[childId].webAuthnCredentialId).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain('untrusted');
    expect(withGroupSecrets(rows[childId], rows)).toMatchObject({
      secretsWalletId: 1,
      prfEncryptedPrivateKey: data.prfEncryptedPrivateKey,
      accountIndex: 7,
    });
  });

  it('rejects a duplicate child without committing a new parent', async () => {
    await insertCardanoImport(example());
    const second = example(99);
    second.accounts[0].publicKey = 'xpub1different';
    await expect(insertCardanoImport(second)).rejects.toBeInstanceOf(DuplicateWalletError);
    expect(Object.keys(await getAllWallets())).toHaveLength(2);
  });

  it('never reallocates a colliding passkey id or overwrites a wallet', async () => {
    const competing = example();
    competing.accounts = [{ index: 0, publicKey: 'xpub1competing' }];
    const results = await Promise.allSettled([insertCardanoImport(example()), insertCardanoImport(competing)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      Object.values((await getAllWallets()) as Record<number, Wallet>).filter(r => !r.parentWalletId)
    ).toHaveLength(1);
  });

  it('rejects a missing parent, invalid ciphertext and aborted imports', async () => {
    const data = example();
    await expect(insertCardanoImport({ ...data, accounts: data.accounts.slice(1) })).rejects.toThrow();
    await expect(insertCardanoImport({ ...data, prfEncryptedPrivateKey: '' })).rejects.toThrow();
    const abort = new AbortController();
    abort.abort();
    await expect(insertCardanoImport(data, abort.signal)).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });

  it('reserves all parent ids before any children and keeps their display order', async () => {
    const first = example(100);
    const second = {
      ...example(101),
      webAuthnCredentialId: first.webAuthnCredentialId,
      accounts: first.accounts.map(a => ({ ...a, publicKey: a.publicKey + 'next' })),
    };
    const [a, b, childA, childB] = await insertCardanoImports([first, second]);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect([a, b]).toEqual([100, 101]);
    expect(rows[childA].parentWalletId).toBe(a);
    expect(rows[childB].parentWalletId).toBe(b);
    expect([a, childA, b, childB].map(id => rows[id].order)).toEqual([1, 2, 3, 4]);
  });

  it('rejects an empty batch, duplicate identity, mixed network and late id conflict atomically', async () => {
    const first = example();
    const same = { ...first, id: 2 };
    const other = { ...same, name: 'Other', accounts: [{ index: 0, publicKey: 'xpub1other' }] };
    await expect(insertCardanoImports([])).rejects.toThrow();
    await expect(insertCardanoImports([first, same])).rejects.toThrow();
    await expect(insertCardanoImports([first, { ...other, network: Network.MAINNET }])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
    await insertCardanoImport({ ...example(2), accounts: [{ index: 0, publicKey: 'xpub1collision' }] });
    await expect(insertCardanoImports([first, other])).rejects.toThrow();
    expect(Object.keys(await getAllWallets())).toEqual(['2']);
  });

  it('rejects invalid and duplicate names before writing any wallet', async () => {
    const a = example();
    for (const name of ['  ', 'A', 'A'.repeat(41), 'Safe\nname', 'prefix\u202Etxt', '\u200b\u200b\u200b']) {
      await expect(insertCardanoImport({ ...a, name })).rejects.toThrow();
    }
    const b = { ...a, id: 2, name: '  ' + a.name + ' ', accounts: [{ index: 0, publicKey: 'xpub1other' }] };
    await expect(insertCardanoImports([a, b])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });

  it('keeps child display names within profile limits without splitting an emoji', async () => {
    const name = 'A'.repeat(35) + '🌲' + '123';
    const [root, child] = await insertCardanoImport({ ...example(), name });
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(rows[root].name).toBe(name);
    expect(rows[child].name).toBe('A'.repeat(35) + ' · 7');
  });
});
