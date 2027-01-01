import { Cardano, Serialization } from '@cardano-sdk/core';
import { blake2bHex } from 'blakejs';

/**
 * Decode a history row. An already-confirmed transaction can use a certificate
 * the SDK cannot display yet. Keep its original signed envelope and provider
 * UTxOs when the original body matches the requested chain transaction ID.
 */
export function decodeConfirmedTransaction(cbor: string, expectedId: string): Cardano.Tx | Pick<Cardano.Tx, 'id'> {
  const encoded = Serialization.TxCBOR(cbor);
  let decoded: Cardano.Tx;
  try {
    decoded = Serialization.TxCBOR.deserialize(encoded);
  } catch (sdkError) {
    const reader = new Serialization.CborReader(encoded);
    const length = reader.readStartArray();
    if ((length !== 3 && length !== 4) || reader.peekState() !== Serialization.CborReaderState.StartMap) throw sdkError;
    const body = reader.readEncodedValue();
    if (reader.peekState() !== Serialization.CborReaderState.StartMap) throw sdkError;
    reader.skipValue(); // Witness set
    if (length === 4) reader.readBoolean();
    reader.skipValue(); // Auxiliary data or null
    reader.readEndArray();
    if (reader.getBytesRemaining() || blake2bHex(body, undefined, 32) !== expectedId) throw sdkError;
    return { id: Cardano.TransactionId(expectedId) };
  }
  if (decoded.id !== expectedId) throw new Error('Transaction body does not match the confirmed hash');
  return decoded;
}
