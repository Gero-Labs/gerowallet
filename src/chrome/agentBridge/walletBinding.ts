/**
 * What makes a wallet "this wallet" to a pairing: a digest of its chain, network and account key
 * (`toWalletIdentity`), never the key itself.
 *
 * A wallet id is not enough. A PassKey wallet takes the highest id plus one (`getNextWalletId`,
 * its PRF salt needs the id before the record exists), so the id of a deleted wallet comes back
 * for the next one. A pairing bound to the id alone would then read a wallet its owner never
 * paired. Every gate asks for the id AND this digest (`namesWallet` in pairings.ts).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { toWalletIdentity, type WalletIdentitySource } from '@/db/walletIdentity';

const DOMAIN = 'gero-agent-wallet/v1';

/** The digest, or null for a record with no comparable identity: no pairing is made for one. */
export function walletBindingOf(record: WalletIdentitySource): string | null {
  const { chain, network, key } = toWalletIdentity(record);
  if (!chain || !network || !key) return null;
  const digest = sha256(new TextEncoder().encode(`${DOMAIN}|${chain}|${network}|${key}`));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isWalletBinding(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
