/**
 * What a scanned QR code means for a recipient field (#1875). A Cardano `web+cardano:` payment
 * link is read whole (address and ADA amount, other parameters ignored) or refused with its reason;
 * anything else keeps the old reading: an optional scheme and query stripped, the address left.
 */
import { Blockchain, Network } from '@/models/types';
import { CIP13_REFUSAL_KEYS, isCip13Link, parseCip13, type Cip13Payment } from '@/shared/utils/cip13';

export type ScanOutcome =
  | { readonly kind: 'address'; readonly address: string; readonly payment?: Cip13Payment }
  | { readonly kind: 'refused'; readonly messageKey: string }
  | { readonly kind: 'invalid' };

export function readScan(text: string, chain: string | undefined, network: string | undefined, isValidAddress: (address: string) => boolean): ScanOutcome {
  const trimmed = text.trim();
  if (chain === Blockchain.CARDANO && isCip13Link(trimmed)) {
    const read = parseCip13(trimmed, network === Network.MAINNET);
    if (!read.ok) return { kind: 'refused', messageKey: CIP13_REFUSAL_KEYS[read.refusal] };
    return isValidAddress(read.payment.address) ? { kind: 'address', address: read.payment.address, payment: read.payment } : { kind: 'invalid' };
  }
  let address = trimmed;
  const scheme = address.match(/^(?:web\+)?[a-z]+:/i);
  if (scheme) address = address.slice(scheme[0].length);
  const q = address.indexOf('?');
  if (q !== -1) address = address.slice(0, q);
  address = address.trim();
  return isValidAddress(address) ? { kind: 'address', address } : { kind: 'invalid' };
}
