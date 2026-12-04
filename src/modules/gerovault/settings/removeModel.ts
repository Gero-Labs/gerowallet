/**
 * Removing a vault from this wallet (GV-90): what the dialog reads before removing, and when it asks
 * for the vault's name typed. Pure.
 *
 * Whatever could not be read counts as held: a vault whose balance or stake is unknown asks for the
 * typed confirmation, as one with funds does.
 */
import type { VaultBalance } from '@/modules/gerovault/detail/balance';
import type { ProposalListing } from '@/modules/gerovault/proposals/proposalClient';
import type { VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';

/** A fact read for the dialog, or unknown when it could not be read. */
export type Read<T> = { readonly known: true; readonly value: T } | { readonly known: false };

export const UNKNOWN: { readonly known: false } = Object.freeze({ known: false });

export interface OpenProposals {
  /** Proposals still open for signatures. */
  readonly open: number;
  /** Those this owner proposed: removing cancels them for every owner. */
  readonly mine: number;
}

export interface RemoveFacts {
  readonly balance: Read<Pick<VaultBalance, 'lovelace' | 'assets'>>;
  readonly stake: Read<Pick<VaultStakeAccount, 'registered' | 'rewardsLovelace'>>;
  readonly proposals: Read<OpenProposals>;
  /** Registered as a DRep: its deposit is refunded only by the owners' retirement. Absent: not read. */
  readonly drep?: Read<boolean>;
}

/** Whether the vault may still hold something: ADA, tokens, a registered stake or rewards, a DRep deposit. */
export function holdsSomething(facts: Pick<RemoveFacts, 'balance' | 'stake' | 'drep'>): boolean {
  const { balance, stake, drep } = facts;
  if (!balance.known || !stake.known) return true;
  if (drep && (!drep.known || drep.value)) return true;
  return balance.value.lovelace > 0n || balance.value.assets.length > 0 || stake.value.registered || stake.value.rewardsLovelace > 0n;
}

/** The proposals still open, and how many this device's owner proposed. An expired one is not open. */
export function openProposals(listing: Pick<ProposalListing, 'room' | 'proposals'>, nowMs: number): OpenProposals {
  const open = listing.proposals.filter(p => (p.status === 'open' || p.status === 'incomplete')
    && !p.cancelled && !p.submitted
    && !(p.expiresAt !== undefined && nowMs >= p.expiresAt * 1000));
  const self = listing.room.deviceCredential;
  return { open: open.length, mine: self ? open.filter(p => p.proposer === self).length : 0 };
}

/** What the owner types to confirm: the vault's name on this device, or `fallback` for a vault with none. */
export function confirmPhrase(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : fallback;
}

/** The typed text matches, spaces at either end aside. Case counts. */
export function typedMatches(typed: string, phrase: string): boolean {
  return typed.trim() === phrase;
}
