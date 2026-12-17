// Moves one Eternl software wallet into Gero. Its root key arrives encrypted under the wallet's
// Eternl spending password; it is opened here, in the extension page, checked against the
// accounts the backup lists, sealed under the user's new Gero protection and wiped. The open
// key is never returned, stored, logged or sent to the background: only the sealed text leaves.
import { bech32 } from 'bech32';
import { ready } from '@cardano-sdk/crypto';
import { sealKeySecret } from '@/shared/utils/secretWriters';
import { SecretPurpose } from '@/shared/utils/secretEnvelope';
import { withinV2 } from './envelope';
import { matchAccounts } from './accountMatch';

/** The two values an Eternl backup keeps for a software wallet's root key. */
export interface EternlRoot {
  /** `xpub1…` of the root key, as the file states it (untrusted until checked). */
  rootPublic: string;
  /** The root key's `xprv1…`, encrypted under the wallet's Eternl spending password. */
  protectedRoot: string;
}

export type EternlAccount = { index: number; publicKey: string };

/** Seals the 96-byte root key for Gero. Must not keep a reference to the bytes. */
export type EternlSeal = (rootKey: Uint8Array) => Promise<string>;

export class EternlUnlockError extends Error {
  constructor(readonly reason: 'password' | 'mismatch') {
    super(reason);
    this.name = 'EternlUnlockError';
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

async function open<T>(root: EternlRoot, accounts: EternlAccount[], eternlPassword: string, use: (key: Uint8Array) => T) {
  await ready();
  let opened = false;
  return withinV2(root.protectedRoot, { value: eternlPassword }, plain => {
    opened = true;
    const decoded = bech32.decode(utf8.decode(plain), 240);
    const key = Uint8Array.from(bech32.fromWords(decoded.words));
    decoded.words.fill(0);
    try {
      if (decoded.prefix !== 'xprv' || key.length !== 96) throw new Error('Invalid root key');
      matchAccounts(key, accounts, root.rootPublic);
      return use(key);
    } catch (error) {
      key.fill(0);
      throw error;
    }
  }).catch((error: unknown) => {
    throw error instanceof EternlUnlockError ? error : new EternlUnlockError(opened ? 'mismatch' : 'password');
  });
}

/**
 * Throws `EternlUnlockError` unless the Eternl spending password opens the root key and the key
 * derives every listed account. Keeps nothing: the key is wiped before this returns. Used before
 * creating a PassKey, so a wrong password never leaves an unused PassKey behind.
 */
export async function checkEternlRoot(root: EternlRoot, accounts: EternlAccount[], eternlPassword: string) {
  await open(root, accounts, eternlPassword, key => key.fill(0));
}

/** Opens and checks the root key (as `checkEternlRoot`), seals it with `seal` and wipes it. */
export async function sealEternlRoot(
  root: EternlRoot,
  accounts: EternlAccount[],
  eternlPassword: string,
  seal: EternlSeal
): Promise<string> {
  const key = await open(root, accounts, eternlPassword, bytes => bytes);
  try {
    return await seal(key);
  } finally {
    key.fill(0);
  }
}

/** Seal under a Gero spending password, in the same format as a wallet created in Gero. */
export function passwordSeal(password: string): EternlSeal {
  return bytes => sealKeySecret(bytes, password, SecretPurpose.RootKey);
}
