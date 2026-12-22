import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { provenOutput } from '@/shared/utils/provenInputs';

// The w50 registration contains an extra key and proof after the VRF key.
// Check the shape before asking the SDK to read the ten fields it understands.
function registrationView(encoded: Uint8Array): Uint8Array {
  const r = new Serialization.CborReader(HexBlob(bytesToHex(encoded)));
  if (r.readTag() !== 258 || r.readStartArray() !== 1 || r.readStartArray() !== 11 || r.readUInt() !== 3n) {
    throw new Error('Unsupported Musashi certificate');
  }
  const w = new Serialization.CborWriter().writeTag(258).writeStartArray(1).writeStartArray(10).writeInt(3);
  w.writeEncodedValue(r.readEncodedValue()).writeEncodedValue(r.readEncodedValue());
  if (r.readStartArray() !== 2 || r.readByteString().length !== 192 || r.readByteString().length !== 96) {
    throw new Error('Unsupported Musashi registration key');
  }
  r.readEndArray();
  for (let i = 0; i < 7; i++) w.writeEncodedValue(r.readEncodedValue());
  r.readEndArray();
  r.readEndArray();
  if (r.getBytesRemaining()) throw new Error('Trailing certificate data');
  return w.encode();
}

// Display only. Preserve the actual signed bytes in storage. Never serialize,
// sign or submit this view. It omits the key/proof that the current SDK lacks.
export function readMusashiRegistration(cbor: string, expectedId: string): Cardano.Tx {
  const tx = new Serialization.CborReader(HexBlob(cbor));
  if (tx.readStartArray() !== 3) throw new Error('Expected the w50 signed envelope');
  const rawBody = tx.readEncodedValue();
  const id = Cardano.TransactionId(bytesToHex(blake2b(rawBody, { dkLen: 32 })));
  if (id !== expectedId.toLowerCase()) throw new Error('Musashi transaction hash mismatch');

  const body = new Serialization.CborReader(HexBlob(bytesToHex(rawBody)));
  // Only the witnessed registration shape. In particular no script inputs,
  // redeemers, collateral or invalid-transaction output selection.
  const keys = new Set([0n, 1n, 2n, 4n, 7n]);
  const length = body.readStartMap();
  if (length !== keys.size) throw new Error('Unsupported Musashi body');
  const view = new Serialization.CborWriter().writeStartArray(3).writeStartMap(length);
  for (let i = 0; i < length; i++) {
    const key = body.readUInt();
    if (!keys.delete(key)) throw new Error('Unexpected Musashi body key');
    const value = body.readEncodedValue();
    view.writeInt(key).writeEncodedValue(key === 4n ? registrationView(value) : value);
  }
  body.readEndMap();
  view.writeEncodedValue(tx.readEncodedValue()).writeEncodedValue(tx.readEncodedValue());
  tx.readEndArray();
  if (tx.getBytesRemaining()) throw new Error('Trailing transaction data');
  return { ...Serialization.TxCBOR.deserialize(Serialization.TxCBOR(view.encodeAsHex())), id };
}

export function readHistoryTx(cbor: string, hash: string | undefined, musashi: boolean): Cardano.Tx {
  try {
    return Serialization.TxCBOR.deserialize(Serialization.TxCBOR(cbor));
  } catch (error) {
    if (!musashi || !hash) throw error;
    return readMusashiRegistration(cbor, hash);
  }
}

export function musashiWatchOutput(cbor: string, hash: string, index: number): Cardano.TxOut | null {
  const standard = provenOutput(cbor, hash, index);
  if (standard) return standard;
  try {
    return readMusashiRegistration(cbor, hash).body.outputs[index] ?? null;
  } catch {
    return null;
  }
}
