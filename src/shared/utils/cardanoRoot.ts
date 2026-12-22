import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import * as bip39 from 'bip39';
import { Buffer } from 'buffer';

export function resolvePrivateKey(mnemonic: string): Bip32PrivateKey {
  const bip39entropy = bip39.mnemonicToEntropy(mnemonic);
  return Bip32PrivateKey.fromBip39Entropy(Buffer.from(bip39entropy, 'hex'), '');
}
