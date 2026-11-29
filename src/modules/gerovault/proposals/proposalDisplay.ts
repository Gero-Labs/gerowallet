/**
 * What the proposals inbox draws for each row and for the cards beside it (the GeroVault design
 * canvas, "Vault: proposals inbox"), worked out from `proposalModel.ts`'s rows: the one action a
 * row offers, the countdown to its expiry, who and when, each owner's standing on the newest open
 * proposal, and the form a stale or expired proposal is rebuilt from. Pure, so the views stay thin.
 */
import type { ReviewOutput, SpendReview } from '@/modules/gerovault/spend/review';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { ProposalRow, RowSummary } from './proposalModel';

/**
 * The action a row offers. The row itself always opens the proposal.
 * - `sign`: this wallet's signature is asked for;
 * - `submit`: enough owners signed, anyone can send it;
 * - `rebuild`: stale or expired, with a bundle to rebuild from: build a fresh one with the same payments;
 * - `view`: everything else (sent, confirmed, closed, still arriving, signed and waiting for the others).
 */
export type RowAction = 'sign' | 'submit' | 'rebuild' | 'view';

export function rowAction(row: Pick<ProposalRow, 'state' | 'canSign' | 'canSubmit' | 'ownRejected' | 'view'>): RowAction {
  if ((row.state === 'stale' || row.state === 'expired') && row.view.status === 'open') return 'rebuild';
  if (row.canSubmit) return 'submit';
  if (row.canSign && !row.ownRejected) return 'sign';
  return 'view';
}

/** Below this an open proposal's countdown takes the warning tone. */
export const EXPIRY_NEAR_MS = 2 * 60 * 60 * 1000;

export interface Countdown {
  /** `1h 40m`, `3d 4h`, `12m`, `under 1m` as `<1m`. */
  readonly text: string;
  readonly near: boolean;
}

/** The time left until `expiresAt` (unix seconds), or null once it passed. */
export function countdown(expiresAt: number | undefined, nowMs: number): Countdown | null {
  if (expiresAt === undefined) return null;
  const left = expiresAt * 1000 - nowMs;
  if (left <= 0) return null;
  const minutes = Math.floor(left / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const text = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : minutes > 0 ? `${minutes}m` : '<1m';
  return { text, near: left < EXPIRY_NEAR_MS };
}

/** How long ago, as the bell writes it: `now`, `5m`, `3h`, `2d`. */
export function ageText(atMs: number, nowMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - atMs) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * An address for a one-line row only: both ends kept, the middle left out. The approval sheet,
 * where the address is checked, always shows it whole.
 */
export function shortAddress(address: string, head = 14, tail = 6): string {
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

/** Where a row's payment goes: another vault of this wallet by its name, else the shortened address. */
export function destinationText(to: ReviewOutput | undefined, vaultFallback: string): string {
  if (!to) return '';
  if (to.kind === 'other_vault') return to.vault?.name ?? vaultFallback;
  return shortAddress(to.address);
}

/**
 * An owner's standing on the newest open proposal, as the Owners card shows it:
 * - `toSign`: this wallet, and its signature is asked for;
 * - `signed`: this device holds that owner's valid signature;
 * - `waiting`: another owner who has not signed while signatures are still needed.
 * No status (undefined) when no proposal is open, or the owner's signature is not needed any more.
 */
export type OwnerStatus = 'toSign' | 'signed' | 'waiting';

/** The newest proposal that still collects signatures or waits to be sent (rows come newest first). */
export function newestOpenRow(rows: readonly ProposalRow[]): ProposalRow | undefined {
  return rows.find(row => row.state === 'collecting' || row.state === 'ready');
}

export function ownerStatuses(rows: readonly ProposalRow[], context: Pick<VaultSpendContext, 'owners' | 'self'>): Map<string, OwnerStatus> {
  const out = new Map<string, OwnerStatus>();
  const open = newestOpenRow(rows);
  if (!open) return out;
  for (const credential of context.owners) {
    if (open.view.signed.includes(credential)) out.set(credential, 'signed');
    else if (open.state === 'collecting') out.set(credential, credential === context.self.credential ? 'toSign' : 'waiting');
  }
  return out;
}

/** One recipient of the New proposal form, as text fields hold it. */
export interface RebuildRecipient {
  readonly address: string;
  /** ADA with up to six decimals and no grouping, as the form parses it; empty for a token-only output. */
  readonly ada: string;
  readonly tokens: readonly { readonly unit: string; readonly quantity: string }[];
}

/** Lovelace as the ADA text the form's amount field takes: `12.5`, `0.000001`, `30`. */
export function adaInputOf(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const fraction = (lovelace % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/**
 * The form a stale or expired proposal is rebuilt from: every output that left the vault, with its
 * address, ADA and tokens. Change is not copied (the new build makes its own), and nothing of the
 * old transaction's inputs, fee or validity is. Undefined when the old bundle does not review.
 */
export function rebuildRecipients(review: SpendReview | undefined): RebuildRecipient[] | undefined {
  if (!review || review.status !== 'ready') return undefined;
  const outgoing = review.outputs.filter(o => o.kind !== 'change');
  if (outgoing.length === 0) return undefined;
  return outgoing.map(o => ({
    address: o.address,
    ada: adaInputOf(o.value.lovelace),
    tokens: o.value.tokens.map(token => ({ unit: `${token.policyId}${token.assetNameHex}`, quantity: token.quantity.toString() })),
  }));
}

/** The summary of a row, or undefined: re-exported so the inbox imports its row helpers from one place. */
export type { RowSummary };
