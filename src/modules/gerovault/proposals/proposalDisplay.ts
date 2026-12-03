/**
 * What the proposals inbox draws for each row and for the cards beside it (the GeroVault design
 * canvas, "Vault: proposals inbox"), worked out from `proposalModel.ts`'s rows: the one action a
 * row offers, the countdown to its expiry, who and when, each owner's standing on the newest open
 * proposal, and the form a stale or expired proposal is rebuilt from. Pure, so the views stay thin;
 * every word comes through the translator handed in.
 */
import type { ReviewOutput, SpendReview } from '@/modules/gerovault/spend/review';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { ProposalRow } from './proposalModel';

export type Translate = (key: string, values?: Record<string, unknown>) => string;

/**
 * The action a row offers. The row itself always opens the proposal.
 * - `sign`: this wallet's signature is asked for, and this wallet can sign for a vault here;
 * - `submit`: enough owners signed, anyone can send it;
 * - `rebuild`: stale or expired, with a bundle to rebuild from, and not rebuilt yet on this device;
 * - `view`: everything else (sent, confirmed, closed, still arriving, signed and waiting for the
 *   others, already rebuilt, or a wallet that cannot sign here: hardware, Google, watch).
 */
export type RowAction = 'sign' | 'submit' | 'rebuild' | 'view';

export function rowAction(row: Pick<ProposalRow, 'state' | 'canSign' | 'canSubmit' | 'ownRejected' | 'view'>, canSignHere = true): RowAction {
  // A record (GV-112) has no bundle left to rebuild from.
  if (row.view.archived) return 'view';
  if ((row.state === 'stale' || row.state === 'expired') && row.view.status === 'open' && !row.view.rebuilt) return 'rebuild';
  if (row.canSubmit) return 'submit';
  if (row.canSign && !row.ownRejected && canSignHere) return 'sign';
  return 'view';
}

/** Below this an open proposal's countdown takes the warning tone. */
export const EXPIRY_NEAR_MS = 2 * 60 * 60 * 1000;

export interface Countdown {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
  readonly near: boolean;
}

/** The time left until `expiresAt` (unix seconds), or null once it passed. */
export function countdown(expiresAt: number | undefined, nowMs: number): Countdown | null {
  if (expiresAt === undefined) return null;
  const left = expiresAt * 1000 - nowMs;
  if (left <= 0) return null;
  const total = Math.floor(left / 60_000);
  return { days: Math.floor(total / 1440), hours: Math.floor((total % 1440) / 60), minutes: total % 60, near: left < EXPIRY_NEAR_MS };
}

const days = (n: number, t: Translate) => t('gerovault.time.days', { n });
const hours = (n: number, t: Translate) => t('gerovault.time.hours', { n });
const minutes = (n: number, t: Translate) => t('gerovault.time.minutes', { n });

/** A countdown in its two largest units: `1h 40m`, `3d 4h`, `12m`, and under a minute `<1m`. */
export function countdownText(left: Countdown, t: Translate): string {
  if (left.days > 0) return `${days(left.days, t)} ${hours(left.hours, t)}`;
  if (left.hours > 0) return `${hours(left.hours, t)} ${minutes(left.minutes, t)}`;
  return left.minutes > 0 ? minutes(left.minutes, t) : t('gerovault.time.underMinute');
}

/** How long ago, as the bell writes it: `now`, `5m`, `3h`, `2d`. */
export function ageText(atMs: number, nowMs: number, t: Translate): string {
  const total = Math.floor(Math.max(0, nowMs - atMs) / 60_000);
  if (total < 1) return t('notify.inbox.justNow');
  if (total < 60) return minutes(total, t);
  const h = Math.floor(total / 60);
  return h < 24 ? hours(h, t) : days(Math.floor(h / 24), t);
}

/** Whole seconds as one unit: `40s`, `3m`, `2h`. */
export function secondsText(seconds: number, t: Translate): string {
  if (seconds < 60) return t('gerovault.time.seconds', { n: seconds });
  if (seconds < 3600) return minutes(Math.floor(seconds / 60), t);
  return hours(Math.floor(seconds / 3600), t);
}

/**
 * An address for a one-line row only: both ends kept, the middle left out. The approval sheet,
 * where the address is checked, always shows it whole.
 */
export function shortAddress(address: string, head = 14, tail = 6): string {
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

/** A transaction id for a row: its first and last four characters, as the canvas writes it. */
export function shortTxId(txId: string): string {
  return txId.length <= 9 ? txId : `${txId.slice(0, 4)}…${txId.slice(-4)}`;
}

/** Where a row's payment goes: another vault of this wallet by its name, else the shortened address. */
export function destinationText(to: ReviewOutput | undefined, vaultFallback: string): string {
  if (!to) return '';
  if (to.kind === 'other_vault') return to.vault?.name ?? vaultFallback;
  return shortAddress(to.address);
}

/**
 * An owner's standing on the newest open proposal, as the Owners card shows it:
 * - `toSign`: this wallet, its signature is asked for, and it can sign for a vault here;
 * - `signed`: this device holds that owner's valid signature;
 * - `waiting`: an owner who has not signed while signatures are still needed (this wallet too,
 *   when it cannot sign here: the signature has to come another way).
 * No status (undefined) when no proposal is open, or the owner's signature is not needed any more.
 */
export type OwnerStatus = 'toSign' | 'signed' | 'waiting';

/** The newest proposal that still collects signatures or waits to be sent (rows come newest first). */
export function newestOpenRow(rows: readonly ProposalRow[]): ProposalRow | undefined {
  return rows.find(row => row.state === 'collecting' || row.state === 'ready');
}

export function ownerStatuses(rows: readonly ProposalRow[], context: Pick<VaultSpendContext, 'owners' | 'self'>, canSignHere = true): Map<string, OwnerStatus> {
  const out = new Map<string, OwnerStatus>();
  const open = newestOpenRow(rows);
  if (!open) return out;
  for (const credential of context.owners) {
    if (open.view.signed.includes(credential)) out.set(credential, 'signed');
    else if (open.state === 'collecting') out.set(credential, credential === context.self.credential && canSignHere ? 'toSign' : 'waiting');
  }
  return out;
}

/** One recipient of the New proposal form, as text fields hold it. */
export interface RebuildRecipient {
  readonly address: string;
  /** ADA with up to six decimals and no grouping, as the form parses it. */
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

/** A New proposal form nobody typed into yet: one recipient with nothing in it. Only such a form is filled without asking. */
export function isUntouchedForm(recipients: readonly { readonly address: string; readonly ada: string; readonly tokens: readonly unknown[] }[]): boolean {
  return recipients.length === 1 && recipients[0].address.trim() === '' && recipients[0].ada.trim() === '' && recipients[0].tokens.length === 0;
}
