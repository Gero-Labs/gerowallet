// Accounts of a software wallet (recovery phrase, PassKey or Google), derived
// from its root key. Each account's xpub is what its record stores and what
// signing checks the derived account key against (deriveSigningAccountKey on
// Cardano, WalletBg.assertBitcoinAccount on Bitcoin). A Midnight account's
// "xpub" is the addresses JSON its record stores, checked by its unshielded
// address (WalletBg.deriveMidnightAccountKeys).
import * as bip39 from 'bip39';
import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import { Blockchain, CoinTypes, HARDENED, WalletTypePurpose } from '@/models/types';
import { accountXpub, assertAccountIndices, cardanoAccountPath, type AccountXpub } from './walletAccount';
// Static (see gero-db.ts): no inlined dynamic-import namespace in the background bundle.
import { deriveSolanaAddressFromMnemonic } from '@/chains/solana/solanaKeyManager';
import { openSeedText } from './seedSecret';

/** Which chain's accounts a recovery phrase is read for. Bitcoin derives per address type (default segwit), Midnight per network. */
export interface AccountChain {
  chain: string;
  network: string;
  addressType?: string;
  /** Bitcoin only: the wallet's BIP-39 passphrase, empty for none. Any other chain refuses one. */
  passphrase?: string;
}

/** The CIP-1852 account xpubs of `rootKey` at `accountIndices`. */
export async function deriveAccountXpubs(rootKey: Bip32PrivateKey, accountIndices: number[]): Promise<AccountXpub[]> {
  await ready();
  return assertAccountIndices(accountIndices).map((index) => {
    const hex = rootKey.derive([WalletTypePurpose.CIP1852, CoinTypes.CARDANO, HARDENED + index]).toPublic().hex();
    return accountXpub(hex.slice(0, 64), hex.slice(64), cardanoAccountPath(index));
  });
}

/**
 * The same, from a recovery phrase held during a restore or an "Add account".
 * A Bitcoin wallet's stored root key has no chain code, so its accounts can only
 * come from the phrase: m/purpose'/coinType'/account', as base58 xpubs. A Midnight
 * wallet stores the seed, and its accounts' addresses need the Midnight SDK: each
 * account is the addresses JSON its record stores, one after the other since every
 * one runs the SDK.
 */
export async function deriveAccountXpubsFromMnemonic(secret: string, accountIndices: number[], chain?: AccountChain): Promise<AccountXpub[]> {
  // `secret` is a typed phrase, or the phrase as a wallet record seals it, which
  // carries a Bitcoin wallet's passphrase (seedSecret.ts).
  const opened = openSeedText(secret);
  const mnemonic = opened.mnemonic;
  if (chain?.passphrase && opened.passphrase && chain.passphrase !== opened.passphrase) throw new Error('Two different passphrases');
  const passphrase = chain?.passphrase || opened.passphrase;
  // The same words with a passphrase are another wallet on Bitcoin, and Gero derives
  // Cardano, Midnight and Solana keys from the phrase alone.
  if (passphrase && chain?.chain !== Blockchain.BITCOIN) throw new Error('Only Bitcoin wallets take a BIP-39 passphrase');
  if (chain?.chain === Blockchain.MIDNIGHT) {
    const indices = assertAccountIndices(accountIndices);
    const { deriveMidnightAccountPublicKey } = await import('@/chains/midnight/midnightKeyManager');
    const accounts: AccountXpub[] = [];
    for (const accountIndex of indices) {
      accounts.push({ accountIndex, publicKey: await deriveMidnightAccountPublicKey(mnemonic, chain.network, accountIndex), keys: [] });
    }
    return accounts;
  }
  if (chain?.chain === Blockchain.SOLANA) {
    // A Solana account's "xpub" is its address: ed25519 has no public derivation, so the
    // record stores the account's base58 public key (m/44'/501'/n'/0').
    const indices = assertAccountIndices(accountIndices);
    return indices.map((accountIndex) => ({ accountIndex, publicKey: deriveSolanaAddressFromMnemonic(mnemonic, accountIndex), keys: [] }));
  }
  if (chain?.chain === Blockchain.BITCOIN) {
    const indices = assertAccountIndices(accountIndices);
    const { deriveBitcoinAccountXpubs } = await import('@/chains/bitcoin/bitcoinKeyManager');
    const seed = { mnemonic, passphrase };
    return deriveBitcoinAccountXpubs(seed, chain.network, chain.addressType ?? 'segwit', indices)
      .map((publicKey, i) => ({ accountIndex: indices[i], publicKey, keys: [] }));
  }
  await ready();
  const rootKey = Bip32PrivateKey.fromBip39Entropy(Buffer.from(bip39.mnemonicToEntropy(mnemonic), 'hex'), '');
  return deriveAccountXpubs(rootKey, accountIndices);
}
