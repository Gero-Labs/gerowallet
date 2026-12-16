// Pure address helpers shared by serialization and offline account verification.
import { ChainDerivations } from '@/models/types';
import { Cardano } from '@cardano-sdk/core';
import { Bip32PublicKey, Ed25519PublicKey, Ed25519KeyHash, Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { bech32, bech32m, type Decoded } from 'bech32';

export function getPublicKey(xpub: string): Bip32PublicKey {
  let words: Decoded;
  try {
    words = bech32.decode(xpub, 1023);
  } catch (e) {
    words = bech32m.decode(xpub, 1023);
  }
  const byteArray = Uint8Array.from(bech32.fromWords(words.words));
  return Bip32PublicKey.fromBytes(byteArray);
}

export function paymentKeyHash(pubKey: Bip32PublicKey, index: number): Ed25519KeyHash {
  return pubKey.derive([ChainDerivations.EXTERNAL, index]).toRawKey().hash();
}

export function stakeKeyHash(pubKey: Bip32PublicKey, index: number): Ed25519KeyHash {
  return pubKey.derive([ChainDerivations.CHIMERIC_ACCOUNT, index]).toRawKey().hash();
}

export function buildBaseAddress(
  networkId: Cardano.NetworkId,
  paymentKeyHash: Hash28ByteBase16,
  stakeKeyHash: Hash28ByteBase16
) {
  return Cardano.BaseAddress.fromCredentials(
    networkId,
    {
      hash: paymentKeyHash,
      type: Cardano.CredentialType.KeyHash,
    },
    {
      hash: stakeKeyHash,
      type: Cardano.CredentialType.KeyHash,
    }
  );
}

export function getPaymentKeyExternal(xpub: string, index: number): Ed25519PublicKey {
  return getPublicKey(xpub).derive([ChainDerivations.EXTERNAL, index]).toRawKey();
}

export function getStakeKey(xpub: string, index: number): Ed25519PublicKey {
  return getPublicKey(xpub).derive([ChainDerivations.CHIMERIC_ACCOUNT, index]).toRawKey();
}

export function baseForNetwork(xpub: string, networkId: Cardano.NetworkId, index: number = 0): Cardano.Address {
  const pubKey = getPublicKey(xpub);
  return buildBaseAddress(
    networkId,
    Hash28ByteBase16(paymentKeyHash(pubKey, index).hex()),
    Hash28ByteBase16(stakeKeyHash(pubKey, 0).hex())
  ).toAddress();
}

export function rewardForNetwork(xpub: string, networkId: Cardano.NetworkId): Cardano.Address {
  const stakeKey = getStakeKey(xpub, 0);
  return Cardano.RewardAddress.fromCredentials(networkId, {
    type: Cardano.CredentialType.KeyHash,
    hash: Hash28ByteBase16(stakeKey.hash().hex()),
  }).toAddress();
}
