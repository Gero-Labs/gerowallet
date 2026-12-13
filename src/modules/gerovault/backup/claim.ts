/**
 * A backup holder's claim on a native vault's dated backup path (GV-71): every UTxO at the vault's
 * address to one address the claimant controls, and, when the vault's stake is registered, the
 * rewards withdrawn and the stake deregistered in the last transaction, its deposit refund going to
 * the claimant too.
 *
 * It is the close-out's sweep (`closeout/sweep.ts`) on the backup path: each transaction starts at
 * or after the date's slot, as the script requires (an hour behind the clock), and is signed by
 * the backup threshold of backup holders. A vault with more UTxOs than one transaction holds is
 * claimed in several; the one that ends staking is the last.
 *
 * Nothing here reads a Gero service: the UTxOs, the creating transactions and the stake account
 * come from whichever reader the screen passes (an independent provider), and the current slot is
 * the network's clock.
 */
import type { Cardano } from '@cardano-sdk/core';
import type { VaultChainReader } from '@/modules/gerovault/contracts';
import { readCloseOutDestination } from '@/modules/gerovault/closeout/destination';
import { planSweep, type SweepBatch } from '@/modules/gerovault/closeout/sweep';
import type { SpendProtocolParameters } from '@/modules/gerovault/spend/buildSpend';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

/** How far a claim's validity starts behind the network's clock once the date has passed. */
export const CLAIM_START_LAG_SLOTS = 60 * 60;

/** The vault's stake account as the reader reports it. */
export interface ClaimStake {
  readonly registered: boolean;
  readonly rewardsLovelace: bigint;
  /** The deposit the registration paid: what deregistering returns. */
  readonly depositLovelace: bigint;
}

export interface ClaimInput {
  /** A backup holder's context (`backupSpendContextOf`). */
  readonly context: VaultSpendContext;
  readonly utxos: readonly Cardano.Utxo[];
  /** bech32, typed or picked by the claimant. */
  readonly destination: string;
  readonly protocolParameters: SpendProtocolParameters;
  /** The network's clock (`backupPathSlotAt`). */
  readonly currentSlot: number;
  readonly stake: ClaimStake | null;
  readonly txCbor: VaultChainReader['txCbor'];
}

export type ClaimRefusal =
  /** The context is not a backup holder's on a dated backup path. */
  | 'not_backup_holder'
  /** The date's slot has not come: nothing to sign. */
  | 'before_date'
  /** Not an address on the vault's network, the vault itself, or a script address. */
  | 'destination'
  | 'nothing'
  | 'funds'
  | 'fee'
  | 'build';

export type ClaimPlan =
  | { readonly ok: true; readonly batches: readonly SweepBatch[]; readonly invalidBefore: number; readonly endsStaking: boolean }
  | { readonly ok: false; readonly reason: ClaimRefusal; readonly error?: unknown };

/** Plans the claim. Pure but for the creating transactions it reads to prove each input. */
export async function planClaim(input: ClaimInput): Promise<ClaimPlan> {
  const { context } = input;
  const after = context.backupAfterSlot;
  if (context.signingPath !== 'backup' || after === undefined) return { ok: false, reason: 'not_backup_holder' };
  if (!Number.isSafeInteger(input.currentSlot) || input.currentSlot < after) return { ok: false, reason: 'before_date' };
  // A key address only: never the vault (any stake part) and never a script, which the wallet cannot tell apart.
  const destination = readCloseOutDestination(input.destination, context, []);
  if (destination.ok !== true || destination.kind !== 'key') return { ok: false, reason: 'destination' };
  const stake = input.stake;
  // An hour behind the clock, never before the date. Not the clock itself: the ledger's tip runs
  // behind it, and a start past the tip is refused (seen on preprod). Not the date itself either:
  // every signer refuses a start more than seven days old (`MAX_VALIDITY_SLOTS`), and a claim may
  // come months after the date.
  const invalidBefore = Math.max(after, input.currentSlot - CLAIM_START_LAG_SLOTS);
  const plan = await planSweep({
    context,
    utxos: input.utxos,
    destination: destination.address,
    protocolParameters: input.protocolParameters,
    currentSlot: input.currentSlot,
    txCbor: input.txCbor,
    invalidBefore,
    ...(stake?.registered ? { endStaking: { depositLovelace: stake.depositLovelace, rewardsLovelace: stake.rewardsLovelace } } : {}),
  });
  if (plan.ok !== true) return { ok: false, reason: plan.reason, ...(plan.error !== undefined ? { error: plan.error } : {}) };
  return { ok: true, batches: plan.batches, invalidBefore, endsStaking: plan.batches.some(b => b.endsStaking) };
}
