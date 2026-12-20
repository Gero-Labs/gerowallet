import { describe, it, expect } from 'vitest';
import { Blockchain, Network, WalletType, type Wallet } from '@/models/types';
import { walletBackupKind, listWalletBackups, sealWalletBackup, validBackupPassword } from './walletBackup';
import { assertArgon2Params, GPW2_WRITE_PARAMS, openGpw2, sealGpw2Text, SecretPurpose } from './secretEnvelope';
import { parseWalletRecords } from './walletArchive';
import { knownTransports } from './webauthnTransports';

const password = 'Only for this synthetic archive';
function row(id: number, network: string, fields: Partial<Wallet> = {}): Wallet {
  return { id, name: 'Synthetic ' + id, publicKey: 'public-' + id, type: WalletType.Normal, chain: Blockchain.CARDANO, network, ...fields };
}
function fixture(): Wallet[] {
  return [
    row(7, Network.PREVIEW, { parentWalletId: 3, accountIndex: 8, publicKey: 'public-eight' }),
    row(1, Network.MAINNET, { encryptedPrivateKey: 'ab'.repeat(156), encryptionMethod: 'password' }),
    row(2, Network.PREPROD, { type: WalletType.Ledger }),
    row(3, Network.PREVIEW, {
      encryptionMethod: 'prf',
      recoverySource: 'eternl',
      webAuthnCredentialId: btoa('fixture'),
      prfEncryptedPrivateKey: 'cd'.repeat(124),
    }),
    row(4, Network.TESTNET, { chain: Blockchain.BITCOIN, type: WalletType.Watch, watchAddress: 'example-watch-only' }),
    row(5, Network.DEVNET, { chain: Blockchain.SOLANA, type: WalletType.Trezor }),
    row(6, Network.MAINNET, {
      type: WalletType.Google,
      encryptionMethod: 'mpc',
      mpcDeviceShare: 'never-copy',
      mpcDeviceShareNext: 'never-copy',
      userId: 'never-copy',
    }),
    row(8, Network.PREVIEW, { parentWalletId: 3, accountIndex: 2, publicKey: 'public-two' }),
    row(9, 'Stagenet', { chain: Blockchain.MIDNIGHT, encryptedPrivateKey: 'unknown-format' }),
  ];
}
function readTestFile(file: string) {
  const parsed = JSON.parse(file);
  expect(Object.keys(parsed).sort()).toEqual(['format', 'sealed']);
  expect(parsed.format).toBe('gero-wallet-backup-v1');
  const payload = JSON.parse(new TextDecoder().decode(openGpw2(parsed.sealed, password, SecretPurpose.WalletBackup)));
  expect(payload.format).toEqual(parsed.format);
  return payload.wallets;
}

describe('Gero profile exports', () => {
  it('lists every network independent of feature flags and sorts linked accounts by index', () => {
    const choices = listWalletBackups(fixture());
    expect(choices.map(w => w.network)).toEqual([
      'Mainnet',
      'Mainnet',
      'Devnet',
      'Preprod',
      'Preview',
      'Stagenet',
      'Testnet',
    ]);
    expect(choices.map(w => w.kind)).toEqual([
      'password',
      'google',
      'hardware',
      'hardware',
      'passkey',
      'reference',
      'watch',
    ]);
    expect(choices.find(w => w.id === 3)?.accounts).toEqual(['Synthetic 8', 'Synthetic 7']);
    expect(JSON.stringify(choices)).not.toMatch(/never-copy|prfEncrypted|encryptedPrivate|webAuthn|example-watch-only/);
  });
  it('keeps unrelated or orphaned accounts visible without inheriting a different parent', () => {
    const rows = [
      row(1, 'Mainnet'),
      row(2, 'Preprod', { parentWalletId: 1 }),
      row(3, 'Mainnet', { parentWalletId: 15 }),
    ];
    expect(listWalletBackups(rows).map(w => [w.id, w.kind])).toEqual([
      [1, 'reference'],
      [3, 'reference'],
      [2, 'reference'],
    ]);
  });
  it('backs up just the chosen wallets with all accounts and their original protections', () => {
    const rows = fixture();
    rows[1].encryptedMnemonic = sealGpw2Text('synthetic text', 'fixture only', SecretPurpose.Mnemonic);
    rows[3].prfSpendingPassword = 'never-copy';
    rows[0].encryptedPrivateKey = 'never-copy';
    const choice = listWalletBackups(rows).filter(w => [1, 3, 4].includes(w.id));
    const file = sealWalletBackup(rows, choice, password);
    expect(file).not.toMatch(/Preview|Mainnet|Testnet|Synthetic|example-watch-only|never-copy|cdcdcdcd/);
    const result = readTestFile(file);
    expect(result.map(w => w.id)).toEqual([1, 3, 4]);
    expect(result[0].protection).toEqual({
      encryptionMethod: 'password',
      encryptedPrivateKey: rows[1].encryptedPrivateKey,
      encryptedMnemonic: rows[1].encryptedMnemonic,
    });
    expect(result[1].recoverySource).toBe('eternl');
    expect(result[1].protection).toEqual({
      encryptionMethod: 'prf',
      webAuthnCredentialId: btoa('fixture'),
      prfEncryptedPrivateKey: rows[3].prfEncryptedPrivateKey,
      requiresSpendingPassword: true,
    });
    expect(result[1].accounts.map(a => a.accountIndex)).toEqual([0, 2, 8]);
    expect(result[2].accounts[0].watchAddress).toBe('example-watch-only');
    expect(JSON.stringify(result)).not.toContain('never-copy');
  });
  it.each([
    [Blockchain.CARDANO, Network.PREPROD, 96],
    [Blockchain.BITCOIN, Network.TESTNET, 32],
    [Blockchain.MIDNIGHT, Network.PREVIEW, 64],
    [Blockchain.SOLANA, Network.DEVNET, 64],
  ] as const)('recognizes both protection methods on %s %s and flags truncated data', (chain, network, size) => {
    const rows = [
      row(1, network, { chain, encryptedPrivateKey: '55'.repeat(size + 60) }),
      row(2, network, {
        chain,
        encryptionMethod: 'prf',
        webAuthnCredentialId: btoa('fixture'),
        prfEncryptedPrivateKey: 'aa'.repeat(size + 28),
      }),
      row(3, network, { chain, encryptedPrivateKey: '55'.repeat(size + 59) }),
      row(4, network, {
        chain,
        encryptionMethod: 'prf',
        webAuthnCredentialId: btoa('fixture'),
        prfEncryptedPrivateKey: 'aa'.repeat(size + 27),
      }),
    ];
    expect(rows.map(walletBackupKind)).toEqual(['password', 'passkey', 'reference', 'reference']);
  });
  it('exports watch, hardware, Google and unknown wallets as references only', () => {
    const rows = fixture();
    const selected = listWalletBackups(rows);
    const result = readTestFile(sealWalletBackup(rows, selected, password));
    expect(result).toHaveLength(7);
    expect(JSON.stringify(result)).not.toMatch(/never-copy|unknown-format|mpcDeviceShare|userId/);
    expect(result.filter(w => w.protection).map(w => w.id)).toEqual([1, 3]);
  });
  it('requires an explicit, unique selection and refuses stale names, missing or added accounts, and replaced keys', () => {
    const rows = fixture(),
      pick = listWalletBackups(rows).find(w => w.id === 3)!;
    expect(() => sealWalletBackup(rows, [], password)).toThrow();
    expect(() => sealWalletBackup(rows, [pick, pick], password)).toThrow();
    expect(() => listWalletBackups([...rows, rows[1]])).toThrow();
    expect(() => sealWalletBackup(rows.slice(1), [pick], password)).toThrow();
    expect(() =>
      sealWalletBackup([...rows, row(44, Network.PREVIEW, { parentWalletId: 3, accountIndex: 12 })], [pick], password)
    ).toThrow();
    rows[3].name = 'Renamed';
    expect(() => sealWalletBackup(rows, [pick], password)).toThrow();
    rows[3].name = 'Synthetic 3';
    rows[3].prfEncryptedPrivateKey = 'bc'.repeat(124);
    expect(() => sealWalletBackup(rows, [pick], password)).toThrow();
  });
  it('rejects short, whitespace-padded short and control-character passwords', () => {
    expect(validBackupPassword('       small       ')).toBe(false);
    expect(validBackupPassword('a'.repeat(16) + '\n')).toBe(false);
    // Eight characters is the minimum (it was 16 until 2026-12-16), counted in code points.
    expect(validBackupPassword('a'.repeat(7))).toBe(false);
    expect(validBackupPassword('a'.repeat(8))).toBe(true);
    expect(validBackupPassword('👍'.repeat(7))).toBe(false);
    expect(validBackupPassword('👍'.repeat(8))).toBe(true);
    expect(validBackupPassword(password)).toBe(true);
    expect(() => sealWalletBackup(fixture(), listWalletBackups(fixture()), 'short')).toThrow();
  });
  it('rejects wrong passwords, altered ciphertext and cross-purpose reuse', () => {
    const rows = fixture();
    const { sealed } = JSON.parse(sealWalletBackup(rows, listWalletBackups(rows), password));
    expect(() => openGpw2(sealed, 'wrong test password', SecretPurpose.WalletBackup)).toThrow();
    const changed = sealed.slice(0, -5) + (sealed.at(-5) === 'a' ? 'b' : 'a') + sealed.slice(-4);
    expect(() => openGpw2(changed, password, SecretPurpose.WalletBackup)).toThrow();
    expect(() => openGpw2(sealed, password, SecretPurpose.RootKey)).toThrow();
  });
  it('seals the file with the wallet envelope\'s own Argon2id cost, never a weaker one', () => {
    const rows = fixture();
    const { sealed } = JSON.parse(sealWalletBackup(rows, listWalletBackups(rows), password));
    // gpw2 header: version, purpose, KDF id, then t, m and p as big-endian uint32.
    const raw = Uint8Array.from(atob(sealed.slice('gpw2.'.length).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const view = new DataView(raw.buffer);
    expect(raw[1]).toBe(SecretPurpose.WalletBackup);
    const cost = { t: view.getUint32(3), m: view.getUint32(7), p: view.getUint32(11) };
    // The file can be attacked offline, so it must cost at least what a stored wallet secret costs.
    expect(cost).toEqual(GPW2_WRITE_PARAMS);
    expect(() => assertArgon2Params(cost)).not.toThrow();
  });
  it('keeps where a passkey lives, cleaned, so a restore can point the browser at it', () => {
    const rows = fixture();
    rows[3].webAuthnTransports = ['hybrid', 'internal', 'telepathy' as AuthenticatorTransport];
    const [entry] = readTestFile(sealWalletBackup(rows, listWalletBackups(rows).filter(w => w.id === 3), password));
    expect(entry.protection.webAuthnTransports).toEqual(['hybrid', 'internal']);
    expect(parseWalletRecords([entry])[0].rows[0].webAuthnTransports).toEqual(['hybrid', 'internal']);

    // A file without them (written before they were kept) or with nothing usable: no hint, the browser's own picker.
    for (const carried of [undefined, [], ['telepathy'], 'internal', [7, null]]) {
      const item = { ...entry, protection: { ...entry.protection, webAuthnTransports: carried } };
      const [parsed] = parseWalletRecords([item]);
      expect(parsed.issue).toBeUndefined();
      expect(parsed.rows[0].webAuthnTransports).toBeUndefined();
    }
    const plain = readTestFile(sealWalletBackup(fixture(), listWalletBackups(fixture()).filter(w => w.id === 3), password))[0];
    expect('webAuthnTransports' in plain.protection).toBe(false);
  });

  it('cleans a list of transports to the names WebAuthn knows, each once', () => {
    expect(knownTransports(['internal', 'usb', 'internal', 'smart-card', 'nfc', 'ble', 'hybrid'])).toEqual(['usb', 'nfc', 'ble', 'hybrid', 'internal']);
    expect(knownTransports(['INTERNAL', ' internal'])).toBeUndefined();
    expect(knownTransports(undefined)).toBeUndefined();
    expect(knownTransports({ 0: 'internal', length: 1 })).toBeUndefined();
  });
});
