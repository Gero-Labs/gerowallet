/**
 * What the proposal screens show, worked out on this device from the background's views, the
 * vault's own record and what the chain reader says: the state of each proposal (`PROTOCOL.md`
 * 4.6), who signed, whether it waits for this wallet, and the text keys of every code. Pure, so
 * the views stay thin and the rules are tested.
 */
import { VaultSpendError, type VaultSpendErrorCode } from '@/modules/gerovault/spend/errors';
import { errorText, witnessReasonKey } from '@/modules/gerovault/spend/display';
import type { ReviewOutput, SpendReview } from '@/modules/gerovault/spend/review';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import type { ValueView } from '@/shared/gerovault/decode';
import { canSignIn, canSubmitIn, isClosedState, proposalState, type ProposalChainFacts, type ProposalState } from '@/shared/gerovault/proposals/lifecycle';
import type { RejectReason } from '@/shared/gerovault/proposals/constants';
import { ProposalClientError, type ProposalView, type RoomUnavailable } from './proposalClient';

/**
 * A lifecycle state, one of the two a proposal has before it can be reviewed at all, or `closed`: a
 * record (GV-112) of a request that was still open when this device let it go (its vault was removed
 * or set up again), which this device can no longer follow.
 */
export type ProposalDisplayState = ProposalState | 'receiving' | 'invalid' | 'closed';

export type ProposalFilter = 'all' | 'needsMe' | 'closed';
export const PROPOSAL_FILTERS: readonly ProposalFilter[] = ['all', 'needsMe', 'closed'];

/** What this device read on chain for the vault. A field left out is not known. */
export interface VaultChainFacts {
  /** `txId#index` of every UTxO at the vault address. */
  readonly utxoRefs?: ReadonlySet<string>;
  /** The transaction ids of proposals found on chain; absent until the lookup answered. */
  readonly confirmed?: ReadonlySet<string>;
  /** When this page saw each proposal's inputs go from unspent to spent (ms), by transaction id. */
  readonly spentSince?: ReadonlyMap<string, number>;
  /** This page's clock, for how long ago that was. */
  readonly nowMs?: number;
}

/**
 * Transactions found on chain before that must be asked about again: any of their inputs is back in
 * the vault. A transaction on chain spent every one of its inputs, so one input back means a rollback
 * or a UTxO read behind the chain; the rest may already be spent again by another transaction. Submitted
 * or not. Nothing without a UTxO read (`utxoRefs` undefined).
 */
export function rollbackRechecks(
  proposals: readonly Pick<ProposalView, 'txId' | 'inputs'>[],
  found: ReadonlySet<string>,
  utxoRefs: ReadonlySet<string> | undefined,
): Set<string> {
  if (!utxoRefs) return new Set();
  return new Set(proposals
    .filter(v => typeof v.txId === 'string' && found.has(v.txId) && (v.inputs ?? []).some(ref => utxoRefs.has(`${ref.txId}#${ref.index}`)))
    .map(v => v.txId as string));
}

/**
 * Updates when this page saw each proposal's inputs go from all unspent to spent. `seenUnspent`
 * (mutated) remembers the proposals whose inputs this page saw unspent; only those get a time, so
 * a proposal already spent when the page opened is judged at once. Returns the new map, or
 * undefined when nothing changed.
 */
export function trackSpentInputs(
  proposals: readonly Pick<ProposalView, 'txId' | 'inputs'>[],
  utxoRefs: ReadonlySet<string>,
  seenUnspent: Set<string>,
  spentSince: ReadonlyMap<string, number>,
  nowMs: number,
): Map<string, number> | undefined {
  let next: Map<string, number> | undefined;
  for (const view of proposals) {
    if (!view.txId || !view.inputs) continue;
    const unspent = view.inputs.every(ref => utxoRefs.has(`${ref.txId}#${ref.index}`));
    if (unspent) seenUnspent.add(view.txId);
    else if (seenUnspent.has(view.txId) && !spentSince.has(view.txId)) {
      next ??= new Map(spentSince);
      next.set(view.txId, nowMs);
    }
  }
  return next;
}

export function chainFactsOf(view: Pick<ProposalView, 'txId' | 'inputs'>, chain: VaultChainFacts): ProposalChainFacts {
  const confirmed = chain.confirmed && view.txId ? chain.confirmed.has(view.txId) : undefined;
  const inputsUnspent = chain.utxoRefs && view.inputs ? view.inputs.every(ref => (chain.utxoRefs as ReadonlySet<string>).has(`${ref.txId}#${ref.index}`)) : undefined;
  const prefix = view.txId ? `${view.txId}#` : undefined;
  const outputSeen = chain.utxoRefs && prefix ? [...chain.utxoRefs].some(ref => ref.startsWith(prefix)) : undefined;
  const since = view.txId ? chain.spentSince?.get(view.txId) : undefined;
  const spentForMs = since !== undefined && chain.nowMs !== undefined ? Math.max(0, chain.nowMs - since) : undefined;
  return {
    ...(confirmed !== undefined ? { confirmed } : {}),
    ...(inputsUnspent !== undefined ? { inputsUnspent } : {}),
    ...(outputSeen ? { outputSeen } : {}),
    ...(spentForMs !== undefined ? { spentForMs } : {}),
  };
}

export interface ProposalRow {
  readonly view: ProposalView;
  readonly state: ProposalDisplayState;
  readonly closed: boolean;
  /** Owner signatures this device verified, and how many the vault needs. */
  readonly signed: number;
  readonly threshold: number;
  readonly ownSigned: boolean;
  readonly ownRejected: boolean;
  /** This wallet's signature is asked for, or the proposal is ready for anyone to submit. */
  readonly needsMe: boolean;
  readonly canSign: boolean;
  readonly canSubmit: boolean;
}

/** One proposal as the inbox and its own page show it. */
export function proposalRow(view: ProposalView, context: Pick<VaultSpendContext, 'threshold' | 'owners' | 'self'>, nowMs: number, chain: VaultChainFacts = {}): ProposalRow {
  const owners = new Set(view.signed.filter(credential => context.owners.includes(credential)));
  const signed = owners.size;
  const ownSigned = owners.has(context.self.credential);
  const ownRejected = view.rejects.some(r => r.credential === context.self.credential);
  let state: ProposalDisplayState;
  if (view.status === 'conflict') state = 'conflict';
  else if (view.status === 'invalid') state = 'invalid';
  else {
    state = proposalState({
      nowMs,
      // Before its head arrived a proposal has no expiry; it cannot be acted on either.
      expiresAt: view.expiresAt ?? Number.MAX_SAFE_INTEGER / 1000,
      threshold: context.threshold,
      signatures: signed,
      cancelled: view.cancelled,
      conflict: false,
      submitted: view.submitted,
      ...(view.submittedAt !== undefined ? { submittedAtMs: view.submittedAt } : {}),
      chain: chainFactsOf(view, chain),
    });
    if (view.status === 'incomplete' && (state === 'collecting' || state === 'ready')) state = 'receiving';
  }
  // A record (GV-112) is closed whatever its state reads: its working data is gone, so nothing can be signed or sent.
  const archived = view.archived === true;
  if (archived && (state === 'collecting' || state === 'ready' || state === 'receiving')) state = 'closed';
  const lifecycle = state === 'receiving' || state === 'invalid' || state === 'closed' ? undefined : state;
  const closed = archived || state === 'invalid' || state === 'closed' || (lifecycle !== undefined && isClosedState(lifecycle));
  const canSign = !archived && lifecycle !== undefined && canSignIn(lifecycle) && !ownSigned;
  const canSubmit = !archived && lifecycle !== undefined && canSubmitIn(lifecycle);
  return { view, state, closed, signed, threshold: context.threshold, ownSigned, ownRejected, needsMe: canSubmit || (canSign && !ownRejected), canSign, canSubmit };
}

/** Records of requests whose working data is gone (GV-112) are listed under Closed only. */
export function filterRows(rows: readonly ProposalRow[], filter: ProposalFilter): ProposalRow[] {
  if (filter === 'needsMe') return rows.filter(row => row.needsMe);
  if (filter === 'closed') return rows.filter(row => row.closed);
  return rows.filter(row => row.view.archived !== true);
}

/** The tone of a state's chip: what waits for someone, what went through, what can no longer be sent as it is. */
export function stateTone(state: ProposalDisplayState): 'neutral' | 'warning' | 'success' | 'error' {
  if (state === 'ready' || state === 'collecting') return 'warning';
  if (state === 'confirmed') return 'success';
  if (state === 'conflict' || state === 'invalid' || state === 'stale') return 'error';
  return 'neutral';
}

export const stateKey = (state: ProposalDisplayState): string => `gerovault.proposals.state.${state}`;
export const filterKey = (filter: ProposalFilter): string => `gerovault.proposals.filter.${filter}`;
export const rejectReasonKey = (reason: RejectReason): string => `gerovault.proposals.reason.${reason}`;
export const noRoomKey = (reason: RoomUnavailable | undefined): string => `gerovault.proposals.noRoom.${reason ?? 'unsupported'}`;

/** The reasons an owner picks; the others are what a device found by itself. */
export const USER_REJECT_REASONS: readonly RejectReason[] = ['declined_by_owner', 'policy_violation'];

/** The reason a rejection starts on when the approval sheet refuses the transaction. */
export function suggestedRejectReason(review: SpendReview | null, state: ProposalDisplayState): RejectReason {
  if (state === 'stale') return 'state_stale';
  if (state === 'expired') return 'expired';
  if (review?.status === 'refused') {
    const codes = review.refusals.map(r => String(r.code));
    if (codes.includes('expired')) return 'expired';
    if (codes.some(code => code.startsWith('input'))) return 'input_unresolved';
    return 'policy_violation';
  }
  return 'declined_by_owner';
}

/** What leaves the vault in one line: the total, the first destination, and how many more there are. */
export interface RowSummary {
  readonly leaves: ValueView;
  readonly to?: ReviewOutput;
  readonly more: number;
}

export function rowSummary(review: SpendReview | undefined): RowSummary | undefined {
  if (!review || review.status !== 'ready') return undefined;
  const outgoing = review.outputs.filter(o => o.kind !== 'change');
  return { leaves: review.leaves, ...(outgoing[0] ? { to: outgoing[0] } : {}), more: Math.max(0, outgoing.length - 1) };
}

/**
 * The slot a row's summary is computed at: just before the body's own expiry, so a proposal that
 * expired still shows what it would have moved. For the inbox line only: the proposal's page, and
 * the worker before it signs, review at the real chain tip.
 */
export function summarySlot(invalidHereafter: number | undefined, currentSlot: number | null): number | null {
  if (invalidHereafter === undefined) return currentSlot;
  return currentSlot !== null && currentSlot < invalidHereafter ? currentSlot : invalidHereafter - 1;
}

const SIGN_CODES: Readonly<Record<string, VaultSpendErrorCode>> = {
  'wrong-password': 'WRONG_PASSWORD',
  throttled: 'WRONG_PASSWORD',
  'not-found': 'UNSUPPORTED_WALLET',
  'not-supported': 'UNSUPPORTED_WALLET',
  'not-accepted': 'VAULT_NOT_ACCEPTED',
  'network-closed': 'NETWORK_CLOSED',
  'vault-invalid': 'VAULT_INVALID',
  'not-owner': 'NOT_AN_OWNER',
  'bundle-invalid': 'BUNDLE_INVALID',
  'bundle-refused': 'BUNDLE_INVALID',
  'key-mismatch': 'KEY_MISMATCH',
};

const SERVICE_KEYS: Readonly<Record<string, string>> = {
  NO_ROOM: 'gerovault.proposals.error.noRoom',
  NOT_FOUND: 'gerovault.proposals.error.notFound',
  NOT_READY: 'gerovault.proposals.error.notReady',
  CLOSED: 'gerovault.proposals.error.closed',
  EXPIRED: 'gerovault.proposals.error.expired',
  NOT_OWN_DEVICE: 'gerovault.proposals.error.notOwnDevice',
  NOT_PROPOSER: 'gerovault.proposals.error.notProposer',
  PROPOSER_DEVICE: 'gerovault.proposals.error.proposerDevice',
  VIEWER_DEVICE: 'gerovault.proposals.error.viewerDevice',
  RATE_LIMITED: 'gerovault.proposals.error.rateLimited',
  NOT_AT_THRESHOLD: 'gerovault.spend.error.notAtThreshold',
  BUNDLE_INVALID: 'gerovault.spend.error.bundleInvalid',
  UNAVAILABLE: 'gerovault.proposals.error.unavailable',
};

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** The text of a failed proposal request: the signing flow's own errors read as on the spend screens. */
export function proposalErrorText(error: unknown, t: Translate): string {
  if (error instanceof VaultSpendError) return errorText(error, t);
  if (!(error instanceof ProposalClientError)) return t('gerovault.spend.error.generic');
  if (error.code === 'WITNESS_INVALID') {
    const reason = String(error.details?.['reason'] ?? '').replace(/^witness:/, '');
    return t(witnessReasonKey(reason));
  }
  if (Object.prototype.hasOwnProperty.call(SIGN_CODES, error.code)) {
    return errorText(new VaultSpendError(SIGN_CODES[error.code], 'The proposal was not signed', error.code === 'throttled' ? 'throttled' : error.detail), t);
  }
  const key = Object.prototype.hasOwnProperty.call(SERVICE_KEYS, error.code) ? SERVICE_KEYS[error.code] : 'gerovault.spend.error.generic';
  return t(key);
}

/** The text key of why the room could not be reached, for the inbox's status line. */
export function syncErrorKey(code: string | undefined): string | null {
  if (!code) return null;
  if (code === 'rate_limited') return 'gerovault.proposals.sync.rateLimited';
  if (code === 'not_found') return 'gerovault.proposals.sync.unavailable';
  return 'gerovault.proposals.sync.offline';
}
