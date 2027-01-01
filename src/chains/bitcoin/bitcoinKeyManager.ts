/**
 * Bitcoin Key Manager
 *
 * Bitcoin key derivation using secp256k1 curve (not Ed25519 like Cardano).
 * Supports BIP44 (legacy), BIP84 (native SegWit), and BIP86 (Taproot) derivation paths.
 */

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { HDKey } from '@scure/bip32';
import * as bip39 from 'bip39';
import { ACCOUNT_XPUB_VERSION, bitcoinAccountPath } from './bitcoinPaths';
import { openSeedText, type SeedSecret } from '@/shared/utils/seedSecret';

// Initialize ECC library for bitcoinjs-lib
bitcoin.initEccLib(ecc);

export {
  BitcoinDerivationPaths,
  BitcoinCoinType,
  BitcoinTestnetCoinType,
  getDerivationPurpose,
  bitcoinAccountPath,
} from './bitcoinPaths';

/**
 * What a Bitcoin wallet's keys come from: its recovery phrase, or the phrase with its
 * BIP-39 passphrase. A string is the phrase as sealed in the wallet record
 * (`seedSecret.ts`), so an opened secret that carries a passphrase derives with it.
 */
export type BitcoinSeedSource = string | SeedSecret;

function seedOf(source: BitcoinSeedSource): SeedSecret {
  return typeof source === 'string' ? openSeedText(source) : source;
}

/**
 * Derive Bitcoin root key from BIP39 mnemonic
 *
 * @param source BIP39 mnemonic phrase (12 or 24 words), with its passphrase if the wallet has one.
 *               An empty passphrase is the plain phrase (BIP-39: salt "mnemonic").
 * @returns HDKey root key
 */
export function deriveBitcoinRootKey(source: BitcoinSeedSource): HDKey {
  const { mnemonic, passphrase } = seedOf(source);
  const seed = bip39.mnemonicToSeedSync(mnemonic, passphrase);
  return HDKey.fromMasterSeed(seed);
}

/**
 * The master key fingerprint of a BIP32 root key, as 8 hex characters: the first four
 * bytes of hash160 of its public key. PSBT derivation metadata (BIP174) and hardware
 * signers name the wallet by it.
 */
export function bitcoinMasterFingerprint(rootKey: HDKey): string {
  return rootKey.fingerprint.toString(16).padStart(8, '0');
}

/**
 * The master fingerprint a phrase (with its passphrase, if any) gives, for the user to
 * compare against the one they wrote down: a mistyped passphrase gives another, valid
 * wallet, and this is how they can tell. The root key is wiped before returning.
 */
export function bitcoinSeedFingerprint(source: BitcoinSeedSource): string {
  const rootKey = deriveBitcoinRootKey(source);
  try {
    return bitcoinMasterFingerprint(rootKey);
  } finally {
    // OX Agent: [javascript-sensitive-data-protection] wipe the derived root private key once the fingerprint is read
    rootKey.wipePrivateData();
  }
}

/**
 * Derive account extended public key (xpub/ypub/zpub)
 * Path: m/purpose'/coin'/account'
 *
 * @param mnemonic BIP39 mnemonic phrase, with its passphrase if the wallet has one
 * @param network 'Mainnet' or 'Testnet'
 * @param addressType 'legacy' | 'segwit' | 'taproot'
 * @param accountIndex Account index (default: 0)
 * @returns Extended public key (base58 encoded)
 */
export function deriveBitcoinAccountXpub(
  mnemonic: BitcoinSeedSource,
  network: string,
  addressType: string = 'segwit',
  accountIndex: number = 0
): string {
  return deriveBitcoinAccountXpubs(mnemonic, network, addressType, [accountIndex])[0];
}

/**
 * The account xpubs of `mnemonic` at each of `accountIndices`, from one root key
 * (the seed's PBKDF2 runs once). Each is what that account's wallet record stores.
 */
export function deriveBitcoinAccountXpubs(
  mnemonic: BitcoinSeedSource,
  network: string,
  addressType: string,
  accountIndices: number[]
): string[] {
  const rootKey = deriveBitcoinRootKey(mnemonic);
  return accountIndices.map((accountIndex) => rootKey.derive(bitcoinAccountPath(network, addressType, accountIndex)).publicExtendedKey);
}

/** A hardware wallet's Bitcoin account: its xpub, and where the device derives it. */
export interface BitcoinHardwareAccount {
  xpub: string;
  network: string;
  addressType?: string;
  accountIndex: number;
  /** How many addresses per chain to know at least, for a PSBT that names no key paths (a dApp's) */
  depth?: number;
}

/** The extended public key versions a device may export an account in: xpub/tpub, ypub/upub, zpub/vpub. */
const EXTENDED_PUBLIC_VERSIONS = [0x0488b21e, 0x043587cf, 0x049d7cb2, 0x044a5262, 0x04b24746, 0x045f1cf6];

/**
 * A device's account key in the form the wallet stores ({@link ACCOUNT_XPUB_VERSION}),
 * whatever version bytes it was exported with: a Trezor on testnet answers with a
 * `tpub`, which every derivation here refuses as a version mismatch (issue 1327).
 * The key itself is unchanged. Refuses anything but an extended public key.
 */
export function toAccountXpub(extendedKey: string): string {
  for (const version of EXTENDED_PUBLIC_VERSIONS) {
    let key: HDKey;
    try {
      key = HDKey.fromExtendedKey(extendedKey, { private: 0, public: version });
    } catch {
      continue; // another version
    }
    return new HDKey({
      versions: { private: 0x0488ade4, public: ACCOUNT_XPUB_VERSION },
      depth: key.depth,
      index: key.index,
      parentFingerprint: key.parentFingerprint,
      chainCode: key.chainCode!,
      publicKey: key.publicKey!,
    }).publicExtendedKey;
  }
  throw new Error('Not an extended public key');
}

/**
 * Derive Bitcoin address from extended public key
 * Path: xpub/chain/index (where chain=0 for external, 1 for internal/change)
 *
 * @param xpub Extended public key (base58 encoded)
 * @param network 'Mainnet' or 'Testnet'
 * @param addressType 'legacy' | 'segwit' | 'taproot'
 * @param chain 0 = external (receive), 1 = internal (change)
 * @param index Address index within chain
 * @returns Bitcoin address
 */
export function deriveBitcoinAddress(
  xpub: string,
  network: string,
  addressType: string = 'segwit',
  chain: number = 0,  // 0 = external (receive), 1 = internal (change)
  index: number = 0
): string {
  const bitcoinNetwork = network === 'Mainnet'
    ? bitcoin.networks.bitcoin
    : bitcoin.networks.testnet;

  // Derive child key from xpub
  const accountNode = HDKey.fromExtendedKey(xpub);
  // Use absolute path for derivation
  const path = `m/${chain}/${index}`;
  const childNode = accountNode.derive(path);

  if (!childNode.publicKey) {
    throw new Error('Failed to derive public key');
  }

  // Convert Uint8Array to Buffer for bitcoinjs-lib
  const pubkeyBuffer = Buffer.from(childNode.publicKey);

  switch (addressType) {
    case 'legacy':
      // P2PKH (1...)
      return bitcoin.payments.p2pkh({
        pubkey: pubkeyBuffer,
        network: bitcoinNetwork
      }).address!;

    case 'segwit':
      // P2WPKH (bc1q...)
      return bitcoin.payments.p2wpkh({
        pubkey: pubkeyBuffer,
        network: bitcoinNetwork
      }).address!;

    case 'taproot':
      // P2TR (bc1p...)
      // Taproot uses x-only pubkey (32 bytes without prefix)
      const slicedPubkey = childNode.publicKey.slice(1, 33);
      const internalPubkey: Buffer = Buffer.from(slicedPubkey);
      return bitcoin.payments.p2tr({
        internalPubkey,
        network: bitcoinNetwork
      }).address!;

    default:
      throw new Error(`Unknown address type: ${addressType}`);
  }
}

/**
 * Get the first receive address (external chain, index 0)
 *
 * @param xpub Extended public key
 * @param network 'Mainnet' or 'Testnet'
 * @param addressType 'legacy' | 'segwit' | 'taproot'
 * @returns First receive address
 */
export function getReceiveAddress(
  xpub: string,
  network: string,
  addressType: string = 'segwit'
): string {
  return deriveBitcoinAddress(xpub, network, addressType, 0, 0);
}

/**
 * Validate Bitcoin address
 *
 * @param address Bitcoin address to validate
 * @param network 'Mainnet' or 'Testnet'
 * @returns true if valid, false otherwise
 */
export function validateBitcoinAddress(address: string, network: string): boolean {
  try {
    const bitcoinNetwork = network === 'Mainnet'
      ? bitcoin.networks.bitcoin
      : bitcoin.networks.testnet;

    bitcoin.address.toOutputScript(address, bitcoinNetwork);
    return true;
  } catch {
    return false;
  }
}

/**
 * Derive multiple addresses for gap limit scanning
 *
 * @param xpub Extended public key
 * @param network 'Mainnet' or 'Testnet'
 * @param addressType 'legacy' | 'segwit' | 'taproot'
 * @param chain 0 = external, 1 = internal
 * @param count Number of addresses to derive
 * @param startIndex Starting index (default: 0)
 * @returns Array of addresses
 */
export function deriveAddressRange(
  xpub: string,
  network: string,
  addressType: string,
  chain: number,
  count: number,
  startIndex: number = 0
): string[] {
  const addresses: string[] = [];
  for (let i = 0; i < count; i++) {
    addresses.push(deriveBitcoinAddress(xpub, network, addressType, chain, startIndex + i));
  }
  return addresses;
}

// ---------------------------------------------------------------------------
// gero-sync subscription identity (BTC ⇄ gero-sync WS — CONTRACT-btc-wire.md)
//
// Cardano subscribes with a single stake address that the server fans out to
// all payment addresses. Bitcoin has no stake grouping, so the wallet instead
// subscribes with the EXPLICIT derived address set: the union of all three
// address trees × {external, change} × gap-limit. The helpers below build that
// set (and a reverse derivation map so server-seen addresses can later be
// mapped back to their path for gap-limit expansion). They only compose the
// existing derivation primitives above — no new BIP32 walking.
// ---------------------------------------------------------------------------

export type BitcoinAddressTypeName = 'legacy' | 'segwit' | 'taproot';

/** Derivation chain: 0 = external (receive), 1 = internal (change). */
export type BitcoinChainIndex = 0 | 1;

/** Reverse lookup entry: where a watched address sits in the HD tree. */
export interface BitcoinDerivationInfo {
  addressType: BitcoinAddressTypeName;
  chain: BitcoinChainIndex;
  index: number;
}

export interface BitcoinAddressSet {
  /**
   * Segwit (BIP84) external index 0 — the SUBSCRIBE `address` anchor and the
   * SYNC_CHECK session key. Stable per wallet (mirrors the Cardano stake addr).
   */
  anchor: string;
  /** Union of every watched address (anchor included), de-duplicated. */
  addresses: string[];
  /** address -> {addressType, chain, index} for later path mapping / expansion. */
  derivationMap: Record<string, BitcoinDerivationInfo>;
}

/** Default BIP44 gap limit used for the initial watched set. */
export const DEFAULT_BITCOIN_GAP_LIMIT = 20;

/** All three address trees a Bitcoin wallet watches (CONTRACT-btc-wire.md). */
export const BITCOIN_ADDRESS_TYPES: BitcoinAddressTypeName[] = ['legacy', 'segwit', 'taproot'];

/**
 * Build the gero-sync watched address set from a map of account xpubs.
 *
 * Derives external (chain 0) + change (chain 1) up to `gapLimit` for every
 * address type whose account xpub is supplied. Types with no xpub are skipped,
 * so this works both with the full three-type map (contract-complete union) and
 * with the single stored xpub the wallet has without decrypting the mnemonic.
 *
 * @param accountXpubs Partial map of `m/purpose'/coin'/account'` xpubs by type.
 * @param network      'Mainnet' | 'Testnet'.
 * @param gapLimit     Addresses per chain (default 20), or per chain as
 *                     `{ 0: receive, 1: change }` once the watched set has grown.
 */
export function deriveBitcoinAddressSetFromXpubs(
  accountXpubs: Partial<Record<BitcoinAddressTypeName, string>>,
  network: string,
  gapLimit: number | Readonly<Record<BitcoinChainIndex, number>> = DEFAULT_BITCOIN_GAP_LIMIT
): BitcoinAddressSet {
  const addresses: string[] = [];
  const derivationMap: Record<string, BitcoinDerivationInfo> = {};

  const add = (addr: string, info: BitcoinDerivationInfo): void => {
    if (!(addr in derivationMap)) {
      derivationMap[addr] = info;
      addresses.push(addr);
    }
  };

  for (const addressType of BITCOIN_ADDRESS_TYPES) {
    const xpub = accountXpubs[addressType];
    if (!xpub) continue;
    for (const chain of [0, 1] as BitcoinChainIndex[]) {
      const depth = typeof gapLimit === 'number' ? gapLimit : gapLimit[chain];
      const range = deriveAddressRange(xpub, network, addressType, chain, depth, 0);
      range.forEach((addr, index) => add(addr, { addressType, chain, index }));
    }
  }

  // Anchor is always segwit external idx 0 (already in `addresses` when the
  // segwit xpub was supplied). Fall back to the first derived address only when
  // no segwit xpub is available (e.g. a legacy-only wallet).
  const segwitXpub = accountXpubs.segwit;
  const anchor = segwitXpub
    ? deriveBitcoinAddress(segwitXpub, network, 'segwit', 0, 0)
    : (addresses[0] ?? '');

  return { anchor, addresses, derivationMap };
}

/**
 * Build the contract-complete watched address set (all three types) straight
 * from a mnemonic. Derives the legacy/segwit/taproot account xpubs via the
 * existing {@link deriveBitcoinAccountXpub} primitive, then unions them.
 *
 * @param mnemonic BIP39 mnemonic phrase.
 * @param network  'Mainnet' | 'Testnet'.
 * @param gapLimit Addresses per chain (default 20 → 3×2×20 = 120 addresses).
 */
export function deriveBitcoinAddressSet(
  mnemonic: BitcoinSeedSource,
  network: string,
  gapLimit: number = DEFAULT_BITCOIN_GAP_LIMIT
): BitcoinAddressSet {
  const accountXpubs: Record<BitcoinAddressTypeName, string> = {
    legacy: deriveBitcoinAccountXpub(mnemonic, network, 'legacy'),
    segwit: deriveBitcoinAccountXpub(mnemonic, network, 'segwit'),
    taproot: deriveBitcoinAccountXpub(mnemonic, network, 'taproot'),
  };
  return deriveBitcoinAddressSetFromXpubs(accountXpubs, network, gapLimit);
}
