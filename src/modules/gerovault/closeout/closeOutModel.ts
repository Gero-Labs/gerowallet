/**
 * Where a vault's close-out stands (GV-91), from what the chain says now and what this device
 * remembers (`VaultRecord.closeOut`). Pure.
 *
 * - `sweep`: there is something to withdraw. While the stake is registered and the waiting period
 *   runs, one UTxO stays (`keptForStaking`) to pay for ending staking later.
 * - `waiting`: only that UTxO is left; ending staking is offered from `endStakingFrom`.
 * - `end_staking`: the waiting period is over: the last proposal withdraws the rewards, deregisters
 *   and sends what is left, the refund included.
 * - `needs_input`: the stake is registered but the vault holds nothing to pay a transaction with.
 * - `closed`: nothing left and not staking. A later deposit turns it back into `sweep`.
 * - `retire_drep`: the vault is a registered DRep. Its deposit is refunded only by a retirement the
 *   owners sign, and only while the vault can still pay that transaction's fee, so it comes first:
 *   nothing is swept before it (the backup holders cannot retire it: the DRep script is the owners').
 */
import type { VaultNetwork } from '@/shared/gerovault';

/** Rewards for the last epochs arrive 10 to 15 days late: ending staking waits this many epochs. */
export const END_STAKING_WAIT_EPOCHS = 3;

/** Epoch length in milliseconds, by network. */
export const EPOCH_MS: Readonly<Record<VaultNetwork, number>> = {
  mainnet: 5 * 24 * 3600 * 1000,
  preprod: 5 * 24 * 3600 * 1000,
  preview: 24 * 3600 * 1000,
};

export type CloseOutStage = 'retire_drep' | 'sweep' | 'waiting' | 'end_staking' | 'needs_input' | 'closed';

export interface CloseOutFacts {
  readonly network: VaultNetwork;
  /** UTxOs at the vault's full address. */
  readonly utxoCount: number;
  /** The vault holds only the small UTxO kept to pay for ending staking (`keptForStaking`). */
  readonly onlyKept?: boolean;
  readonly stakeRegistered: boolean;
  /** The vault is registered as a DRep: its deposit waits for a retirement. */
  readonly drepRegistered?: boolean;
  /** When this device started the close-out (ms), if it did. */
  readonly startedAt?: number;
  readonly now: number;
}

/** From when ending staking is offered: the waiting period after the close-out started. */
export function endStakingFrom(startedAt: number, network: VaultNetwork): number {
  return startedAt + END_STAKING_WAIT_EPOCHS * EPOCH_MS[network];
}

export function closeOutStage(facts: CloseOutFacts): CloseOutStage {
  if (facts.drepRegistered) return facts.utxoCount > 0 ? 'retire_drep' : 'needs_input';
  if (!facts.stakeRegistered) return facts.utxoCount > 0 ? 'sweep' : 'closed';
  const waited = facts.startedAt !== undefined && facts.now >= endStakingFrom(facts.startedAt, facts.network);
  if (facts.utxoCount === 0) return 'needs_input';
  if (waited) return 'end_staking';
  // A single large UTxO is swept too; only the small one kept for ending staking waits.
  return facts.onlyKept ? 'waiting' : 'sweep';
}
