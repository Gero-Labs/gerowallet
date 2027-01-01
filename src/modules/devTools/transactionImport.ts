import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { ed25519 } from '@noble/curves/ed25519';
import { fromHex } from '@/shared/gerovault/decode/cbor';
import { auxiliaryHash } from '@/shared/utils/cip20Cbor';
import { mergeCosignWitness } from '@/shared/utils/cosignWitness';

export interface ImportedTransaction {
  readonly cbor: string;
  readonly tx: Cardano.Tx;
}

/** Only full, readable transactions go from inspection to wallet actions.
 * In particular, an imported partial signature must cover this exact body. */
export function reviewProblem({ cbor, tx }: ImportedTransaction, network: Cardano.NetworkId): string | null {
  try {
    const original = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
    if (!original.isValid() || !tx.isValid) return 'dev.markedFailed';
    const body = tx.body;
    if (original.getId() !== tx.id || !body.inputs.length || body.fee < 0n) return 'dev.badTransaction';
    const addresses = [
      ...body.outputs.map(output => output.address),
      ...(body.collateralReturn ? [body.collateralReturn.address] : []),
      ...(body.withdrawals ?? []).map(w => w.stakeAddress),
    ];
    if ((body.networkId != null && body.networkId !== network)
      || addresses.some(address => Cardano.Address.fromString(address)?.getNetworkId() !== network)) return 'dev.wrongNetwork';
    const aux = original.auxiliaryData();
    if ((aux ? auxiliaryHash(aux.toCbor()) : undefined) !== body.auxiliaryDataHash) return 'dev.badMetadata';
    const signatures = original.witnessSet().vkeys()?.toCore() ?? [];
    if (signatures.length !== tx.witness.signatures.size || signatures.some(([key, sig]) =>
      !ed25519.verify(fromHex(sig), fromHex(tx.id), fromHex(key), { zip215: false }))) return 'dev.badSignatures';
    return null;
  } catch {
    return 'dev.badTransaction';
  }
}

/** Add verified key witnesses only. Reuse the original encoded scripts, redeemers,
 * datums, body and auxiliary data, including non-default encodings from other wallets. */
export async function addWitnesses({ cbor, tx }: ImportedTransaction, witnesses: string): Promise<string> {
  const original = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor));
  const set = original.witnessSet();
  const merged = await mergeCosignWitness(cbor, tx.id, set.toCbor(), witnesses);
  const keys = Serialization.TransactionWitnessSet.fromCbor(HexBlob(merged)).vkeys();
  if (!keys) throw new Error('No new key witnesses');
  const body = original.body().toCbor();
  set.setVkeys(keys);
  original.setWitnessSet(set);
  const result = original.toCbor();
  const written = Serialization.Transaction.fromCbor(Serialization.TxCBOR(result));
  if (written.body().toCbor() !== body || written.getId() !== tx.id) throw new Error('Transaction changed');
  return result;
}
