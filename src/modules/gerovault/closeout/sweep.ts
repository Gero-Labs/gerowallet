/**
 * Closing out a native vault (GV-91): "withdraw everything" proposals. A native script cannot be
 * retired on chain, so closing out empties the address and ends staking, then keeps watching.
 *
 * A sweep spends exactly the UTxOs it is given (no coin selection) into ONE output at the
 * destination: every token and all the ADA but the fee. No change returns to the vault, which is
 * what the approval sheet labels a close-out (`review.ts`, `sweep`). The last batch may also end
 * staking: withdraw the rewards and deregister, the deposit refund going to the destination too.
 *
 * A vault with more UTxOs than one transaction holds is swept in batches, each at most 80% of the
 * transaction size and value size limits, so a batch built against parameters a little out of date
 * still fits. Every batch spends its own UTxOs: the owners sign and send them in any order.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { computeMinimumCoinQuantity, minFee } from '@cardano-sdk/tx-construction';
import { HexBlob } from '@cardano-sdk/util';
import type { UnsignedTxBundle, VaultChainReader } from '@/modules/gerovault/contracts';
import { FEE_PADDING_BYTES, estimatedWitness, normalizedUtxo, vaultUtxos, type BuiltSpend, type SpendProtocolParameters } from '@/modules/gerovault/spend/buildSpend';
import { stakeParts } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { DEFAULT_VALIDITY_SLOTS, MAX_BUNDLE_INPUTS, MAX_VALIDITY_SLOTS, NATIVE_FEE_MAX_LOVELACE } from '@/modules/gerovault/spend/constants';
import { spendError, VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

/** A batch uses at most this share of each per-transaction limit. */
export const SWEEP_LIMIT_SHARE = 0.8;
/**
 * While staking runs, the UTxO left to pay for ending it must be small: an existing token-free UTxO
 * of at most this much, or else the last batch returns `KEEP_FOR_STAKING_LOVELACE` to the vault. A
 * large one would sit at the vault for the whole waiting period (seen on preprod: 2,111 ADA).
 */
export const KEEP_FOR_STAKING_MAX = 10_000_000n;
export const KEEP_FOR_STAKING_LOVELACE = 2_000_000n;

/** End the vault's staking in this transaction: withdraw the rewards and get the deposit back. */
export interface EndStaking {
  readonly depositLovelace: bigint;
  readonly rewardsLovelace: bigint;
}

export interface SweepInput {
  readonly context: VaultSpendContext;
  /** Exactly the UTxOs this transaction spends, all at the vault's full address. */
  readonly utxos: readonly Cardano.Utxo[];
  /** bech32, checked with `readCloseOutDestination`. */
  readonly destination: string;
  readonly protocolParameters: SpendProtocolParameters;
  readonly currentSlot: number;
  readonly validitySlots?: number;
  readonly endStaking?: EndStaking;
  /** Return this much to the vault's full address, no token: what pays for ending staking later. */
  readonly keepLovelace?: bigint;
  /** The first slot the transaction is valid in: a claim on the dated backup path (GV-71). */
  readonly invalidBefore?: number;
}

export interface BuiltSweep extends BuiltSpend {
  /** The transaction as submitted, with the estimated witnesses: bytes. */
  readonly txSize: number;
  /** The one output's value, serialized: bytes. */
  readonly valueSize: number;
  /** What reaches the destination. */
  readonly output: { readonly lovelace: bigint; readonly assets: ReadonlyMap<Cardano.AssetId, bigint> };
}

function totals(utxos: readonly Cardano.Utxo[]): { lovelace: bigint; assets: Map<Cardano.AssetId, bigint> } {
  let lovelace = 0n;
  const assets = new Map<Cardano.AssetId, bigint>();
  for (const [, output] of utxos) {
    lovelace += BigInt(output.value.coins);
    for (const [id, quantity] of output.value.assets ?? []) assets.set(id, (assets.get(id) ?? 0n) + BigInt(quantity));
  }
  return { lovelace, assets };
}

/**
 * Builds one sweep. Throws `VaultSpendError`: `INSUFFICIENT_FUNDS` (nothing to spend, or the output
 * would hold less ADA than it needs), `FEE_TOO_HIGH`, `PARAMS_UNAVAILABLE`.
 */
export function buildVaultSweep(input: SweepInput): BuiltSweep {
  const { context, protocolParameters: params } = input;
  if (!params || !Number.isSafeInteger(input.currentSlot) || input.currentSlot < 0) {
    spendError('PARAMS_UNAVAILABLE', 'Protocol parameters and the chain tip are needed to build');
  }
  const validitySlots = input.validitySlots ?? DEFAULT_VALIDITY_SLOTS;
  if (!Number.isSafeInteger(validitySlots) || validitySlots < 1 || validitySlots > MAX_VALIDITY_SLOTS) {
    spendError('PARAMS_UNAVAILABLE', 'A proposal is valid for at most seven days');
  }
  const utxos = vaultUtxos(input.utxos, context).map(normalizedUtxo);
  if (utxos.length === 0 || utxos.length !== input.utxos.length) spendError('INSUFFICIENT_FUNDS', 'A sweep spends UTxOs at the vault\'s full address only');
  // In a fixed order, so the same UTxOs always build the same body.
  utxos.sort(([a], [b]) => (String(a.txId) < String(b.txId) ? -1 : String(a.txId) > String(b.txId) ? 1 : a.index - b.index));
  const parts = input.endStaking
    ? stakeParts({ kind: 'deregister', depositLovelace: input.endStaking.depositLovelace, rewardsLovelace: input.endStaking.rewardsLovelace }, context)
    : { certificates: [], withdrawals: [], coin: { deposit: 0n, reclaimDeposit: 0n, withdrawals: 0n } };
  const total = totals(utxos);
  const available = total.lovelace + parts.coin.withdrawals + parts.coin.reclaimDeposit;
  const address = Cardano.PaymentAddress(input.destination);
  const invalidHereafter = input.currentSlot + validitySlots;

  const keep = input.keepLovelace ?? 0n;
  const back = keep > 0n ? [{ address: Cardano.PaymentAddress(context.baseAddress), value: { coins: keep } }] : [];
  const body = (fee: bigint): Cardano.TxBody => ({
    inputs: utxos.map(([txIn]) => ({ txId: txIn.txId, index: txIn.index })),
    outputs: [{ address, value: { coins: available - fee - keep, assets: total.assets } }, ...back],
    fee,
    validityInterval: {
      ...(input.invalidBefore !== undefined ? { invalidBefore: Cardano.Slot(input.invalidBefore) } : {}),
      invalidHereafter: Cardano.Slot(invalidHereafter),
    },
    ...(parts.certificates.length > 0 ? { certificates: parts.certificates } : {}),
    ...(parts.withdrawals.length > 0 ? { withdrawals: parts.withdrawals } : {}),
  });
  const witness = estimatedWitness(context, { stake: !!input.endStaking });
  const tx = (fee: bigint): Cardano.Tx => ({ id: Cardano.TransactionId('0'.repeat(64)), body: body(fee), witness });

  // The fee is sized on the transaction it pays for; a larger fee can only lengthen the fee field.
  let fee = 0n;
  for (let round = 0; round < 4; round++) {
    const next = minFee(tx(fee), utxos, params) + FEE_PADDING_BYTES * BigInt(params.minFeeCoefficient);
    if (next <= fee) break;
    fee = next;
  }
  if (fee > NATIVE_FEE_MAX_LOVELACE) spendError('FEE_TOO_HIGH', 'The fee is above the native vault bound', fee.toString());
  const output = body(fee).outputs[0];
  const needed = computeMinimumCoinQuantity(params.coinsPerUtxoByte)(output);
  if (output.value.coins < needed) spendError('INSUFFICIENT_FUNDS', 'The sweep would leave the output below its minimum ADA', needed.toString());

  const bodyCbor = Serialization.TransactionBody.fromCore(body(fee)).toCbor();
  const written = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  const txSize = Serialization.Transaction.fromCore(tx(fee)).toCbor().length / 2;
  const valueSize = Serialization.Value.fromCore(output.value).toCbor().length / 2;
  return Object.freeze({
    bodyCbor,
    txId: written.hash(),
    inputs: Object.freeze(written.inputs().toCore().map(({ txId, index }) => Object.freeze({ txId: String(txId), index }))),
    fee,
    invalidHereafter,
    txSize,
    valueSize,
    output: Object.freeze({ lovelace: output.value.coins, assets: total.assets }),
  });
}

/** Whether a built sweep stays inside the share of the limits a batch may use. */
export function withinBatchLimits(built: BuiltSweep, params: Pick<SpendProtocolParameters, 'maxTxSize' | 'maxValueSize'>): boolean {
  return built.txSize <= Math.floor(params.maxTxSize * SWEEP_LIMIT_SHARE)
    && built.valueSize <= Math.floor(params.maxValueSize * SWEEP_LIMIT_SHARE)
    && built.inputs.length <= MAX_BUNDLE_INPUTS
    && built.fee <= NATIVE_FEE_MAX_LOVELACE;
}

export interface SweepBatch {
  readonly utxos: readonly Cardano.Utxo[];
  readonly built: BuiltSweep;
  readonly bundle: UnsignedTxBundle;
  /** This batch also ends staking. */
  readonly endsStaking: boolean;
}

export interface SweepPlanInput extends Omit<SweepInput, 'utxos' | 'endStaking'> {
  readonly utxos: readonly Cardano.Utxo[];
  readonly txCbor: VaultChainReader['txCbor'];
  /**
   * The vault's stake is registered and staking is not ended yet: one UTxO stays at the vault to pay
   * the proposal that ends it later (`kept`).
   */
  readonly keepForStaking?: boolean;
  /** End staking in the last batch (once the waiting period is over). */
  readonly endStaking?: EndStaking;
}

export type SweepPlan =
  | {
      readonly ok: true;
      readonly batches: readonly SweepBatch[];
      /** The UTxO left at the vault to pay for ending staking, when one small enough was there. */
      readonly kept?: Cardano.Utxo;
      /** What stays at the vault for ending staking: the kept UTxO's ADA, or what the last batch returns. 0 when nothing stays. */
      readonly keptLovelace: bigint;
    }
  | { readonly ok: false; readonly reason: 'nothing' | 'funds' | 'fee' | 'build'; readonly error?: unknown };

/**
 * The UTxO that stays while staking is not ended: the smallest holding no token, when it is small
 * (`KEEP_FOR_STAKING_MAX`). Undefined otherwise: the last batch then returns a small one.
 */
export function keptForStaking(utxos: readonly Cardano.Utxo[]): Cardano.Utxo | undefined {
  const bySize = [...utxos].sort(([, a], [, b]) => (BigInt(a.value.coins) < BigInt(b.value.coins) ? -1 : BigInt(a.value.coins) > BigInt(b.value.coins) ? 1 : 0));
  const small = bySize.find(([, o]) => (o.value.assets?.size ?? 0) === 0);
  return small && BigInt(small[1].value.coins) <= KEEP_FOR_STAKING_MAX ? small : undefined;
}

const refOf = ([txIn]: Cardano.Utxo): string => `${String(txIn.txId)}#${txIn.index}`;
const codeOf = (error: unknown): string | undefined => (error instanceof VaultSpendError ? error.code : undefined);

/**
 * Plans the close-out sweeps of the vault's UTxOs: batches filled in order of size (largest first, so
 * the many small ones share the later batches), each grown while it stays within the batch limits
 * with room left for what the last batch alone carries.
 */
export async function planSweep(input: SweepPlanInput): Promise<SweepPlan> {
  const all = vaultUtxos(input.utxos, input.context);
  const keeping = !!input.keepForStaking && !input.endStaking;
  const kept = keeping ? keptForStaking(all) : undefined;
  // No small UTxO to keep: the last batch returns one.
  const keepLovelace = keeping && !kept ? KEEP_FOR_STAKING_LOVELACE : 0n;
  const pool = all
    .filter(u => !kept || refOf(u) !== refOf(kept))
    .sort(([, a], [, b]) => (BigInt(a.value.coins) > BigInt(b.value.coins) ? -1 : BigInt(a.value.coins) < BigInt(b.value.coins) ? 1 : 0));
  if (pool.length === 0) return { ok: false, reason: 'nothing' };

  const build = (utxos: readonly Cardano.Utxo[], endStaking?: EndStaking, keep = 0n): BuiltSweep => buildVaultSweep({
    context: input.context,
    utxos,
    destination: input.destination,
    protocolParameters: input.protocolParameters,
    currentSlot: input.currentSlot,
    ...(input.validitySlots !== undefined ? { validitySlots: input.validitySlots } : {}),
    ...(endStaking ? { endStaking } : {}),
    ...(keep > 0n ? { keepLovelace: keep } : {}),
    ...(input.invalidBefore !== undefined ? { invalidBefore: input.invalidBefore } : {}),
  });

  const groups: Cardano.Utxo[][] = [];
  let current: Cardano.Utxo[] = [];
  try {
    for (const utxo of pool) {
      const next = [...current, utxo];
      let fits = true;
      try {
        // Sized as the last batch: ending staking, or the output returned to the vault, goes on
        // whichever batch ends up last, and must not push it over the limits.
        fits = withinBatchLimits(build(next, input.endStaking, keepLovelace), input.protocolParameters);
      } catch (error) {
        // A batch of dust may not cover its own fee yet: add more before judging it.
        if (codeOf(error) !== 'INSUFFICIENT_FUNDS') fits = false;
      }
      if (fits || current.length === 0) current = next;
      else {
        groups.push(current);
        current = [utxo];
      }
    }
    if (current.length > 0) groups.push(current);

    const batches: SweepBatch[] = [];
    for (let i = 0; i < groups.length; i++) {
      const last = i === groups.length - 1;
      const endStaking = last ? input.endStaking : undefined;
      const built = build(groups[i], endStaking, last ? keepLovelace : 0n);
      if (!withinBatchLimits(built, input.protocolParameters)) return { ok: false, reason: 'fee' };
      const bundle = await createUnsignedBundle(input.context, built, input.txCbor);
      batches.push(Object.freeze({ utxos: groups[i], built, bundle, endsStaking: !!endStaking }));
    }
    return { ok: true, batches, ...(kept ? { kept } : {}), keptLovelace: kept ? BigInt(kept[1].value.coins) : keepLovelace };
  } catch (error) {
    if (codeOf(error) === 'INSUFFICIENT_FUNDS') return { ok: false, reason: 'funds', error };
    if (codeOf(error) === 'FEE_TOO_HIGH') return { ok: false, reason: 'fee', error };
    return { ok: false, reason: 'build', error };
  }
}
