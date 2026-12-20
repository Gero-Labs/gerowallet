/**
 * Constants of the `gero-vault/v1` proposals (`PROTOCOL.md`). Every tag, limit and wire name
 * another client has to reproduce lives here, so a port can be checked against one file.
 *
 * PROVISIONAL: the formats may change until GV-07 freezes the transcript with iOS.
 */

import { INVITE_NETWORKS, type InviteNetwork } from '../invite/constants';

export const PROPOSAL_PROTOCOL = 'gero-vault/v1';
export const FRAME_VERSION = 1;

/**
 * Midnight network names a frame may carry (GV-140, PROTOCOL 4): the wallet's own Midnight slugs.
 * No Midnight request is defined yet (#1916): a frame naming one reads, then meets the vault's own
 * network check, so a Cardano vault refuses it `WRONG_NETWORK`.
 */
export const MIDNIGHT_ROOM_NETWORKS = ['midnight-mainnet', 'midnight-preprod', 'midnight-preview'] as const;
export type MidnightRoomNetwork = (typeof MIDNIGHT_ROOM_NETWORKS)[number];
/** Every network name a frame may carry: Cardano's (`WIRE_NETWORK`) and Midnight's. Anything else is `BAD_FRAME`. */
export const ROOM_NETWORKS: readonly RoomNetwork[] = Object.freeze([...INVITE_NETWORKS, ...MIDNIGHT_ROOM_NETWORKS]);
export type RoomNetwork = InviteNetwork | MidnightRoomNetwork;

/**
 * The kind of request a proposal carries (GV-140, PROTOCOL 4.2), named in its sealed head. The
 * Cardano transaction bundle is the default and is written by leaving the field out, so every head
 * written before the field keeps its bytes. No other kind is defined yet: a head naming one is
 * refused `UNKNOWN_KIND` and never read as a Cardano request.
 */
export const DEFAULT_REQUEST_KIND = 'cardano-tx';

/** Tags, prefixed to the bytes they hash (PROTOCOL 2). */
export const ROOM_TOKEN_TAG = `${PROPOSAL_PROTOCOL}|room-token|`;
export const ROOM_ID_TAG = `${PROPOSAL_PROTOCOL}|room-id|`;
export const FRAME_TAG = `${PROPOSAL_PROTOCOL}|frame|`;
/** HKDF info prefix and AAD prefix of a content-key wrap. */
export const WRAP_TAG = `${PROPOSAL_PROTOCOL}|wrap|`;
export const RECIPIENTS_TAG = `${PROPOSAL_PROTOCOL}|recipients|`;
export const PLAINTEXT_TAG = `${PROPOSAL_PROTOCOL}|proposal|`;

/**
 * The six proposal kinds, and `announce`: a vault announcement (an owner's DRep key, GV-93) that
 * travels in the room under its own random proposal id and belongs to no proposal (PROTOCOL 4.7).
 */
export const FRAME_TYPES = ['freeze', 'chunk', 'sign', 'reject', 'submitted', 'cancel', 'announce', 'note'] as const;
export type FrameType = (typeof FRAME_TYPES)[number];

export const VAULT_ID_BYTES = 32;
export const HASH_BYTES = 32;
export const PROPOSAL_ID_BYTES = 16;
export const DEVICE_ID_BYTES = 16;
export const FRAME_NONCE_BYTES = 24;
export const SIGNATURE_BYTES = 64;
export const KEY_BYTES = 32;
export const SEAL_NONCE_BYTES = 24;
export const TAG_BYTES = 16;
export const ROOM_ID_BYTES = 16;

/** One frame per item, at most this many bytes of canonical CBOR. */
/** What gero-sync takes as one item: an envelope (`envelope.ts`) around one frame. */
export const MAX_ENVELOPE_BYTES = 65_536;
/** A frame leaves room for its envelope (version, nonce, tag and CBOR heads: under 64 bytes). */
export const MAX_FRAME_BYTES = MAX_ENVELOPE_BYTES - 64;
export const MAX_CHUNKS = 96;
/** The plaintext (the bundle file) is at most 4 MiB, cut into pieces of at most `CHUNK_BYTES`. */
export const MAX_PLAINTEXT_BYTES = 4_194_304;
export const CHUNK_BYTES = 49_152;
/** A memo is at most this many UTF-16 code units (the contract says "chars"; see the PR notes). */
export const MAX_MEMO_CHARS = 280;
/** A request's or a note's reference (GV-114): an invoice or order number, at most this many UTF-16 code units. */
export const MAX_REFERENCE_CHARS = 64;
/** A note's sealed payload (GV-114): a transaction id, at most 280 code units of text and a reference. */
export const MAX_NOTE_BYTES = 2048;
/** One wrap per key-wrap recipient: a manifest binds at most this many devices. */
export const MAX_WRAPS = 64;

/**
 * Plaintext caps of the small sealed parts. The contract gives only the frame's 65,536 bytes; these
 * are this client's own, tighter bounds: a witness file is about 1 KiB, a reason or a transaction
 * id a few bytes.
 */
export const MAX_HEAD_BYTES = 4096;
/** Recipient hints a head may carry (GV-102): one per payment that was typed as a handle. */
export const MAX_HINTS = 32;
/** Output indexes a hint may name. A transaction of 16 KiB cannot hold more outputs. */
export const MAX_HINT_OUTPUT = 1023;
export const MAX_SIGN_BYTES = 8192;
export const MAX_REJECT_BYTES = 64;
export const MAX_SUBMITTED_BYTES = 64;
/** An `announce` body: one signed announcement, at most as large as `drepKeys.ts` reads one. */
export const MAX_ANNOUNCE_BYTES = 4096;

/** What a device holds for a proposal whose freeze has not arrived (PROTOCOL 4.5). */
export const MAX_HELD_CHUNKS = 96;
export const MAX_HELD_SIGNS = 64;
export const HELD_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many of one proposer's requests an owner device shows open at once (GV-111, PROTOCOL 4.8):
 * the oldest by room order that are not cancelled, sent, in conflict or past their validity. The
 * rest wait, kept, and show as those close: a proposer cannot flood the inbox, and every owner device
 * holding the same log shows the same requests. A proposer device refuses to send beyond it.
 */
export const MAX_OPEN_PER_PROPOSER = 5;

export const REJECT_REASONS = ['declined_by_owner', 'digest_mismatch', 'input_unresolved', 'policy_violation', 'expired', 'state_stale'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** Client error codes (PROTOCOL 6). Never shown to a user as text. */
export type ProposalRefusalCode =
  | 'BAD_FRAME'
  | 'NOT_BOUND'
  | 'MANIFEST_STALE'
  | 'WRONG_VAULT'
  | 'WRONG_NETWORK'
  | 'SUBSET_MISMATCH'
  | 'DECRYPT_FAILED'
  | 'DIGEST_MISMATCH'
  | 'NOT_OWN_WITNESS'
  | 'CONFLICT'
  /** A head names a request kind this client does not read (GV-140). */
  | 'UNKNOWN_KIND'
  | 'REPLAY'
  | 'RATE_LIMITED';

export class ProposalRefusal extends Error {
  constructor(readonly code: ProposalRefusalCode, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'ProposalRefusal';
  }
}

export const refuseProposal = (code: ProposalRefusalCode, detail?: string): never => {
  throw new ProposalRefusal(code, detail);
};

export type ProposalResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: ProposalRefusalCode; readonly detail?: string };

const asResult = (e: unknown): { readonly ok: false; readonly code: ProposalRefusalCode; readonly detail?: string } => {
  if (e instanceof ProposalRefusal) return e.detail ? { ok: false, code: e.code, detail: e.detail } : { ok: false, code: e.code };
  throw e;
};

/** Runs `fn`, turning a `ProposalRefusal` into a refusal result. Anything else is a bug and propagates. */
export function attemptProposal<T>(fn: () => T): ProposalResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    return asResult(e);
  }
}

export async function attemptProposalAsync<T>(fn: () => Promise<T>): Promise<ProposalResult<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return asResult(e);
  }
}
