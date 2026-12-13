// Staking proposals through the existing proposal flow: the proposer's own witness file carries
// the stake witness, and a staking proposal is not mistaken for a revoke.
import { describe, expect, it } from 'vitest';
import { movesNothing } from '@/modules/gerovault/proposals/revokeModel';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import { witnessesOf, type VerifiedSignature } from '@/modules/gerovault/spend/witnesses';

const review = (stake: { certificates: unknown[]; withdrawnLovelace: bigint }) =>
  ({ status: 'ready', outputs: [{ index: 0, kind: 'change' }], stake: { ...stake, depositPaidLovelace: 0n, depositRefundedLovelace: 0n } }) as unknown as SpendReview;

describe('a staking proposal', () => {
  it('is not a revoke, though all of its outputs return to the vault', () => {
    expect(movesNothing(review({ certificates: [{ kind: 'stake_delegation' }], withdrawnLovelace: 0n }))).toBe(false);
    expect(movesNothing(review({ certificates: [], withdrawnLovelace: 1n }))).toBe(false);
    expect(movesNothing(review({ certificates: [], withdrawnLovelace: 0n }))).toBe(true);
  });

  it('puts both of an owner\'s witnesses in the file made from their signature', () => {
    const payment = { vkey: 'aa'.repeat(32), signature: 'bb'.repeat(64) };
    const stake = { vkey: 'cc'.repeat(32), signature: 'dd'.repeat(64) };
    expect(witnessesOf({ witness: payment, stakeWitness: stake } as VerifiedSignature)).toEqual([payment, stake]);
    expect(witnessesOf({ witness: payment } as VerifiedSignature)).toEqual([payment]);
  });
});
