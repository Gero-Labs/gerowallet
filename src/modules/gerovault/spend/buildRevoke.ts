/**
 * Revoking a proposal on chain (GV-27): a vault transaction that moves nothing out of the vault
 * and spends one of the proposal's own inputs, so its signed body can never confirm. Cancelling
 * only asks the other owners' devices to stop; signatures already given stay valid until the body
 * expires, and this is what ends them.
 *
 * One input is enough: a transaction is valid only while every input it names is unspent. The
 * input is chosen so the revoke turns as few other open proposals stale as it can (those that
 * spend the same input stop too), then the smallest one, and it must pay the fee by itself.
 * Only when none can does it spend every input the proposal holds in the vault, merged.
 *
 * The output goes to the vault's full address, plain, as change does in any spend: the approval
 * sheet reads the result as a transaction where only the fee leaves the vault. Like any spend it
 * needs the vault's threshold of signatures, and it expires as a spend does.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { computeMinimumCoinQuantity, minFee, tokenBundleSizeExceedsLimit } from '@cardano-sdk/tx-construction';
import { HexBlob } from '@cardano-sdk/util';
import type { BundleInputRef } from '@/modules/gerovault/contracts';
import { estimatedWitness, FEE_PADDING_BYTES, normalizedUtxo, vaultUtxos, type BuiltSpend, type SpendProtocolParameters } from './buildSpend';
import { DEFAULT_VALIDITY_SLOTS, MAX_VALIDITY_SLOTS, NATIVE_FEE_MAX_LOVELACE } from './constants';
import { spendError } from './errors';
import type { VaultSpendContext } from './vaultSpendContext';

export interface BuildRevokeInput {
  readonly context: VaultSpendContext;
  /** UTxOs a chain reader returned for the vault's address. Others are ignored. */
  readonly utxos: readonly Cardano.Utxo[];
  /** The inputs of the proposal to revoke, as its body names them. */
  readonly target: readonly BundleInputRef[];
  /** The inputs of the vault's other open proposals: an input they share is avoided when another will do. */
  readonly others?: readonly (readonly BundleInputRef[])[];
  readonly protocolParameters: SpendProtocolParameters;
  /** The chain tip's slot: the revoke is valid until `currentSlot + validitySlots`. */
  readonly currentSlot: number;
  /** Default 48 hours, at most 7 days. */
  readonly validitySlots?: number;
}

export interface BuiltRevoke extends BuiltSpend {
  /** The proposal's inputs this transaction spends. */
  readonly revokes: readonly BundleInputRef[];
}

const refKey = (ref: { txId: string | Cardano.TransactionId; index: number }): string => `${String(ref.txId)}#${ref.index}`;

function sumValue(utxos: readonly Cardano.Utxo[]): Cardano.Value {
  let coins = 0n;
  const assets = new Map<Cardano.AssetId, bigint>();
  for (const [, output] of utxos) {
    coins += output.value.coins;
    for (const [id, quantity] of output.value.assets ?? []) assets.set(id, (assets.get(id) ?? 0n) + quantity);
  }
  return { coins, assets };
}

/**
 * The body spending `spent` back to the vault, its fee sized for the transaction as submitted.
 * `undefined` when what is left after the fee cannot be a valid output.
 */
function revokeBody(spent: readonly Cardano.Utxo[], context: VaultSpendContext, params: SpendProtocolParameters, invalidHereafter: number) {
  const total = sumValue(spent);
  if (total.assets && total.assets.size > 0 && tokenBundleSizeExceedsLimit(params.maxValueSize)(total.assets)) return undefined;
  const address = Cardano.PaymentAddress(context.baseAddress);
  const body = (fee: bigint): Cardano.TxBody => ({
    inputs: spent.map(([input]) => ({ txId: input.txId, index: input.index })),
    outputs: [{ address, value: { coins: total.coins - fee, assets: total.assets ?? new Map() } }],
    fee,
    validityInterval: { invalidHereafter: Cardano.Slot(invalidHereafter) },
  });
  // The fee is part of the body it pays for: raised until it covers the body it is written in.
  let fee = 0n;
  for (let i = 0; i < 8; i++) {
    const tx: Cardano.Tx = { id: Cardano.TransactionId('0'.repeat(64)), body: body(fee), witness: estimatedWitness(context) };
    const needed = minFee(tx, [...spent], params) + FEE_PADDING_BYTES * BigInt(params.minFeeCoefficient);
    if (needed <= fee) break;
    fee = needed;
  }
  const result = body(fee);
  const output = result.outputs[0];
  if (output.value.coins < computeMinimumCoinQuantity(params.coinsPerUtxoByte)(output)) return undefined;
  return { body: result, fee };
}

/**
 * Builds the body of a revoke. Throws `VaultSpendError`: `NOTHING_TO_REVOKE` when none of the
 * proposal's inputs is still in the vault (it can no longer go through anyway), `INSUFFICIENT_FUNDS`
 * when those inputs cannot pay the fee, `FEE_TOO_HIGH`, `PARAMS_UNAVAILABLE`.
 */
export function buildVaultRevoke(input: BuildRevokeInput): BuiltRevoke {
  const { context, protocolParameters: params } = input;
  if (!params || !Number.isSafeInteger(input.currentSlot) || input.currentSlot < 0) {
    spendError('PARAMS_UNAVAILABLE', 'Protocol parameters and the chain tip are needed to build');
  }
  const validitySlots = input.validitySlots ?? DEFAULT_VALIDITY_SLOTS;
  if (!Number.isSafeInteger(validitySlots) || validitySlots < 1 || validitySlots > MAX_VALIDITY_SLOTS) {
    spendError('PARAMS_UNAVAILABLE', 'A proposal is valid for at most seven days');
  }
  const invalidHereafter = input.currentSlot + validitySlots;

  const wanted = new Set((Array.isArray(input.target) ? input.target : []).map(refKey));
  const held = vaultUtxos(input.utxos, context).map(normalizedUtxo).filter(([txIn]) => wanted.has(refKey(txIn)));
  if (held.length === 0) spendError('NOTHING_TO_REVOKE', 'None of the proposal\'s inputs is still in the vault');

  const shared = new Map<string, number>();
  for (const other of input.others ?? []) {
    for (const key of new Set(other.map(refKey))) shared.set(key, (shared.get(key) ?? 0) + 1);
  }
  const ranked = [...held].sort((a, b) => {
    const byShared = (shared.get(refKey(a[0])) ?? 0) - (shared.get(refKey(b[0])) ?? 0);
    if (byShared !== 0) return byShared;
    const byCoins = a[1].value.coins - b[1].value.coins;
    return byCoins < 0n ? -1 : byCoins > 0n ? 1 : refKey(a[0]).localeCompare(refKey(b[0]));
  });

  let built: ReturnType<typeof revokeBody> = undefined;
  for (const utxo of ranked) {
    built = revokeBody([utxo], context, params, invalidHereafter);
    if (built) break;
  }
  if (!built && held.length > 1) built = revokeBody(held, context, params, invalidHereafter);
  if (!built) return spendError('INSUFFICIENT_FUNDS', 'The proposal\'s inputs cannot pay the fee of a revoke');
  if (built.fee > NATIVE_FEE_MAX_LOVELACE) spendError('FEE_TOO_HIGH', 'The fee is above the native vault bound', built.fee.toString());

  const bodyCbor = Serialization.TransactionBody.fromCore(built.body).toCbor();
  // Read back what was written: the inputs in the serialized order, and the id of these exact bytes.
  const written = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  const inputs = Object.freeze(written.inputs().toCore().map(({ txId, index }) => Object.freeze({ txId: String(txId), index })));
  return Object.freeze({
    bodyCbor,
    txId: written.hash(),
    inputs,
    fee: built.fee,
    invalidHereafter,
    revokes: inputs,
  });
}
