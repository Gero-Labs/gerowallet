/**
 * The vault as a DRep (GV-93, slice 3): what its Governance tab reads and offers once every owner's
 * DRep key is in. Pure, so the rules are tested without a page:
 *
 * - Its registration comes from the chain's DRep record of the vault's DRep id (`vaultDRepSource.ts`;
 *   `isRegisteredDRep`: only an explicit `registered: false` counts as retired). The record is a
 *   display, never proof: a second registration or a retirement of an unregistered DRep is a
 *   transaction the ledger refuses.
 * - Registering pays the protocol's current DRep deposit. Retiring refunds the deposit the record
 *   says was paid, or, from a record that does not say, the current parameter: the ledger refuses a
 *   retirement that refunds anything but the deposit paid.
 * - An anchor is optional, and is both halves or neither: an https URL of at most 128 characters
 *   and the blake2b-256 of the document's bytes.
 * - The vault's earlier votes, as the record lists them, mark the actions it already voted on. A
 *   new vote replaces the earlier one on chain, so voting again stays offered.
 */
import { isRegisteredDRep } from '@/modules/governance/views/becomeDRep.state';
import { MAX_ANCHOR_URL_LENGTH } from '@/shared/gerovault/decode/governance';
import type { VaultAnchor } from '@/modules/gerovault/spend/buildStake';

export type VaultVote = 'yes' | 'no' | 'abstain';

/** How the vote delegate dialog opens: a DRep to name, or one of the two predefined options. */
export type DelegateMode = 'drep' | 'abstain' | 'noConfidence';

/** One of the vault's votes, as the record lists it: newest first in `recentVotes`. */
export interface VaultVoteRecord {
  /** The action's ids as the record gives them (CIP-129, and `<txHash>#<index>` when known). */
  readonly ids: readonly string[];
  readonly vote: VaultVote;
  readonly rationale: boolean;
}

export interface VaultDRepStatus {
  readonly registered: boolean;
  /** The deposit the registration paid, as the record says, or null when it does not. */
  readonly depositLovelace: bigint | null;
  /** The record says the DRep is active (it voted recently enough), or null when it does not say. */
  readonly active: boolean | null;
  /** The epoch after which an inactive DRep stops counting, or null. */
  readonly expiresEpoch: number | null;
  /** Governance actions the vault voted on, and how many of those votes carried a rationale. */
  readonly voteCount: number;
  readonly rationaleCount: number;
  /** The vault's latest vote on each action, newest first, at most `RECENT_VOTES`. */
  readonly recentVotes: readonly VaultVoteRecord[];
  /** The vault's votes by governance action id (`<txHash>#<index>` and the CIP-129 id both map). */
  readonly votes: ReadonlyMap<string, VaultVote>;
}

export type AnchorRead =
  | { readonly ok: true; readonly anchor?: VaultAnchor }
  | { readonly ok: false; readonly problem: 'incomplete' | 'url' | 'hash' };

const HASH = /^[0-9a-f]{64}$/;
/** How many of the vault's votes the Governance tab lists. */
export const RECENT_VOTES = 5;

/** An anchor as typed: both fields empty is none; one alone, a URL that is not https, or a hash that is not 32 bytes of hex is refused. */
export function readAnchorInput(url: string, hash: string): AnchorRead {
  const u = (url ?? '').trim();
  const h = (hash ?? '').trim().toLowerCase();
  if (!u && !h) return { ok: true };
  if (!u || !h) return { ok: false, problem: 'incomplete' };
  if (u.length > MAX_ANCHOR_URL_LENGTH || !/^https:\/\/[^\s]+$/.test(u)) return { ok: false, problem: 'url' };
  if (!HASH.test(h)) return { ok: false, problem: 'hash' };
  return { ok: true, anchor: { url: u, dataHash: h } };
}

function voteOfText(value: unknown): VaultVote | null {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return v === 'yes' || v === 'no' || v === 'abstain' ? v : null;
}

/** gero-backend's DRep record (null: none) as the vault's DRep status. */
export function vaultDRepStatusOf(record: unknown): VaultDRepStatus {
  const row = record && typeof record === 'object'
    ? record as { registered?: boolean | null; deposit?: unknown; votes?: unknown; active?: unknown; expires_epoch_no?: unknown }
    : null;
  const votes = new Map<string, VaultVote>();
  /** Per action (its first id), the vote kept. */
  const actions = new Map<string, VaultVoteRecord>();
  // Oldest first where the record says when, so the latest vote on an action is the one kept.
  type VoteRow = { proposal_id?: unknown; proposal_ref?: unknown; vote?: unknown; block_time?: unknown; meta_url?: unknown };
  const rows = Array.isArray(row?.votes) ? [...row.votes as VoteRow[]] : [];
  rows.sort((a, b) => (typeof a?.block_time === 'number' ? a.block_time : 0) - (typeof b?.block_time === 'number' ? b.block_time : 0));
  for (const vote of rows) {
    const ids = [vote?.proposal_id, vote?.proposal_ref]
      .map(id => (typeof id === 'string' ? id.trim().toLowerCase() : ''))
      .filter(id => id !== '');
    const choice = voteOfText(vote?.vote);
    if (ids.length === 0 || !choice) continue;
    for (const id of ids) votes.set(id, choice);
    // Deleted first, so the action's place in the map is its latest vote's.
    actions.delete(ids[0]);
    actions.set(ids[0], { ids, vote: choice, rationale: typeof vote?.meta_url === 'string' && vote.meta_url.trim() !== '' });
  }
  const deposit = drepDepositOf({ dRepDeposit: row?.deposit });
  const expires = row?.expires_epoch_no;
  return Object.freeze({
    registered: isRegisteredDRep(row),
    depositLovelace: deposit > 0n ? deposit : null,
    active: typeof row?.active === 'boolean' ? row.active : null,
    expiresEpoch: typeof expires === 'number' && Number.isSafeInteger(expires) && expires >= 0 ? expires : null,
    voteCount: actions.size,
    rationaleCount: [...actions.values()].filter(a => a.rationale).length,
    recentVotes: [...actions.values()].reverse().slice(0, RECENT_VOTES),
    votes,
  });
}

/** The vault's vote on an action, as its DRep record lists it, or null. */
export function vaultVoteOn(status: VaultDRepStatus, action: { readonly govActionId: string; readonly govActionIdCip129?: string | null; readonly txHash: string; readonly index: number }): VaultVote | null {
  for (const id of [action.govActionId, action.govActionIdCip129, `${action.txHash}#${action.index}`]) {
    const vote = typeof id === 'string' ? status.votes.get(id.toLowerCase()) : undefined;
    if (vote) return vote;
  }
  return null;
}

/** The protocol's DRep deposit, or 0n when the parameters do not carry one (nothing is then offered). */
export function drepDepositOf(params: unknown): bigint {
  const value = (params as { dRepDeposit?: unknown } | null)?.dRepDeposit;
  if (typeof value === 'bigint') return value > 0n ? value : 0n;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return BigInt(value);
  if (typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)) return BigInt(value);
  return 0n;
}
