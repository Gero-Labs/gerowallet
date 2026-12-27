import { type Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { Paginate } from '@/models/types';
import { coalesceValueQuantities, filterOutCollateralFromUTxOs, getUtxos } from '@/chrome/serialization';
import { toTransactionUnspentOutput } from '@/shared/utils/utxoCbor';
import { MAX_ANSWER_BYTES, answerBytes } from './answerSize';

const AMOUNT_NEEDS_PAGES = 'Too many UTxOs are needed for this amount to send at once. Ask for them in pages.';

/** `{ amount, paginate }`, or the same two by position, as CIP-30 has them. Either may be missing or null. */
function readParams(params: unknown): { amount?: string; paginate?: Paginate } {
  const { amount, paginate } = (Array.isArray(params) ? { amount: params[0], paginate: params[1] } : params ?? {}) as
    { amount?: string | null; paginate?: Paginate | null };
  return { amount: amount ?? undefined, paginate: paginate ?? undefined };
}

/** The UTxOs with the most ADA that fit in one answer, in the wallet's own order. */
function largestThatFit(utxos: Cardano.Utxo[]): { hexes: string[]; total: Serialization.Value } {
  const all = utxos.map((utxo) => {
    const output = toTransactionUnspentOutput(utxo);
    const value = output.output().amount();
    return { hex: String(output.toCbor()), value, coin: value.coin(), kept: false };
  });
  let room = MAX_ANSWER_BYTES - answerBytes([]);
  for (const entry of [...all].sort((a, b) => (a.coin > b.coin ? -1 : a.coin < b.coin ? 1 : 0))) {
    const size = answerBytes(entry.hex) + 1; // and its comma
    if (size > room) continue;
    room -= size;
    entry.kept = true;
  }
  const kept = all.filter((entry) => entry.kept);
  return { hexes: kept.map((entry) => entry.hex), total: coalesceValueQuantities(kept.map((entry) => entry.value)) };
}

/** Whether `total` holds the ADA and every token of `target`. */
function covers(total: Serialization.Value, target: Serialization.Value): boolean {
  const held = total.multiasset();
  return total.coin() >= target.coin()
    && [...(target.multiasset() ?? [])].every(([asset, quantity]) => (held?.get(asset) ?? 0n) >= quantity);
}

/**
 * The answer to `cardano_getUtxos`. When the UTxOs are too many for one message, those with the most ADA go.
 * A page is never cut short: a dApp that walks the pages has to see every UTxO.
 */
export function cardanoUtxosAnswer(
  params: unknown,
  utxos: Cardano.Utxo[],
  collateral: Cardano.Utxo,
): { result: string[] | null } | { error: string } {
  const { amount, paginate } = readParams(params);
  const usual = getUtxos(amount, paginate, utxos, collateral);
  if (!usual) return { result: null };
  const result = usual.map((utxo) => String(utxo.toCbor()));
  if (paginate || answerBytes(result) <= MAX_ANSWER_BYTES) return { result };

  const { hexes, total } = largestThatFit(filterOutCollateralFromUTxOs(utxos, collateral));
  if (amount && !covers(total, Serialization.Value.fromCbor(HexBlob(amount)))) return { error: AMOUNT_NEEDS_PAGES };
  return { result: hexes };
}
