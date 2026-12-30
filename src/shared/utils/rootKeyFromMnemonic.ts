import { Buffer } from 'buffer';
import * as bip39 from 'bip39';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { HDKey } from '@scure/bip32';
import { Blockchain } from '@/models/types';
import { openSeedText } from '@/shared/utils/seedSecret';

/**
 * The root-key bytes a wallet stores in `encryptedPrivateKey`, re-derived from
 * its opened `encryptedMnemonic`. Mirrors `createNewWallet()` in gero-db.ts exactly:
 *  - Bitcoin: BIP-32 master private key (32 bytes) from the BIP-39 seed. The text may
 *    carry a BIP-39 passphrase (seedSecret.ts), which is part of that seed.
 *  - Midnight and Solana: the 64-byte BIP-39 seed itself.
 *  - Everything else (Cardano): the 96-byte Icarus / CIP-3 root key,
 *    `Bip32PrivateKey.fromBip39Entropy(entropy, '')`.
 *
 * Used to prove a decrypted root key and a decrypted mnemonic belong together
 * before either is rewritten. Built on @noble primitives rather than
 * `@cardano-sdk/crypto` so it works in the background bundle, whose pbkdf2 shim
 * breaks the SDK's BIP-32 derivation.
 */
export function rootKeyFromMnemonic(chain: string | undefined, seedText: string): Uint8Array {
  if (chain === Blockchain.BITCOIN) {
    const { mnemonic, passphrase } = openSeedText(seedText);
    const key = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(mnemonic, passphrase)).privateKey;
    if (!key) throw new Error('Could not derive Bitcoin root key');
    return key;
  }
  if (chain === Blockchain.MIDNIGHT || chain === Blockchain.SOLANA) {
    return new Uint8Array(bip39.mnemonicToSeedSync(seedText));
  }
  // Icarus (CIP-3): PBKDF2-HMAC-SHA512(passphrase '', salt = entropy, 4096, 96), then clamp.
  const entropy = Uint8Array.from(Buffer.from(bip39.mnemonicToEntropy(seedText), 'hex'));
  const key = pbkdf2(sha512, new Uint8Array(0), entropy, { c: 4096, dkLen: 96 });
  key[0] &= 0b1111_1000;
  key[31] &= 0b0001_1111;
  key[31] |= 0b0100_0000;
  return key;
}
