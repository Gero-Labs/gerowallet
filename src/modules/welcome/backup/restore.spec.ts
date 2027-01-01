import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import * as bip39 from 'bip39';
import { WalletType, Blockchain, Network, type Wallet } from '@/models/types';
import { getAllWallets, getDb, initializeImportedWallets } from '@/db/gero-db';
import { deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';
import { featureFlagsStore as flags } from '@/stores/featureFlagsStore';
import * as walletDb from '@/db/wallet-db';
import Dexie from 'dexie';
import { encryptSecret } from '@/shared/utils/passwordSecret';
import { encryptWithPassword } from '@/shared/utils/crypto';
import { sealGpw2Text, SecretPurpose } from '@/shared/utils/secretEnvelope';
import { sealWalletBackup, listWalletBackups, WALLET_BACKUP_LIMIT } from '@/shared/utils/walletBackup';
import * as webauthn from '@/shared/utils/webauthn-prf';
import { verifyRestoreAccounts } from './verifyAccounts';
import { beginWalletRestore } from './restore';
import { accountXpub, cardanoAccountPath } from '@/shared/utils/walletAccount';
import { bech32 } from 'bech32';
import { createCipheriv, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decryptPrivateKey } from '@/shared/utils/crypto';
import { canAddAccounts, deriveSigningAccountKey } from '@/shared/utils/walletAccount';
import { EternlUnlockError } from '../eternl/softwareSeal';
import networks from '@/utils/networks';

// Published all-zero BIP39 test entropy. Never load a browser profile.
const password = 'synthetic wallet password';
const filePassword = 'synthetic archive password';
const id = 91;
const fakeOutput = () => new Uint8Array(32).fill(19).buffer;
const cred = btoa('synthetic credential');
const open = (file: string, pass = filePassword) => beginWalletRestore(file, pass, new AbortController().signal);
const pack = (rows: Wallet[]) => sealWalletBackup(rows, listWalletBackups(rows), filePassword);
let cardano: Wallet[], btc: Wallet, sol: Wallet, file: string;
beforeAll(async () => {
  await ready();
  const entropy = Buffer.alloc(32);
  const words = bip39.entropyToMnemonic('00'.repeat(32));
  const key = Bip32PrivateKey.fromBip39Entropy(entropy, '');
  const cipher = await webauthn.encryptPrivateKeyWithPrf(key.bytes(), cred, String(id), fakeOutput());
  const accounts = await deriveAccountXpubsFromMnemonic(words, [0, 7]);
  cardano = accounts.map((a, i) => ({
    id: id + i,
    name: i ? 'Account seven' : 'Everyday',
    chain: Blockchain.CARDANO,
    network: Network.PREVIEW,
    type: WalletType.Normal,
    publicKey: a.publicKey,
    accountIndex: a.accountIndex,
    addressType: 'shelley',
    ...(i
      ? { parentWalletId: id }
      : {
          encryptionMethod: 'prf' as const,
          prfEncryptedPrivateKey: cipher,
          webAuthnCredentialId: cred,
          recoverySource: 'eternl' as const,
        }),
  }));
  const { deriveBitcoinRootKey } = await import('@/chains/bitcoin/bitcoinKeyManager');
  const encryptedMnemonic = sealGpw2Text(words, password, SecretPurpose.Mnemonic);
  const software = async (
    id: number,
    name: string,
    chain: string,
    network: string,
    bytes: Uint8Array
  ): Promise<Wallet> => ({
    id,
    name,
    chain,
    network,
    type: WalletType.Normal,
    encryptionMethod: 'password',
    encryptedMnemonic,
    encryptedPrivateKey: encryptWithPassword(password, Buffer.from(bytes).toString('hex')),
    publicKey: (await deriveAccountXpubsFromMnemonic(words, [0], { chain, network }))[0].publicKey,
  });
  btc = await software(
    13,
    'Bitcoin test',
    Blockchain.BITCOIN,
    Network.TESTNET,
    deriveBitcoinRootKey(words).privateKey!
  );
  sol = await software(14, 'Solana dev', Blockchain.SOLANA, Network.DEVNET, bip39.mnemonicToSeedSync(words));
  file = pack([...cardano, btc, sol]);
});
beforeEach(async () => {
  await (await getDb()).table('wallets').clear();
  await (await getDb()).table('config').where('key').equals('gero.hardwareReconnect.v1').delete();
  vi.spyOn(flags, 'isSolanaEnabled').mockReturnValue(true);
  vi.spyOn(webauthn, 'evaluatePrfForWallet').mockImplementation(async () => fakeOutput());
});
afterEach(() => vi.restoreAllMocks());
/** 2.8.3's "reconnect later" rows; from 2.8.4 nothing from a file is kept. */
async function reminderRows() {
  return (await getDb()).table('config').where('key').equals('gero.hardwareReconnect.v1').count();
}

describe('Gero JSON restore', () => {
  it('verifies all selected wallets and commits protected groups together with sparse linked accounts', async () => {
    const restore = await open(file);
    expect(restore.choices.map(w => w.issue)).toEqual([undefined, undefined, undefined]);
    expect(JSON.stringify(restore.choices)).not.toMatch(/Encrypted|credential|privateKey|Mnemonic|xpub1/i);
    const picked = restore.choices.map(w => w.index);
    await expect(restore.save(picked)).rejects.toThrow();
    const first = restore.choices.find(w => w.passkey)!;
    await restore.verify(first.index, '');
    // The file does not say where the passkey lives: no hint, and what the prompt reveals is kept.
    expect(webauthn.evaluatePrfForWallet).toHaveBeenCalledWith(
      cred,
      String(id),
      undefined,
      expect.any(Function),
      expect.anything()
    );
    expect(await getAllWallets()).toEqual({});
    for (const w of restore.choices.filter(w => !w.passkey)) await restore.verify(w.index, password);
    await restore.save(picked);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(Object.values(rows)).toHaveLength(4);
    expect(rows[id]).toMatchObject({
      publicKey: cardano[0].publicKey,
      recoverySource: 'eternl',
      prfEncryptedPrivateKey: cardano[0].prfEncryptedPrivateKey,
    });
    const child = Object.values(rows).find(w => w.accountIndex === 7)!;
    expect(child).toMatchObject({ parentWalletId: id, publicKey: cardano[1].publicKey });
    expect(child.prfEncryptedPrivateKey).toBeUndefined();
    expect(Object.values(rows).find(w => w.chain === Blockchain.BITCOIN)).toMatchObject({
      publicKey: btc.publicKey,
      encryptedMnemonic: btc.encryptedMnemonic,
      xfp: expect.any(String),
    });
    expect(Object.values(rows).find(w => w.chain === Blockchain.SOLANA)?.publicKey).toBe(sol.publicKey);
    const repeat = await open(file);
    expect(repeat.choices.every(w => w.issue === 'duplicate')).toBe(true);
    await expect(repeat.verify(first.index, '')).rejects.toThrow();
  });
  it('keeps an occupied passkey ID and imports a renamed password subset without overwriting another wallet', async () => {
    await (await getDb())
      .table('wallets')
      .add({ id, name: btc.name, chain: 'Cardano', network: 'Mainnet', publicKey: 'existing' });
    const restore = await open(file);
    expect(restore.choices.find(w => w.passkey)).toMatchObject({ issue: undefined, rebind: true });
    const picked = restore.choices.find(w => w.chain === Blockchain.BITCOIN)!;
    expect(picked.name).toBe('Bitcoin test 2');
    await expect(restore.verify(picked.index, 'wrong')).rejects.toThrow();
    await expect(restore.save([picked.index])).rejects.toThrow();
    await restore.verify(picked.index, password);
    await restore.save([picked.index]);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(Object.values(rows)).toHaveLength(2);
    expect(rows[id].publicKey).toBe('existing');
    expect(Object.values(rows).find(w => w.name === picked.name)?.publicKey).toBe(btc.publicKey);
  });
  it('uses the original passkey to bind a copy to a free ID and keeps the existing wallet intact', async () => {
    const original = {
      id,
      name: 'Already here',
      chain: Blockchain.CARDANO,
      network: Network.MAINNET,
      publicKey: 'existing',
    };
    await (await getDb()).table('wallets').add(original);
    const evaluate = vi
      .mocked(webauthn.evaluatePrfForWallet)
      .mockImplementation(async (_credential, walletId) =>
        walletId === String(id) ? fakeOutput() : new Uint8Array(32).fill(29).buffer
      );
    const words = bip39.entropyToMnemonic('00'.repeat(32));
    const encrypted = await webauthn.encryptMnemonicWithPrf(words, cred, String(id), fakeOutput());
    const restore = await open(
      pack([{ ...cardano[0], recoverySource: undefined, prfEncryptedMnemonic: encrypted }, cardano[1]])
    );
    expect(restore.choices[0].rebind).toBe(true);
    await restore.verify(0, '');
    await restore.save([0]);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(rows[id]).toEqual(original);
    const parent = Object.values(rows).find(w => w.publicKey === cardano[0].publicKey)!;
    const child = Object.values(rows).find(w => w.publicKey === cardano[1].publicKey)!;
    expect(parent.id).not.toBe(id);
    expect(child.parentWalletId).toBe(parent.id);
    expect(parent.prfEncryptedPrivateKey).not.toBe(cardano[0].prfEncryptedPrivateKey);
    expect(parent.prfEncryptedMnemonic).not.toBe(encrypted);
    expect(evaluate.mock.calls.map(([credential, walletId]) => [credential, walletId])).toEqual([
      [cred, String(id)],
      [cred, String(parent.id)],
    ]);
    await expect(verifyRestoreAccounts([parent, child], '', new AbortController().signal)).resolves.toMatchObject({
      publicKeys: cardano.map(w => w.publicKey),
    });
  });
  it('leaves the old wallet and the selected batch untouched when the second confirmation is canceled', async () => {
    const original = {
      id,
      name: 'Already here',
      chain: Blockchain.CARDANO,
      network: Network.MAINNET,
      publicKey: 'existing',
    };
    await (await getDb()).table('wallets').add(original);
    const restore = await open(file);
    const first = restore.choices.find(w => w.passkey)!;
    const other = restore.choices.find(w => w.chain === Blockchain.BITCOIN)!;
    await restore.verify(other.index, password);
    const firstOutput = fakeOutput();
    vi.mocked(webauthn.evaluatePrfForWallet)
      .mockResolvedValueOnce(firstOutput)
      .mockRejectedValueOnce(new Error('Canceled'));
    await expect(restore.verify(first.index, '')).rejects.toThrow('Canceled');
    expect(new Uint8Array(firstOutput).every(b => b === 0)).toBe(true);
    await expect(restore.save([other.index, first.index])).rejects.toThrow();
    expect(Object.values(await getAllWallets())).toEqual([original]);
  });
  it('refuses to trust altered account identities, even in a correctly sealed file', async () => {
    const archive = pack([{ ...sol, publicKey: btc.publicKey }]);
    const restore = await open(archive);
    await expect(restore.verify(0, password)).rejects.toThrow();
    await expect(restore.save([0])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });
  it('blocks file corruption, mismatched passwords, oversized files and aborted imports', async () => {
    await expect(open(file, 'wrong synthetic file password')).rejects.toThrow();
    await expect(open(file.slice(0, -10))).rejects.toThrow();
    await expect(open(' '.repeat(WALLET_BACKUP_LIMIT + 1))).rejects.toThrow();
    const abort = new AbortController();
    const restore = await beginWalletRestore(file, filePassword, abort.signal);
    const choice = restore.choices.find(w => w.chain === Blockchain.SOLANA)!;
    await restore.verify(choice.index, password);
    abort.abort();
    await expect(restore.save([choice.index])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });
  it('rechecks duplicate identities inside the write transaction', async () => {
    const restore = await open(file);
    const choice = restore.choices.find(w => w.chain === Blockchain.BITCOIN)!;
    await restore.verify(choice.index, password);
    await (await getDb()).table('wallets').add({ ...btc, name: 'Another tab' });
    await expect(restore.save([choice.index])).rejects.toThrow();
    expect(Object.values(await getAllWallets())).toHaveLength(1);
  });
  it('shows references, retired networks and dual-protected entries without enabling them', async () => {
    const restore = await open(
      pack([
        { ...cardano[0], prfSpendingPassword: 'never-export' },
        { ...btc, network: 'Retired' },
        { ...sol, type: WalletType.Google },
        { ...sol, id: 18, type: WalletType.Ledger, publicKey: undefined },
        { ...sol, id: 19, type: WalletType.Watch },
      ])
    );
    expect(restore.choices.map(w => w.issue).sort()).toEqual([
      'extraLock',
      'google',
      'hardware',
      'unsupported',
      'watch',
    ]);
    for (const choice of restore.choices) await expect(restore.verify(choice.index, password)).rejects.toThrow();
    expect(webauthn.evaluatePrfForWallet).not.toHaveBeenCalled();
  });
  it('checks chain release flags on opening and again on commit', async () => {
    vi.mocked(flags.isSolanaEnabled).mockReturnValue(false);
    const blocked = await open(pack([btc, sol]));
    expect(Object.fromEntries(blocked.choices.map(w => [w.chain, w.issue]))).toEqual({ [Blockchain.BITCOIN]: undefined, [Blockchain.SOLANA]: 'unavailable' });
    vi.mocked(flags.isSolanaEnabled).mockReturnValue(true);
    vi.spyOn(flags, 'isSolanaMainnetEnabled').mockReturnValue(false);
    expect((await open(pack([{ ...sol, network: Network.MAINNET }]))).choices[0].issue).toBe('unavailable');
    const r = await open(pack([sol]));
    await r.verify(0, password);
    vi.mocked(flags.isSolanaEnabled).mockReturnValue(false);
    await expect(r.save([0])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
    vi.mocked(flags.isSolanaEnabled).mockReturnValue(true);
    await r.save([0]);
  });
  it('restores a Bitcoin Mainnet wallet with no flag', async () => {
    expect((await open(pack([{ ...btc, network: Network.MAINNET }]))).choices[0].issue).toBeUndefined();
  });
  it('round trips gpw1 with watch-only and malformed reference entries', async () => {
    const row = { ...btc, encryptedMnemonic: encryptSecret(bip39.entropyToMnemonic('00'.repeat(32)), password) };
    expect(row.encryptedMnemonic.startsWith('gpw1.')).toBe(true);
    const mixed = pack([
      row,
      { ...sol, id: 68, type: WalletType.Watch, publicKey: '' },
      { ...sol, id: 69, name: 'bad\\u202ename'.replace('\\u202e', '\u202e') },
    ]);
    const r = await open(mixed);
    expect(r.choices.some(w => w.issue === 'watch')).toBe(true);
    expect(r.choices.some(w => w.issue === 'unsupported')).toBe(true);
    const selected = r.choices.find(w => !w.issue)!;
    await r.verify(selected.index, password);
    await r.save([selected.index]);
    expect(Object.values(await getAllWallets())).toHaveLength(1);
  });
  it('rolls back every row without creating any settings database and allows a retry', async () => {
    const r = await open(pack([btc, sol]));
    for (const entry of r.choices) await r.verify(entry.index, password);
    const before = await Dexie.getDatabaseNames();
    const table = (await getDb()).table('wallets');
    let count = 0;
    const fail = () => {
      if (++count === 2) throw new Error('Synthetic write failure');
    };
    table.hook('creating', fail);
    try {
      await expect(r.save([0, 1])).rejects.toThrow();
    } finally {
      table.hook('creating').unsubscribe(fail);
    }
    expect(await getAllWallets()).toEqual({});
    expect(await Dexie.getDatabaseNames()).toEqual(before);
    await r.save([0, 1]);
    expect(Object.values(await getAllWallets())).toHaveLength(2);
  });
  it('retries failed settings on explicit startup repair and keeps reads pure', async () => {
    const r = await open(pack([btc]));
    await r.verify(0, password);
    const settings = vi.spyOn(walletDb, 'getDb').mockRejectedValueOnce(new Error('Settings unavailable'));
    await r.save([0]);
    expect(settings).toHaveBeenCalledOnce();
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(Object.values(rows)[0].pendingWalletDefaults).toBe(true);
    await getAllWallets();
    expect(settings).toHaveBeenCalledOnce();
    await initializeImportedWallets();
    const retried: Record<number, Wallet> = await getAllWallets();
    expect(Object.values(retried)[0].pendingWalletDefaults).toBeUndefined();
    const loaded = await walletDb.getDb(Object.values(retried)[0].id);
    expect((await loaded!.table('config').get('backup')).value).toBe(false);
  });

  it('points the passkey prompt where the file says the passkey lives, and keeps that on the restored wallet', async () => {
    const restore = await open(pack([{ ...cardano[0], webAuthnTransports: ['hybrid', 'internal'] }, cardano[1]]));
    await restore.verify(0, '');
    expect(webauthn.evaluatePrfForWallet).toHaveBeenCalledWith(cred, String(id), ['hybrid', 'internal'], undefined, expect.anything());
    await restore.save([0]);
    const rows: Record<number, Wallet> = await getAllWallets();
    // Found by key: an earlier test's wallet database can make the original ID occupied, and the copy then gets a new one.
    const parent = Object.values(rows).find(w => w.publicKey === cardano[0].publicKey)!;
    expect(parent.webAuthnTransports).toEqual(['hybrid', 'internal']);
    const child = Object.values(rows).find(w => w.accountIndex === 7)!;
    expect(child.webAuthnTransports).toBeUndefined();
  });

  it('keeps what the prompt revealed when the file did not say where the passkey lives', async () => {
    vi.mocked(webauthn.evaluatePrfForWallet).mockImplementation(async (_credential, _walletId, _transports, learned) => {
      learned?.(['internal']);
      return fakeOutput();
    });
    const restore = await open(pack(cardano));
    await restore.verify(0, '');
    await restore.save([0]);
    const rows: Record<number, Wallet> = await getAllWallets();
    expect(Object.values(rows).find(w => w.publicKey === cardano[0].publicKey)!.webAuthnTransports).toEqual(['internal']);
  });

  it('confirms a copy bound to a new ID at the same place as the first prompt', async () => {
    await (await getDb()).table('wallets').add({ id, name: 'Already here', chain: Blockchain.CARDANO, network: Network.MAINNET, publicKey: 'existing' });
    const evaluate = vi.mocked(webauthn.evaluatePrfForWallet).mockImplementation(async (_credential, _walletId, _transports, learned) => {
      learned?.(['internal']);
      return fakeOutput();
    });
    const restore = await open(pack(cardano));
    await restore.verify(0, '');
    expect(evaluate.mock.calls.map(([, , transports, learned]) => [transports, typeof learned])).toEqual([
      [undefined, 'function'],
      [['internal'], 'undefined'],
    ]);
  });
});

function ledgerRows(): Wallet[] {
  return cardano.map(({ id, name, chain, publicKey, accountIndex, parentWalletId }) => ({
    id,
    name,
    chain,
    publicKey,
    accountIndex,
    parentWalletId,
    network: Network.MAINNET,
    type: WalletType.Ledger,
  }));
}

function simulatedDevice() {
  const accounts = ledgerRows().map(row => {
    const raw = Buffer.from(bech32.fromWords(bech32.decode(row.publicKey!, 128).words)).toString('hex');
    return accountXpub(raw.slice(0, 64), raw.slice(64), cardanoAccountPath(row.accountIndex!));
  });
  return { publicKey: accounts[0].publicKey, keys: accounts[0].keys, accounts, btSupported: false };
}

function fromEternl(signType = 'ledger', badPath = false, extraAccounts: object[] = []) {
  const networkId = 'mainnet';
  const accountList = [
    ...ledgerRows()
      .reverse()
      .map(w => ({
        signType,
        id: String(w.id),
        path: [1852, 1815, w.accountIndex],
        pub: w.publicKey,
      })),
    ...extraAccounts.map((extra, i) => ({ signType, id: 'extra-' + i, pub: 'not read', ...extra })),
  ];
  const entry = {
    wallet: { signType, networkId, accountList },
    settings: { networkId, name: 'My device' },
    accountList: accountList.map((a, i) => ({
      account: badPath && !i ? { ...a, path: [1852, 1815, 1] } : a,
      settings: { id: a.id, networkId, name: 'Travel' },
    })),
  };
  const data = {
    version: 'v2.3.5',
    network: networkId,
    wallets: [
      entry,
      { wallet: { signType: 'mnemonic', rootKey: 'ignored data' } },
      { wallet: { signType: 'readonly' } },
    ],
  };
  // Deterministic test envelope over synthetic public records only.
  const salt = Buffer.alloc(32, 7),
    nonce = Buffer.alloc(12, 8);
  const cipher = createCipheriv('chacha20-poly1305', pbkdf2Sync(filePassword, salt, 210012, 32, 'sha512'), nonce, {
    authTagLength: 16,
  });
  const bytes = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return 'ETERNL_V2:' + Buffer.concat([salt, nonce, cipher.getAuthTag(), bytes]).toString('hex');
}

describe('Hardware wallet restoration with simulated devices', () => {
  beforeEach(() => {
    vi.spyOn(flags, 'isMultiAccountEnabled').mockReturnValue(true);
  });
  it('matches every Ledger account before saving, with no path, partial account or password fallback', async () => {
    const r = await open(pack(ledgerRows()));
    expect(r.choices[0]).toMatchObject({
      hardware: WalletType.Ledger,
      issue: undefined,
      accounts: [{ index: 0 }, { index: 7 }],
    });
    await expect(r.verify(0, password)).rejects.toThrow();
    const device = simulatedDevice();
    expect(() => r.reconnect(0, { ...device, publicKey: device.accounts[1].publicKey })).toThrow();
    expect(() => r.reconnect(0, { ...device, accounts: [device.accounts[0]] })).toThrow();
    expect(() =>
      r.reconnect(0, {
        ...device,
        accounts: [device.accounts[0], { ...device.accounts[1], publicKey: device.publicKey }],
      })
    ).toThrow();
    expect(() =>
      r.reconnect(0, { ...device, accounts: [device.accounts[0], { ...device.accounts[1], keys: device.keys }] })
    ).toThrow();
    await expect(r.save([0])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
    r.reconnect(0, device);
    expect(await getAllWallets()).toEqual({});
    await r.save([0]);
    const saved = Object.values<Wallet>(await getAllWallets());
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({
      type: WalletType.Ledger,
      name: 'Everyday',
      network: Network.MAINNET,
      accountIndex: 0,
      keys: device.keys,
    });
    expect(saved[1]).toMatchObject({
      name: 'Account seven',
      accountIndex: 7,
      parentWalletId: saved[0].id,
      keys: device.accounts[1].keys,
    });
    expect(JSON.stringify(saved)).not.toMatch(/privateKey|mnemonic|webAuthn|credential|encrypted/i);
    expect((await open(pack(saved))).choices[0].issue).toBe('duplicate');
    expect(webauthn.evaluatePrfForWallet).not.toHaveBeenCalled();
  });
  it('keeps nothing from the file when a device is not reconnected, and needs the file again later', async () => {
    const file = fromEternl();
    await expect(open(file, 'wrong file password')).rejects.toThrow();
    const r = await open(file);
    // The synthetic software wallet carries no root key, so it cannot be imported.
    expect(r.choices.map(w => w.issue)).toEqual([undefined, 'unsupported', 'watch']);
    expect(r.choices[0]).toMatchObject({
      name: 'My device',
      hardware: 'Ledger',
      accounts: [{ index: 0 }, { index: 7, name: 'Travel' }],
    });
    expect('later' in r).toBe(false);
    // A device that was not reconnected cannot be saved, and nothing about it is stored.
    await expect(r.save([0])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
    expect(await reminderRows()).toBe(0);
    const again = await open(file);
    again.reconnect(0, simulatedDevice());
    await again.save([0]);
    expect(await reminderRows()).toBe(0);
    expect(Object.values<Wallet>(await getAllWallets()).map(w => w.name)).toEqual(['My device', 'Travel']);
  });
  it('writes software and reconnected hardware wallets atomically, and keeps no reminder', async () => {
    const r = await open(pack([...ledgerRows(), btc]));
    const hw = r.choices.find(w => w.hardware)!;
    const sw = r.choices.find(w => !w.hardware)!;
    await expect(r.save([sw.index, hw.index])).rejects.toThrow();
    await r.verify(sw.index, password);
    r.reconnect(hw.index, simulatedDevice());
    const table = (await getDb()).table('wallets');
    const fail = () => {
      throw Error('simulated quota');
    };
    table.hook('creating', fail);
    try {
      await expect(r.save([sw.index, hw.index])).rejects.toThrow();
    } finally {
      table.hook('creating').unsubscribe(fail);
    }
    expect(await getAllWallets()).toEqual({});
    await r.save([sw.index, hw.index]);
    expect(Object.values(await getAllWallets())).toHaveLength(3);
    expect(await reminderRows()).toBe(0);
  });
  it('lists an Eternl device wallet it cannot check as that device, to pair directly, and keeps nothing of it', async () => {
    // Mismatched paths between the two account lists, and an account under a script.
    const refused = [
      [fromEternl('ledger', true), WalletType.Ledger],
      [fromEternl('trezor', false, [{ path: [1852, 1815, 3], paymentScript: {} }]), WalletType.Trezor],
    ] as const;
    for (const [file, device] of refused) {
      const r = await open(file);
      expect(r.choices[0]).toMatchObject({
        name: 'My device',
        issue: 'hardware',
        hardware: device,
        chain: Blockchain.CARDANO,
        network: Network.MAINNET,
        accounts: [],
      });
      expect(JSON.stringify(r.choices[0])).not.toMatch(/xpub/);
      expect(() => r.reconnect(0, simulatedDevice())).toThrow();
      await expect(r.verify(0, password)).rejects.toThrow();
      await expect(r.save([0])).rejects.toThrow();
      expect(await getAllWallets()).toEqual({});
    }
  });
  it('leaves an Eternl device wallet\'s 1854 multisig account out and reconnects its 1852 accounts', async () => {
    const r = await open(fromEternl('ledger', false, [{ path: [1854, 1815, 0] }]));
    expect(r.choices[0]).toMatchObject({
      hardware: WalletType.Ledger,
      issue: undefined,
      accounts: [{ index: 0 }, { index: 7, name: 'Travel' }],
    });
    r.reconnect(0, simulatedDevice());
    await r.save([0]);
    const saved = Object.values<Wallet>(await getAllWallets());
    expect(saved.map(w => w.accountIndex)).toEqual([0, 7]);
    expect(saved.every(w => w.type === WalletType.Ledger)).toBe(true);
    // Only a multisig account is passed over: one multisig and one scripted account still refuse the wallet.
    const mixed = await open(fromEternl('ledger', false, [{ path: [1854, 1815, 0] }, { path: [1852, 1815, 3], stakeScript: {} }]));
    expect(mixed.choices[0]).toMatchObject({ issue: 'hardware', hardware: WalletType.Ledger, accounts: [] });
  });
  it('refuses unsupported networks, groups and device derivations', async () => {
    const rows = ledgerRows();
    expect((await open(pack([{ ...rows[0], network: Network.PREVIEW }]))).choices[0].issue).toBe('unavailable');
    const r = await open(pack(rows.map(w => ({ ...w, type: WalletType.Trezor, trezorDerivationType: 1 }))));
    expect(() => r.reconnect(0, { ...simulatedDevice(), trezorDerivationType: 0 })).toThrow();
    r.reconnect(0, { ...simulatedDevice(), trezorDerivationType: 1 });
    vi.mocked(flags.isMultiAccountEnabled).mockReturnValue(false);
    await expect(r.save([0])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });
  it.each(['trezor', 'keystone'])('matches %s public account metadata from Eternl', async signType => {
    const r = await open(fromEternl(signType));
    r.reconnect(0, {
      ...simulatedDevice(),
      ...(signType === 'trezor' ? { trezorDerivationType: 2 } : { xfp: 'abcd1209', firmwareVersion: '2.0.1' }),
    });
    await r.save([0]);
    const saved = Object.values<Wallet>(await getAllWallets());
    expect(saved).toHaveLength(2);
    for (const w of saved)
      expect(w).toMatchObject(
        signType === 'trezor'
          ? { type: WalletType.Trezor, trezorDerivationType: 2 }
          : { type: WalletType.Keystone, xfp: 'abcd1209', firmwareVersion: '2.0.1' }
      );
  });
  it('guides enabled Bitcoin testnet and Solana devnet hardware wallets through their own network paths', async () => {
    const usb = [btc, sol].map(({ id, chain, network, publicKey, name }) => ({
      id,
      chain,
      network,
      publicKey,
      name,
      type: WalletType.Ledger,
    }));
    const r = await open(pack(usb));
    expect(r.choices.map(w => w.issue)).toEqual([undefined, undefined]);
    const bitcoin = r.choices.find(w => w.chain === Blockchain.BITCOIN)!;
    const solana = r.choices.find(w => w.chain === Blockchain.SOLANA)!;
    const account = (publicKey: string, path: string) => ({
      accountIndex: 0,
      publicKey,
      keys: [{ publicKey, path, chainCode: '' }],
      btSupported: false,
    });
    expect(() => r.reconnect(bitcoin.index, account(btc.publicKey!, "m/84'/0'/0'"))).toThrow();
    r.reconnect(bitcoin.index, account(btc.publicKey!, "m/84'/1'/0'"));
    const exported = account(sol.publicKey!, "m/44'/501'/0'/0'");
    r.reconnect(solana.index, { ...exported, accounts: [exported] });
    await r.save([bitcoin.index, solana.index]);
    const rows = Object.values<Wallet>(await getAllWallets());
    expect(rows.map(w => w.network)).toEqual([Network.TESTNET, Network.DEVNET]);
    expect(rows.every(w => w.type === WalletType.Ledger && !w.encryptedPrivateKey)).toBe(true);
  });
  it('handles repeated device groups only once and ignores details not allowed in hardware records', async () => {
    const [first] = ledgerRows();
    const r = await open(pack([first, { ...first, id: 300, name: 'Second copy' }]));
    expect(r.choices.map(w => w.issue)).toEqual([undefined, 'repeated']);
    // The group is account #0 alone, so the device read is too.
    const device = simulatedDevice();
    const single = { ...device, accounts: device.accounts.slice(0, 1) };
    expect(() => r.reconnect(1, single)).toThrow();
    r.reconnect(0, single);
    await r.save([0]);
    expect(Object.values<Wallet>(await getAllWallets()).map(w => w.name)).toEqual([first.name]);
    expect(await reminderRows()).toBe(0);
  });
  it('aborts a connection without adding a wallet or reminder', async () => {
    const abort = new AbortController();
    const r = await beginWalletRestore(pack(ledgerRows()), filePassword, abort.signal);
    abort.abort();
    expect(() => r.reconnect(0, simulatedDevice())).toThrow();
    await expect(r.save([0])).rejects.toThrow();
    expect(await reminderRows()).toBe(0);
    expect(await getAllWallets()).toEqual({});
  });
});

// Made by the real Eternl 2.3.5 extension from a synthetic wallet in an empty offline Preview
// profile (spikes/eternl-prf/README.md): Export Data with one software wallet, CIP-1852 accounts
// 0 and 7 and a CIP-1854 companion. The passwords are public test values; never fund it.
const eternlFixture = (name: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../spikes/eternl-prf/fixtures', name + '.v2'), 'utf8');
const eternlFilePassword = 'TEST ONLY - synthetic file';
const eternlSpending = 'TEST ONLY - synthetic spending';
const newPassword = 'Synthetic-test-1';

describe('Eternl software wallets', () => {
  const stored = async () => Object.values<Wallet>(await getAllWallets()).sort((a, b) => (a.accountIndex ?? 0) - (b.accountIndex ?? 0));
  const eternlChoice = async () => {
    const r = await open(eternlFixture('ui-protected-app'), eternlFilePassword);
    const index = r.choices.findIndex(c => c.eternl);
    expect(index).toBeGreaterThanOrEqual(0);
    return { r, index, choice: r.choices[index] };
  };

  it('lists the wallet with its accounts, no phrase and nothing to reconnect', async () => {
    const { choice } = await eternlChoice();
    expect(choice).toMatchObject({ eternl: true, noPhrase: true, passkey: false, chain: Blockchain.CARDANO, network: Network.PREVIEW });
    expect(choice.issue).toBeUndefined();
    expect(choice.hardware).toBeUndefined();
    expect(choice.accounts.map(a => a.index)).toEqual([0, 7]);
    expect(JSON.stringify(choice)).not.toMatch(/xprv|xpub/);
  });

  it('imports under a new spending password: the stored key opens with it and derives the accounts', async () => {
    const { r, index } = await eternlChoice();
    await expect(r.importEternl(index, 'not the spending password', { kind: 'password', password: newPassword })).rejects.toMatchObject({
      reason: 'password',
    });
    await expect(r.importEternl(index, eternlSpending, { kind: 'password', password: 'weak' })).rejects.toThrow();
    await expect(r.save([index])).rejects.toThrow();
    await r.importEternl(index, eternlSpending, { kind: 'password', password: newPassword });
    await r.save([index]);
    const rows = await stored();
    expect(rows.map(w => w.accountIndex)).toEqual([0, 7]);
    const [root, child] = rows;
    expect(root).toMatchObject({ type: WalletType.Normal, encryptionMethod: 'password', recoverySource: 'eternl', network: Network.PREVIEW });
    expect(root.encryptedMnemonic).toBeUndefined();
    expect(child).toMatchObject({ parentWalletId: root.id, encryptionMethod: 'password' });
    expect(child.encryptedPrivateKey).toBeUndefined();
    const key = Bip32PrivateKey.fromBytes(decryptPrivateKey(root.encryptedPrivateKey!, newPassword));
    for (const row of rows) expect(() => deriveSigningAccountKey(key, row.accountIndex!, row.publicKey!)).not.toThrow();
    expect(() => decryptPrivateKey(root.encryptedPrivateKey!, eternlSpending)).toThrow();
  });

  it('lists an imported wallet first, with its network avatar and a new-wallet mark', async () => {
    const db = await getDb();
    await db.table('wallets').add({ name: 'Already here', chain: Blockchain.BITCOIN, network: Network.MAINNET, order: -3, icon: 'orange' });
    const { r, index } = await eternlChoice();
    await r.importEternl(index, eternlSpending, { kind: 'password', password: newPassword });
    await r.save([index]);
    const rows = (await stored()).filter(w => w.name !== 'Already here');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      // The colour key wallet setup stores, never an asset URL the avatar cannot draw.
      expect(row.icon).toBe(networks.resolveIconColor(row.chain, row.network));
      expect(row.newlyAdded).toBe(true);
      expect(row.order).toBeLessThan(-3);
    }
    const [root, child] = rows;
    expect(root.order!).toBeLessThan(child.order!);
  });
  it('marks every account, offers no Add account on any, and keeps both through a Gero backup and restore', async () => {
    const { r, index } = await eternlChoice();
    await r.importEternl(index, eternlSpending, { kind: 'password', password: newPassword });
    await r.save([index]);
    const imported = await stored();
    expect(imported.map(w => w.recoverySource)).toEqual(['eternl', 'eternl']);
    expect(imported.map(w => canAddAccounts(w))).toEqual([false, false]);
    // Back the wallet up as Gero does, empty the profile, restore it from the file.
    const backup = sealWalletBackup(imported, listWalletBackups(imported), filePassword);
    await (await getDb()).table('wallets').clear();
    const again = await open(backup);
    const choice = again.choices.findIndex(c => !c.issue);
    expect(again.choices[choice]).toMatchObject({ noPhrase: true, passkey: false });
    await again.verify(choice, newPassword);
    await again.save([choice]);
    const restored = await stored();
    expect(restored.map(w => w.recoverySource)).toEqual(['eternl', 'eternl']);
    expect(restored.map(w => canAddAccounts(w))).toEqual([false, false]);
    expect(restored[0].encryptedMnemonic).toBeUndefined();
  });

  it('imports under a new passkey bound to the stored wallet id, and a wrong Eternl password makes no passkey', async () => {
    const register = vi
      .spyOn(webauthn, 'registerWebAuthnCredentialWithPrf')
      .mockImplementation(async () => ({ credentialId: cred, prfEnabled: true, prfOutput: fakeOutput(), transports: ['internal'] }));
    const { r, index } = await eternlChoice();
    const failure = r.importEternl(index, 'not the spending password', { kind: 'passkey' });
    await expect(failure).rejects.toBeInstanceOf(EternlUnlockError);
    expect(register).not.toHaveBeenCalled();
    await r.importEternl(index, eternlSpending, { kind: 'passkey' });
    expect(register).toHaveBeenCalledTimes(1);
    const walletId = Number(register.mock.calls[0][0]);
    await r.save([index]);
    const [root, child] = await stored();
    expect(root).toMatchObject({
      id: walletId,
      encryptionMethod: 'prf',
      recoverySource: 'eternl',
      webAuthnCredentialId: cred,
      webAuthnTransports: ['internal'],
    });
    expect(root.prfEncryptedPrivateKey).toMatch(/^[a-f0-9]{248}$/);
    expect(root.encryptedPrivateKey).toBeUndefined();
    expect(child.parentWalletId).toBe(walletId);
    const key = Bip32PrivateKey.fromBytes(
      await webauthn.decryptPrivateKeyWithPrf(root.prfEncryptedPrivateKey!, cred, String(walletId), fakeOutput())
    );
    expect(() => deriveSigningAccountKey(key, 0, root.publicKey!)).not.toThrow();
  });

  it('refuses a key that does not derive the accounts the file lists', async () => {
    const r = await open(eternlFixture('mismatched-account'), eternlFilePassword);
    const index = r.choices.findIndex(c => c.eternl);
    expect(index).toBeGreaterThanOrEqual(0);
    await expect(r.importEternl(index, eternlSpending, { kind: 'password', password: newPassword })).rejects.toMatchObject({
      reason: 'mismatch',
    });
    await expect(r.save([index])).rejects.toThrow();
    expect(await getAllWallets()).toEqual({});
  });

  it('marks a wallet this profile already has as a duplicate, and keeps it untouched', async () => {
    const first = await eternlChoice();
    await first.r.importEternl(first.index, eternlSpending, { kind: 'password', password: newPassword });
    await first.r.save([first.index]);
    const before = await stored();
    const { choice } = await eternlChoice();
    expect(choice.issue).toBe('duplicate');
    expect(await stored()).toEqual(before);
  });
});
