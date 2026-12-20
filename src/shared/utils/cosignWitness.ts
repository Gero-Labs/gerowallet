import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { ed25519 } from '@noble/curves/ed25519';
import { mergeWitnessSets } from '@/shared/utils/witnessSets';

/**
 * A second party's witness set for a transaction the wallet has signed (Gero Drops' treasury,
 * co-signed by Nexus), checked before it is merged. The answer comes from a server, so nothing
 * in it is taken on its word:
 *
 * - it is a witness set holding vkey witnesses only: no bootstrap witness, script, datum or
 *   redeemer, which could change what the transaction's scripts see;
 * - every signature verifies (ed25519) over the id computed here from the prepared CBOR, which
 *   must also be the id the worker named;
 * - no witness is for a key the user's witness set already signs with, and no key twice;
 * - after the merge the user's witness set is exactly as it was, plus the new signatures.
 *
 * Anything else throws CosignWitnessError, and the caller submits nothing.
 */

export class CosignWitnessError extends Error {
  constructor(reason: string) {
    super(`Co-signature refused: ${reason}`);
    this.name = 'CosignWitnessError';
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

function bytes(hexText: string): Uint8Array {
  return Uint8Array.from(Buffer.from(hexText, 'hex'));
}

function readWitnessSet(cbor: string, label: string): Serialization.TransactionWitnessSet {
  try {
    return Serialization.TransactionWitnessSet.fromCbor(HexBlob(cbor));
  } catch {
    throw new CosignWitnessError(`${label} is not a witness set`);
  }
}

function signatures(set: Serialization.TransactionWitnessSet): [string, string][] {
  return (set.vkeys()?.toCore() ?? []).map(([vkey, signature]) => [String(vkey).toLowerCase(), String(signature).toLowerCase()]);
}

/** The witness set with its signatures taken out, as CBOR: what must not change in a merge. */
function withoutSignatures(set: Serialization.TransactionWitnessSet): string {
  const core = set.toCore();
  return String(Serialization.TransactionWitnessSet.fromCore({ ...core, signatures: new Map() }).toCbor());
}

const hasAny = (set: { toCore(): unknown } | undefined): boolean => {
  const items = set?.toCore();
  return Array.isArray(items) && items.length > 0;
};

/** The id of the prepared transaction, from its own bytes. */
function transactionId(txCbor: string): string {
  try {
    return String(Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor)).getId()).toLowerCase();
  } catch {
    throw new CosignWitnessError('the transaction does not read');
  }
}

/**
 * Check `cosignHex` against the prepared transaction and the user's witness set and return the two
 * merged (`mergeWitnessSets`). Throws CosignWitnessError on any failed check.
 */
export async function mergeCosignWitness(
  txCbor: string,
  expectedTxId: string,
  userWitnessHex: string,
  cosignHex: string,
): Promise<string> {
  const txId = transactionId(txCbor);
  if (txId !== expectedTxId.toLowerCase()) throw new CosignWitnessError('the transaction id does not match');

  const user = readWitnessSet(userWitnessHex, 'the user witness');
  const userSignatures = signatures(user);
  const userKeys = new Set(userSignatures.map(([vkey]) => vkey));

  const cosign = readWitnessSet(cosignHex, 'the answer');
  if (
    hasAny(cosign.bootstraps()) ||
    hasAny(cosign.nativeScripts()) ||
    hasAny(cosign.plutusV1Scripts()) ||
    hasAny(cosign.plutusV2Scripts()) ||
    hasAny(cosign.plutusV3Scripts()) ||
    hasAny(cosign.plutusData()) ||
    hasAny(cosign.redeemers())
  ) {
    throw new CosignWitnessError('the answer carries more than vkey witnesses');
  }
  const added = signatures(cosign);
  if (added.length === 0) throw new CosignWitnessError('the answer carries no signature');

  const message = bytes(txId);
  const seen = new Set<string>();
  for (const [vkey, signature] of added) {
    if (!HEX64.test(vkey) || !HEX128.test(signature)) throw new CosignWitnessError('a witness does not read');
    if (userKeys.has(vkey) || seen.has(vkey)) throw new CosignWitnessError('a key is signed for twice');
    seen.add(vkey);
    let valid = false;
    try {
      valid = ed25519.verify(bytes(signature), message, bytes(vkey), { zip215: false });
    } catch {
      valid = false;
    }
    if (!valid) throw new CosignWitnessError('a signature does not verify');
  }

  const merged = await mergeWitnessSets(userWitnessHex, cosignHex);
  const mergedSet = readWitnessSet(merged, 'the merged witness');
  const mergedSignatures = new Map(signatures(mergedSet));
  if (
    mergedSignatures.size !== userSignatures.length + added.length ||
    ![...userSignatures, ...added].every(([vkey, signature]) => mergedSignatures.get(vkey) === signature) ||
    withoutSignatures(mergedSet) !== withoutSignatures(user)
  ) {
    throw new CosignWitnessError('the merge changed the user witness');
  }
  return merged;
}
