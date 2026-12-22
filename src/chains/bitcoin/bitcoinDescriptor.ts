/**
 * Output descriptors (BIP-380 to BIP-386, BIP-389) for a Bitcoin account, so another
 * wallet (Sparrow, Bitcoin Core, Specter, Nunchuk) can watch it without the recovery
 * phrase: the account key with its origin, the script type, and both chains.
 *
 * - `pkh` for legacy (BIP-44), `wpkh` for native SegWit (BIP-84), `tr` for Taproot
 *   (BIP-86): the address types Gero derives.
 * - The key origin `[fingerprint/purpose'/coin'/account']` is written when Gero knows
 *   the wallet's master fingerprint. Without it the descriptor still describes the same
 *   addresses; a hardware signer just cannot recognise its key from it.
 * - The key is an `xpub` on Mainnet and a `tpub` elsewhere, as Bitcoin Core requires.
 * - Every descriptor carries its checksum (BIP-380), which Core requires on import.
 *
 * Nothing here is secret: the account key derives addresses only.
 */
import { HDKey } from '@scure/bip32';
import { bitcoinAccountPath, TESTNET_XPUB_VERSION } from './bitcoinPaths';
import { toAccountXpub } from './bitcoinKeyManager';

const INPUT_CHARSET = '0123456789()[],\'/*abcdefgh@:$%{}IJKLMNOPQRSTUVWXYZ&+-.;<=>?!^_|~ijklmnopqrstuvwxyzABCDEFGH`#"\\ ';
const CHECKSUM_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [0xf5dee51989n, 0xa9fdca3312n, 0x1bab10e32dn, 0x3706b1677an, 0x644d626ffdn];

function polymod(symbols: number[]): bigint {
  let chk = 1n;
  for (const value of symbols) {
    const top = chk >> 35n;
    chk = ((chk & 0x7ffffffffn) << 5n) ^ BigInt(value);
    for (let i = 0; i < 5; i++) {
      if ((top >> BigInt(i)) & 1n) chk ^= GENERATOR[i];
    }
  }
  return chk;
}

/** The 8-character checksum of a descriptor (BIP-380). Throws on a character outside the descriptor charset. */
export function descriptorChecksum(descriptor: string): string {
  const symbols: number[] = [];
  const groups: number[] = [];
  for (const char of descriptor) {
    const position = INPUT_CHARSET.indexOf(char);
    if (position < 0) throw new Error('Invalid character in descriptor');
    symbols.push(position & 31);
    groups.push(position >> 5);
    if (groups.length === 3) {
      symbols.push(groups[0] * 9 + groups[1] * 3 + groups[2]);
      groups.length = 0;
    }
  }
  if (groups.length === 1) symbols.push(groups[0]);
  if (groups.length === 2) symbols.push(groups[0] * 3 + groups[1]);
  const checksum = polymod([...symbols, 0, 0, 0, 0, 0, 0, 0, 0]) ^ 1n;
  let out = '';
  for (let i = 0; i < 8; i++) out += CHECKSUM_CHARSET[Number((checksum >> BigInt(5 * (7 - i))) & 31n)];
  return out;
}

/** The descriptor with `#checksum` appended. */
export function withChecksum(descriptor: string): string {
  return `${descriptor}#${descriptorChecksum(descriptor)}`;
}

/** The script function for each address type Gero derives. */
const SCRIPT_FUNCTION: Record<string, 'pkh' | 'wpkh' | 'tr'> = {
  legacy: 'pkh',
  segwit: 'wpkh',
  taproot: 'tr',
};

export interface DescriptorAccount {
  /** The account key as the wallet stores it (any extended public key version). */
  xpub: string;
  network: string;
  addressType?: string;
  accountIndex?: number;
  /** The wallet's master key fingerprint (8 hex characters), when Gero knows it. */
  masterFingerprint?: string;
}

export interface AccountDescriptors {
  /** Both chains in one descriptor (`/<0;1>/*`, BIP-389): Bitcoin Core 29+, Sparrow, BDK. */
  multipath: string;
  /** The receive chain alone (`/0/*`), for software that reads no multipath descriptor. */
  receive: string;
  /** The change chain alone (`/1/*`). */
  change: string;
  /** Whether the key origin (master fingerprint and path) is in the descriptors. */
  hasOrigin: boolean;
}

/** The account key in the version the network's descriptors use: `xpub` on Mainnet, `tpub` elsewhere. */
export function descriptorKey(xpub: string, network: string): string {
  const stored = toAccountXpub(xpub);
  if (network === 'Mainnet') return stored;
  const key = HDKey.fromExtendedKey(stored);
  return new HDKey({
    versions: { private: 0x04358394, public: TESTNET_XPUB_VERSION },
    depth: key.depth,
    index: key.index,
    parentFingerprint: key.parentFingerprint,
    chainCode: key.chainCode!,
    publicKey: key.publicKey!,
  }).publicExtendedKey;
}

/** The script function of the account's address type; throws for a type Gero does not derive. */
function scriptFunction(account: DescriptorAccount): 'pkh' | 'wpkh' | 'tr' {
  const fn = SCRIPT_FUNCTION[account.addressType ?? 'segwit'];
  if (!fn) throw new Error('Unsupported address type');
  return fn;
}

/**
 * The key origin `[fingerprint/purpose'/coin'/account']`, or null when the master
 * fingerprint is unknown or malformed. `hardened` is the marker written for hardened
 * steps: `h` in a descriptor, `'` where a format asks for it.
 */
function keyOrigin(account: DescriptorAccount, hardened: 'h' | "'"): string | null {
  const fingerprint = account.masterFingerprint?.toLowerCase();
  if (!fingerprint || !/^[0-9a-f]{8}$/.test(fingerprint)) return null;
  const path = bitcoinAccountPath(account.network, account.addressType ?? 'segwit', account.accountIndex ?? 0).slice(1);
  return `[${fingerprint}${path.replace(/'/g, hardened)}]`;
}

/**
 * The abbreviated descriptor of the account (BIP-329 `origin`): script function and key
 * origin, no key, no child path, no checksum, e.g. `wpkh([73c5da0a/84'/0'/0'])`.
 * Null when the master fingerprint is unknown.
 */
export function abbreviatedDescriptor(account: DescriptorAccount): string | null {
  const fn = scriptFunction(account);
  const origin = keyOrigin(account, "'");
  return origin ? `${fn}(${origin})` : null;
}

/** The output descriptors of a Bitcoin account, each with its checksum. */
export function accountDescriptors(account: DescriptorAccount): AccountDescriptors {
  const fn = scriptFunction(account);
  const key = descriptorKey(account.xpub, account.network);
  const origin = keyOrigin(account, 'h');
  const make = (path: string) => withChecksum(`${fn}(${origin ?? ''}${key}/${path})`);
  return { multipath: make('<0;1>/*'), receive: make('0/*'), change: make('1/*'), hasOrigin: origin !== null };
}
