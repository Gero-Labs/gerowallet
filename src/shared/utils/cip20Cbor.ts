import { Cardano, Serialization } from '@cardano-sdk/core';
import { blake2b } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { readPublicMessage } from './cip20';

export function messageData(lines: string[]): Cardano.AuxiliaryData {
  return { blob: new Map([[674n, new Map([['msg', lines]])]]) };
}

export function messageCbor(lines: string[]): string {
  return Serialization.AuxiliaryData.fromCore(messageData(lines)).toCbor();
}

export function auxiliaryHash(cbor: string) {
  return blake2b.hash(HexBlob(cbor), 32);
}

/** The Max endpoint prices a transaction without metadata. A simple transfer adds
 * a one-byte key, a 32-byte hash with its two-byte header, and replaces CBOR null. */
export function messageFee(lines: string[], coefficient: number): bigint {
  return lines.length ? BigInt(35 + messageCbor(lines).length / 2 - 1) * BigInt(coefficient) : 0n;
}

/** Check both what the builder returned and what the SDK will serialize for signing. */
export function matchesTransferMessage(transaction: Serialization.Transaction, expected?: Record<string, unknown>): boolean {
  const hash = transaction.body().auxiliaryDataHash();
  const data = transaction.auxiliaryData();
  if (!expected) return !hash && !data;
  const lines = readPublicMessage(expected);
  if (!lines || !data) return false;
  const cbor = messageCbor(lines);
  return hash === auxiliaryHash(cbor) && data.toCbor() === cbor;
}

/** A vault may sign only the exact encoding we build. Re-encoding just msg also
 * rules out extra labels, scripts, duplicate keys and trailing data. */
export function verifiedVaultMessage(cbor: string, hash: string): string[] | undefined {
  try {
    if (cbor.length > 32768 || auxiliaryHash(cbor) !== hash) return undefined;
    const lines = readPublicMessage(Serialization.AuxiliaryData.fromCbor(HexBlob(cbor)).toCore().blob);
    return lines && messageCbor(lines) === cbor ? lines : undefined;
  } catch {
    return undefined;
  }
}
