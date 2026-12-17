import { Blockchain, WalletType, type Wallet } from '@/models/types';
import { toWalletIdentity } from '@/db/walletIdentity';
import { fromB64url, toB64url } from './mpc/base64url';
import { openGpw2, SecretPurpose, sealGpw2 } from './secretEnvelope';
import { isHardwareWallet } from './walletAccount';
import { knownTransports } from './webauthnTransports';
export const WALLET_BACKUP_FORMAT = 'gero-wallet-backup-v1';
export const WALLET_BACKUP_LIMIT = 4 * 1024 * 1024;
const encoder = new TextEncoder();

export function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid wallet backup or changed selection');
}

/**
 * The shortest file password (owner's decision, 2026-12-16; it was 16). The file password is an
 * outer seal: every wallet inside is still locked with its own password or passkey, so it alone
 * restores nothing. What it does protect is the list of wallets and their public keys.
 */
export const WALLET_BACKUP_MIN_PASSWORD = 8;

export function validBackupPassword(value: string) {
  return value.length <= 256
    && Array.from(value.trim()).length >= WALLET_BACKUP_MIN_PASSWORD
    && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export type Kind = 'passkey' | 'password' | 'hardware' | 'google' | 'watch' | 'reference';
function hexCipher(text: unknown, overhead: number) {
  return typeof text === 'string' && text.length > 2 * overhead && text.length % 2 === 0 && /^[0-9a-f]+$/i.test(text);
}

// Check the shape of current Gero ciphertexts, without opening any of them.
// Unrecognised/legacy formats get an explicit reference-only row.
function envelope(text: string | undefined, purpose: number, expectedBytes?: number) {
  if (!text) return false;
  try {
    if (text.startsWith('gpw1.') && purpose === SecretPurpose.Mnemonic) {
      const bytes = fromB64url(text.slice(5));
      return bytes[0] === 1 && bytes.length > 69;
    }
    if (text.startsWith('gpw2.')) {
      const bytes = fromB64url(text.slice(5));
      return (
        bytes[0] === 2 &&
        bytes[1] === purpose &&
        bytes[2] === 1 &&
        (expectedBytes ? bytes.length === 71 + expectedBytes : bytes.length > 71)
      );
    }
    return (
      purpose === SecretPurpose.RootKey &&
      !!expectedBytes &&
      text.length === 2 * (60 + expectedBytes) &&
      hexCipher(text, 60)
    );
  } catch {
    return false;
  }
}

const rootSizes = new Map([
  [Blockchain.CARDANO, 96],
  [Blockchain.BITCOIN, 32],
  [Blockchain.MIDNIGHT, 64],
  [Blockchain.SOLANA, 64],
]);

export function walletBackupKind(w: Wallet): Kind {
  if (w.parentWalletId != null) return 'reference';
  if (w.type === WalletType.Google || w.encryptionMethod === 'mpc') return 'google';
  if (isHardwareWallet(w)) return 'hardware';
  if (w.type === WalletType.Watch) return 'watch';
  if (w.type !== WalletType.Normal) return 'reference';
  // These lengths match the root formats written by createNewWallet.
  const size = rootSizes.get(w.chain);
  if (!size) return 'reference';
  if (w.encryptionMethod === 'prf') {
    return w.webAuthnCredentialId &&
      hexCipher(w.prfEncryptedPrivateKey, 28) &&
      w.prfEncryptedPrivateKey?.length === 2 * (28 + size) &&
      (!w.prfEncryptedMnemonic || hexCipher(w.prfEncryptedMnemonic, 28))
      ? 'passkey'
      : 'reference';
  }
  return (!w.encryptionMethod || w.encryptionMethod === 'password') &&
    envelope(w.encryptedPrivateKey, SecretPurpose.RootKey, size) &&
    (!w.encryptedMnemonic || envelope(w.encryptedMnemonic, SecretPurpose.Mnemonic))
    ? 'password'
    : 'reference';
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid wallet archive or selection');
}

export type Issue =
  | 'duplicate'
  | 'occupied'
  | 'unsupported'
  | 'unavailable'
  | 'extraLock'
  | 'hardware'
  | 'watch'
  | 'google'
  | 'reference';
/** `eternl`: an Eternl software wallet's root key, still under its Eternl spending password. */
export type Entry = { rows: Wallet[]; issue?: Issue; eternl?: { rootPublic: string; protectedRoot: string } };
type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as JsonObject;
}
function label(value: unknown, max = 80): string {
  check(
    typeof value === 'string' && value.trim() && value.length <= max && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(value)
  );
  return value.trim();
}
export function id(value: unknown): number {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 0x7fffffff);
  return value;
}
export function parseWalletBackup(text: string, password: string): Entry[] {
  check(text.length <= WALLET_BACKUP_LIMIT && validBackupPassword(password));
  const file = object(JSON.parse(text));
  check(
    file['format'] === WALLET_BACKUP_FORMAT &&
      typeof file['sealed'] === 'string' &&
      file['sealed'].startsWith('gpw2.') &&
      Object.keys(file).length === 2
  );
  const encoded = file['sealed'].slice(5);
  check(toB64url(fromB64url(encoded)) === encoded);
  const bytes = openGpw2(file['sealed'], password, SecretPurpose.WalletBackup);
  try {
    return parsePayload(bytes);
  } finally {
    bytes.fill(0);
  }
}
function parsePayload(bytes: Uint8Array) {
  const payload = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  check(payload['format'] === WALLET_BACKUP_FORMAT && Array.isArray(payload['wallets']) && payload['wallets'].length);
  return parseWalletRecords(payload['wallets']);
}

// A malformed entry cannot take its valid siblings down with it.
// Entries that cannot be represented safely are disabled and never verified.
export function parseWalletRecords(items: unknown[]): Entry[] {
  const seen = new Set<number>();
  return items.map((value, index): Entry => {
    try {
      const item = object(value);
      const rootId = id(item['id']);
      const chain = label(item['chain']);
      const network = label(item['network']);
      const name = label(item['name']);
      const kind = label(item['kind']);
      check(Array.isArray(item['accounts']) && item['accounts'].length);
      const indices = new Set<number>();
      const memberIds = new Set<number>();
      const rows: Wallet[] = item['accounts'].map((value, position) => {
        const account = object(value);
        const accountId = id(account['id']);
        check(!seen.has(accountId) && !memberIds.has(accountId));
        memberIds.add(accountId);
        const accountIndex = account['accountIndex'];
        check(
          typeof accountIndex === 'number' &&
            Number.isInteger(accountIndex) &&
            accountIndex >= 0 &&
            accountIndex <= 0x7fffffff &&
            !indices.has(accountIndex)
        );
        indices.add(accountIndex);
        const accountName = label(account['name']);
        if (!position) check(rootId === accountId && name === accountName);
        // Never accept file-supplied parent pointers, settings, URLs, code,
        // balances, addresses or wallet records as database rows.
        return {
          id: accountId,
          name: accountName,
          chain,
          network,
          type: WalletType.Normal,
          accountIndex,
          publicKey:
            account['publicKey'] == null || (kind === 'watch' && account['publicKey'] === '')
              ? undefined
              : label(account['publicKey'], 8192),
          addressType:
            account['addressType'] == null || account['addressType'] === '' ? undefined : label(account['addressType']),
        };
      });
      if (kind === 'hardware') {
        const type = item['type'];
        if (type !== WalletType.Ledger && type !== WalletType.Trezor && type !== WalletType.Keystone)
          return { rows, issue: 'unsupported' };
        const derivation = object(item['accounts'][0])['trezorDerivationType'];
        if (derivation != null)
          check(type === WalletType.Trezor && typeof derivation === 'number' && [0, 1, 2].includes(derivation));
        for (const account of item['accounts']) {
          const value = object(account)['trezorDerivationType'];
          if (value != null) check(value === derivation);
        }
        for (const row of rows) {
          row.type = type;
          if (typeof derivation === 'number') row.trezorDerivationType = derivation;
        }
        // Hardware entries stay references until the actual device matches them.
        return { rows, issue: 'hardware' };
      }
      if (kind === 'google' || kind === 'watch' || kind === 'reference') return { rows, issue: kind };
      if (item['type'] !== WalletType.Normal) return { rows, issue: 'unsupported' };
      const root = rows[0];
      const protection = object(item['protection']);
      if (kind === 'passkey' && protection['encryptionMethod'] === 'prf') {
        // v1 intentionally contains no spending-password verifier. Do not
        // turn dual protection into a passkey-only wallet on restore.
        if (protection['requiresSpendingPassword'] !== false) return { rows, issue: 'extraLock' };
        const credential = label(protection['webAuthnCredentialId'], 2048);
        // Padded standard base64 only: that is what the wallet writes (arrayBufferToBase64 of
        // the credential's rawId) and the only form its readers decode (base64ToArrayBuffer).
        check(btoa(atob(credential)) === credential);
        root.webAuthnCredentialId = credential;
        // Only a hint of where to look: unknown names are dropped, and a missing or unusable
        // list leaves the browser's own picker (files written before 2.8.3 shipped have none).
        const transports = knownTransports(protection['webAuthnTransports']);
        if (transports) root.webAuthnTransports = transports;
        root.encryptionMethod = 'prf';
        root.prfEncryptedPrivateKey = label(protection['prfEncryptedPrivateKey'], 4096);
        if (protection['prfEncryptedMnemonic'])
          root.prfEncryptedMnemonic = label(protection['prfEncryptedMnemonic'], 8192);
      } else if (kind === 'password' && protection['encryptionMethod'] === 'password') {
        root.encryptionMethod = 'password';
        root.encryptedPrivateKey = label(protection['encryptedPrivateKey'], 4096);
        if (protection['encryptedMnemonic']) root.encryptedMnemonic = label(protection['encryptedMnemonic'], 8192);
      } else return { rows, issue: 'unsupported' };
      // A wallet imported from Eternl has its key but no recovery phrase, under either protection.
      // Every account of it keeps the mark: the restore list says so, and Add account (which reads
      // the phrase) is not offered on any of them (canAddAccounts).
      if (item['recoverySource'] === 'eternl' && chain === Blockchain.CARDANO && !root.prfEncryptedMnemonic && !root.encryptedMnemonic)
        for (const row of rows) row.recoverySource = 'eternl';
      const type = root.addressType;
      const validType =
        chain === Blockchain.BITCOIN
          ? ['segwit', 'taproot', 'legacy']
          : chain === Blockchain.CARDANO
            ? ['shelley']
            : chain === Blockchain.MIDNIGHT
              ? ['unshielded']
              : ['ed25519'];
      // Only a Cardano record can be whole without its recovery phrase (an Eternl passkey import
      // has none). Bitcoin and Midnight derive their keys from the phrase, so a record of any
      // other chain that lacks one could not be used after a restore.
      if (
        walletBackupKind(root) !== kind ||
        (type && !validType.includes(type)) ||
        (chain !== Blockchain.CARDANO && !root.prfEncryptedMnemonic && !root.encryptedMnemonic) ||
        rows.some(row => !toWalletIdentity(row).key || (row.addressType && row.addressType !== type)) ||
        (rows.length > 1 && root.accountIndex !== 0)
      )
        return { rows, issue: 'unsupported' };
      for (const row of rows) row.addressType = type ?? validType[0];
      // Reserve IDs only once the entire group is valid.
      for (const member of memberIds) seen.add(member);
      return { rows };
    } catch {
      return {
        issue: 'unsupported',
        rows: [{ id: -(index + 1), name: '', chain: '', network: '', type: WalletType.Normal }],
      };
    }
  });
}

export function encodeWalletRecords(records: unknown[], password: string): string {
  requireValid(validBackupPassword(password) && records.length > 0);
  const format = WALLET_BACKUP_FORMAT;
  const bytes = encoder.encode(JSON.stringify({ format, createdAt: new Date().toISOString(), wallets: records }));
  try {
    requireValid(bytes.length <= WALLET_BACKUP_LIMIT);
    const file = JSON.stringify({ format, sealed: sealGpw2(bytes, password, SecretPurpose.WalletBackup) });
    requireValid(file.length <= WALLET_BACKUP_LIMIT);
    // Verify the serialized file before initiating the browser download.
    const verified = openGpw2(JSON.parse(file).sealed, password, SecretPurpose.WalletBackup);
    try {
      requireValid(verified.length === bytes.length && verified.every((b, i) => b === bytes[i]));
      const parsed = parsePayload(verified);
      requireValid(parsed.length === records.length);
      parsed.forEach((entry, i) => {
        const source = object(records[i]);
        // Incomplete records have already been downgraded to references.
        if (source['kind'] === 'passkey' || source['kind'] === 'password') {
          requireValid(entry.rows[0].id === source['id'] && (!entry.issue || entry.issue === 'extraLock'));
        }
      });
    } finally {
      verified.fill(0);
    }
    return file;
  } finally {
    bytes.fill(0);
  }
}
