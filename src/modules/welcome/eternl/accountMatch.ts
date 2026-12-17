import { bech32 } from 'bech32';
import { Bip32PrivateKey, Bip32PublicKey } from '@cardano-sdk/crypto';
import { deriveSigningAccountKey } from '@/shared/utils/walletAccount';

function guard(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid backup');
}

/** An Eternl `xpub1…` root or account key. Call `ready()` from `@cardano-sdk/crypto` first. */
export function readPublicKey(value: string) {
  const { prefix, words } = bech32.decode(value, 128);
  guard(prefix === 'xpub');
  const bytes = Uint8Array.from(bech32.fromWords(words));
  guard(bytes.length === 64);
  return Bip32PublicKey.fromBytes(bytes);
}

/**
 * Throws unless the 96-byte root key derives the backup's root public key (when given) and
 * every listed account key at its CIP-1852 index. The file's public keys are untrusted until
 * this passes. Call `ready()` from `@cardano-sdk/crypto` first.
 */
export function matchAccounts(bytes: Uint8Array, accounts: { index: number; publicKey: string }[], rootPublic?: string) {
  const key = Bip32PrivateKey.fromBytes(bytes);
  if (rootPublic) guard(key.toPublic().hex() === readPublicKey(rootPublic).hex());
  for (const a of accounts) {
    const acct = deriveSigningAccountKey(key, a.index, a.publicKey);
    acct.bytes().fill(0);
  }
}
