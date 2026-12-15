/**
 * A checked payout list as vault proposals (GV-94): as few as fit the transaction size and the native
 * fee bound, in list order. A part that does not fit is halved until it does.
 *
 * Every part spends its own UTxOs: the inputs one part takes are not offered to the next, so the
 * owners can sign and send the parts in any order and none spends what another spends. A vault whose
 * funds sit in too few UTxOs to give each part its own cannot be split that way (`too_few_utxos`):
 * the page says so, and a shorter list is the way on.
 */
import type { Cardano } from '@cardano-sdk/core';
import type { UnsignedTxBundle, VaultChainReader } from '@/modules/gerovault/contracts';
import { buildVaultSpend, vaultUtxos, type BuiltSpend, type SpendProtocolParameters } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { PayoutRow } from './payoutList';

/** The most rows one proposal is tried with; a part halves from here when it does not fit. */
export const MAX_ROWS_PER_PROPOSAL = 150;

export interface PayoutPart {
  readonly rows: readonly PayoutRow[];
  readonly built: BuiltSpend;
  readonly bundle: UnsignedTxBundle;
}

export type PayoutSplit =
  | { readonly ok: true; readonly parts: readonly PayoutPart[] }
  | { readonly ok: false; readonly reason: 'funds' | 'too_few_utxos' | 'fee' | 'build'; readonly error?: unknown };

export interface SplitInput {
  readonly publicMessage?: string;
  readonly context: VaultSpendContext;
  readonly utxos: readonly Cardano.Utxo[];
  readonly protocolParameters: SpendProtocolParameters;
  readonly currentSlot: number;
  readonly txCbor: VaultChainReader['txCbor'];
  readonly random?: () => number;
}

const codeOf = (error: unknown): string | undefined => (error instanceof VaultSpendError ? error.code : undefined);
const detailOf = (error: unknown): unknown => (error as { detail?: unknown } | null)?.detail;

/** The part was too large: the transaction size limit (no room for inputs) or the native fee bound. */
function tooLarge(error: unknown): boolean {
  return codeOf(error) === 'FEE_TOO_HIGH' || (codeOf(error) === 'INSUFFICIENT_FUNDS' && detailOf(error) === 'MaximumInputCountExceeded');
}

export async function splitPayout(rows: readonly PayoutRow[], input: SplitInput): Promise<PayoutSplit> {
  let remaining = vaultUtxos(input.utxos, input.context);
  const parts: PayoutPart[] = [];
  let start = 0;
  while (start < rows.length) {
    let size = Math.min(MAX_ROWS_PER_PROPOSAL, rows.length - start);
    let built: BuiltSpend | null = null;
    while (!built) {
      const chunk = rows.slice(start, start + size);
      try {
        built = await buildVaultSpend({
          context: input.context,
          utxos: remaining,
          recipients: chunk.map(row => row.recipient),
          publicMessage: input.publicMessage,
          protocolParameters: input.protocolParameters,
          currentSlot: input.currentSlot,
          ...(input.random ? { random: input.random } : {}),
        });
      } catch (error) {
        if (tooLarge(error) && size > 1) {
          size = Math.ceil(size / 2);
          continue;
        }
        if (codeOf(error) === 'INSUFFICIENT_FUNDS' && parts.length > 0) return { ok: false, reason: 'too_few_utxos', error };
        if (codeOf(error) === 'INSUFFICIENT_FUNDS') return { ok: false, reason: 'funds', error };
        if (codeOf(error) === 'FEE_TOO_HIGH') return { ok: false, reason: 'fee', error };
        return { ok: false, reason: 'build', error };
      }
    }
    const bundle = await createUnsignedBundle(input.context, built, input.txCbor);
    parts.push(Object.freeze({ rows: rows.slice(start, start + size), built, bundle }));
    const taken = new Set(built.inputs.map(i => `${i.txId}#${i.index}`));
    remaining = remaining.filter(([txIn]) => !taken.has(`${String(txIn.txId)}#${txIn.index}`));
    start += size;
  }
  return { ok: true, parts };
}
