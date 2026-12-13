/**
 * How a blocked address reads on screen: the stake address of its key-based stake credential on its
 * network (what the user typed or saw), shortened, and a name when the blocked invitation gave one.
 */
import { bech32 } from 'bech32';
import { hexToBytes } from '@/shared/gerovault/cbor';
import type { BlockedInviter } from './inviteClient';

/** The reward address (`stake1…` / `stake_test1…`) of a key-based stake credential, or undefined. */
export function stakeAddressOf(network: string, credential: string): string | undefined {
  const hash = /^[0-9a-f]{56}$/.test(credential) ? hexToBytes(credential) : undefined;
  if (!hash) return undefined;
  const mainnet = network === 'mainnet';
  const bytes = new Uint8Array(29);
  // Header: reward address, key hash; the low nibble is the network id.
  bytes[0] = mainnet ? 0xe1 : 0xe0;
  bytes.set(hash, 1);
  return bech32.encode(mainnet ? 'stake' : 'stake_test', bech32.toWords(bytes), 200);
}

/** `stake_test1uq…k4x9`: enough to recognise, short enough for one row. */
export function shortAddress(address: string): string {
  return address.length > 24 ? `${address.slice(0, 14)}…${address.slice(-6)}` : address;
}

export interface BlockedRow {
  readonly key: string;
  /** The handle, else the label the blocked invitation carried (self-declared), else nothing. */
  readonly name?: string;
  readonly address: string;
  readonly blockedAt: number;
  readonly entry: BlockedInviter;
}

export function blockedRows(list: readonly BlockedInviter[]): BlockedRow[] {
  return list.map(entry => {
    const address = stakeAddressOf(entry.network, entry.stakeCredential) ?? entry.stakeCredential;
    const name = entry.handle ?? entry.label;
    return { key: `${entry.network}:${entry.stakeCredential}`, ...(name ? { name } : {}), address: shortAddress(address), blockedAt: entry.blockedAt, entry };
  });
}
