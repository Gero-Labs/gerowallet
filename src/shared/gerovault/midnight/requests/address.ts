/**
 * Midnight unshielded user addresses as vault files carry them: bech32m, in lower case, with the
 * network's own prefix (`mn_addr` on mainnet, `mn_addr_<network>` elsewhere), over the 32-byte
 * `UserAddress` the contract takes (`{ bytes: Bytes<32> }`). The same bytes the wallet SDK's
 * `UnshieldedAddress` encodes (`statement.spec.ts` checks it). No WebAssembly.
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
