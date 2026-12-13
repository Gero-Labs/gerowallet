/**
 * Midnight unshielded user addresses as vault files carry them: bech32m, in lower case, with the
 * network's own prefix (`mn_addr` on mainnet, `mn_addr_<network>` elsewhere), over the 32-byte
 * `UserAddress` the contract takes (`{ bytes: Bytes<32> }`). The same bytes the wallet SDK's
 * `UnshieldedAddress` encodes (`statement.spec.ts` checks it). No WebAssembly.
 *
 * Two readers, on purpose:
 * - `userAddressBytes` is the strict one, for files and chain values: lower case only. Upper case
 *   inside a request, approval or vault file is refused, so a file has one spelling per address.
 * - `normalizeUserAddressInput` is for what a person types, pastes or scans (a QR code is often
 *   all upper case). BIP-350 allows an address written entirely in upper case and forbids mixed
 *   case, so an all-upper-case address is lowercased and a mixed-case one is refused. Every screen
 *   or creator that takes a recipient from a person passes it through this first, then keeps and
 *   writes only the lower-case address it returns.
 */
import { bech32m } from 'bech32';
import type { MidnightUserAddress, MidnightVaultNetwork } from '@/modules/gerovault/midnight/contracts';

/** Long enough for any address; a bound for the decoder. */
const MAX_ADDRESS_LENGTH = 128;

/** The bech32m prefix of a user address on `network`. */
export function userAddressPrefix(network: MidnightVaultNetwork): string {
  return network === 'mainnet' ? 'mn_addr' : `mn_addr_${network}`;
}

/** The 32 bytes a user address of `network` names, or undefined for anything else. Never throws. */
export function userAddressBytes(address: unknown, network: MidnightVaultNetwork): Uint8Array | undefined {
  if (typeof address !== 'string' || address.length > MAX_ADDRESS_LENGTH || address !== address.toLowerCase()) return undefined;
  try {
    const decoded = bech32m.decode(address, MAX_ADDRESS_LENGTH);
    if (decoded.prefix !== userAddressPrefix(network)) return undefined;
    const bytes = Uint8Array.from(bech32m.fromWords(decoded.words));
    return bytes.length === 32 ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** The user address of `network` for 32 bytes. */
export function userAddressFromBytes(bytes: Uint8Array, network: MidnightVaultNetwork): MidnightUserAddress {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new TypeError('A user address is 32 bytes');
  return bech32m.encode(userAddressPrefix(network), bech32m.toWords(bytes), MAX_ADDRESS_LENGTH);
}

/**
 * Why a typed, pasted or scanned address is refused:
 * - `EMPTY`: nothing but white space;
 * - `MIXED_CASE`: upper and lower case letters together, which BIP-350 forbids (it usually means
 *   the text was altered or retyped by hand);
 * - `INVALID`: not a user address of the network (another network or kind of address, a bad
 *   checksum, another length).
 */
export type MidnightAddressInputRefusal = 'EMPTY' | 'MIXED_CASE' | 'INVALID';

export type MidnightAddressInput =
  | { readonly ok: true; /** Lower case, as files carry it. */ readonly address: MidnightUserAddress }
  | { readonly ok: false; readonly reason: MidnightAddressInputRefusal };

/**
 * The user address of `network` a person typed, pasted or scanned: white space around it is
 * dropped, an address written all in upper case is lowercased, and a mixed-case one is refused
 * (BIP-350). Never throws. Not for files: those are read with `userAddressBytes`, which takes
 * lower case only.
 */
export function normalizeUserAddressInput(input: unknown, network: MidnightVaultNetwork): MidnightAddressInput {
  if (typeof input !== 'string') return { ok: false, reason: 'INVALID' };
  const text = input.trim();
  if (text === '') return { ok: false, reason: 'EMPTY' };
  if (text.length > MAX_ADDRESS_LENGTH) return { ok: false, reason: 'INVALID' };
  const lower = text.toLowerCase();
  if (text !== lower && text !== text.toUpperCase()) return { ok: false, reason: 'MIXED_CASE' };
  return userAddressBytes(lower, network) ? { ok: true, address: lower } : { ok: false, reason: 'INVALID' };
}
