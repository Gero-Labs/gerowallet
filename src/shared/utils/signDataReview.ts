import { Buffer } from 'buffer';
import { Cardano } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { isHexPayload } from './reservedSigningDomains';

export interface SignDataReview {
  /** Not plain hex: the signers would decode it leniently, so it must not be signed. */
  malformed: boolean;
  /** The message, or `0x…` when it is not plain printable text. */
  text: string;
  isHex: boolean;
  byteLength: number;
}

/**
 * What a CIP-30 signData prompt shows for a payload. Anything beyond printable ASCII is shown as
 * hex: a lenient UTF-8 decode turns binary into replacement characters, and control, zero-width and
 * bidirectional characters make the prompt read differently from the bytes signed.
 */
export function reviewSignDataPayload(payload: unknown): SignDataReview {
  if (!isHexPayload(payload)) return { malformed: true, text: '', isHex: false, byteLength: 0 };
  const byteLength = payload.length / 2;
  const text = Buffer.from(payload, 'hex').toString('latin1');
  return /^[\x20-\x7e\r\n\t]*$/.test(text)
    ? { malformed: false, text, isHex: false, byteLength }
    : { malformed: false, text: `0x${payload.toLowerCase()}`, isHex: true, byteLength };
}

/**
 * The address a signData request names, readable: CIP-30 lets a dApp send it as hex, where a stake
 * and a payment address cannot be told apart. A DRep id, or anything else, is returned as it came.
 */
export function signDataAddressLabel(address: unknown): string {
  if (typeof address !== 'string') return '';
  // 29 bytes: enterprise or reward address. 57 bytes: base address.
  if (!/^(?:[0-9a-f]{58}|[0-9a-f]{114})$/i.test(address)) return address;
  try {
    return String(Cardano.Address.fromBytes(HexBlob(address.toLowerCase())).toBech32());
  } catch {
    return address;
  }
}
