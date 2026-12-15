/**
 * The sender side of a proposal (`PROTOCOL.md` 4.2 to 4.4): the unsigned frames of a new proposal
 * and of each later answer. Pure: randomness comes in through `random`, and `signFrame`
 * (`frame.ts`) signs what this returns.
 */
import { hexToBytes } from '../cbor';
import { keyWrapRecipients, type VaultManifest } from '../manifest';
import {
  FRAME_NONCE_BYTES,
  KEY_BYTES,
  PROPOSAL_ID_BYTES,
  SEAL_NONCE_BYTES,
  type RejectReason,
} from './constants';
import type { FrameBase, UnsignedFrame } from './frame';
import { compareBytes } from './frame';
import { encodeHead, encodeNote, encodeReject, encodeSubmitted, plaintextHash, recipientSetHash, splitPlaintext, type NotePayload, type ProposalHead } from './payloads';
import { sealPart, wrapContentKey, type ProposalRef } from './seal';

export type Random = (bytes: number) => Uint8Array;

/** Everything of a frame but its nonce and content: the same for every frame one device sends for one proposal. */
export type FrameOrigin = Omit<FrameBase, 'nonce'>;

/** A recipient device: its id and its binding's X25519 key, raw bytes. */
export interface WrapRecipient {
  readonly deviceId: Uint8Array;
  readonly x25519Pub: Uint8Array;
}

/**
 * The key-wrap recipients of a manifest as bytes, sorted by device id: who a freeze wraps `K` to.
 * A proposer device (`fromProposer`, its device id) adds itself: it is no key-wrap recipient of
 * anyone else's request (PROTOCOL 4.8).
 */
export function wrapRecipientsOf(manifest: VaultManifest, fromProposer?: string): WrapRecipient[] {
  const own = fromProposer ? (manifest.roles.proposers ?? []).flatMap(e => e.devices).filter(b => b.deviceId === fromProposer) : [];
  return [...keyWrapRecipients(manifest), ...own]
    .map(b => ({ deviceId: hexToBytes(b.deviceId) as Uint8Array, x25519Pub: hexToBytes(b.x25519Pub) as Uint8Array }))
    .sort((a, b) => compareBytes(a.deviceId, b.deviceId));
}

const refOf = (origin: FrameOrigin): ProposalRef => ({ vaultId: origin.vaultId, proposalId: origin.proposalId });

export interface NewProposalInput {
  readonly origin: FrameOrigin;
  /** `keyWrapRecipients(manifest)`, the proposer's own devices included. */
  readonly recipients: readonly WrapRecipient[];
  /** The bundle file bytes, exactly as the spend-by-file path writes them. */
  readonly plaintext: Uint8Array;
  readonly head: ProposalHead;
  /** 32 random bytes, made for this proposal. */
  readonly contentKey: Uint8Array;
  readonly random: Random;
}

/**
 * The `freeze` and every `chunk` of a new proposal, in sending order. Throws `TypeError` for a
 * caller error (a plaintext outside 1 byte to 4 MiB, an unusable recipient key, no recipient).
 */
export function newProposalFrames(input: NewProposalInput): UnsignedFrame[] {
  const { origin, plaintext, contentKey, random } = input;
  if (origin.proposalId.length !== PROPOSAL_ID_BYTES) throw new TypeError('A proposal id is 16 bytes');
  if (contentKey.length !== KEY_BYTES) throw new TypeError('A content key is 32 bytes');
  if (input.recipients.length === 0) throw new TypeError('A proposal has at least one recipient');
  const ref = refOf(origin);
  const recipients = [...input.recipients].sort((a, b) => compareBytes(a.deviceId, b.deviceId));
  const parts = splitPlaintext(plaintext);
  const wraps = recipients.map(r => wrapContentKey({
    ref,
    from: origin.from,
    to: r.deviceId,
    recipientKey: r.x25519Pub,
    contentKey,
    ephemeralSecret: random(KEY_BYTES),
    nonce: random(SEAL_NONCE_BYTES),
  }));
  const freeze: UnsignedFrame = {
    ...origin,
    nonce: random(FRAME_NONCE_BYTES),
    type: 'freeze',
    body: {
      wraps,
      recipientSetHash: recipientSetHash(recipients.map(r => r.deviceId)),
      chunks: parts.length,
      size: plaintext.length,
      plainHash: plaintextHash(plaintext),
      head: sealPart('freeze', ref, contentKey, random(SEAL_NONCE_BYTES), encodeHead(input.head)),
    },
  };
  const chunks = parts.map((part, seq): UnsignedFrame => ({
    ...origin,
    nonce: random(FRAME_NONCE_BYTES),
    type: 'chunk',
    body: { seq, part: sealPart('chunk', ref, contentKey, random(SEAL_NONCE_BYTES), part, seq) },
  }));
  return [freeze, ...chunks];
}

function partFrame(type: 'sign' | 'reject' | 'submitted', origin: FrameOrigin, contentKey: Uint8Array, plaintext: Uint8Array, random: Random): UnsignedFrame {
  return {
    ...origin,
    nonce: random(FRAME_NONCE_BYTES),
    type,
    body: { part: sealPart(type, refOf(origin), contentKey, random(SEAL_NONCE_BYTES), plaintext) },
  };
}

/** A `sign`: `witnessFile` is the witness file bytes as the spend-by-file path writes them. */
export function signFrameOf(origin: FrameOrigin, contentKey: Uint8Array, witnessFile: Uint8Array, random: Random): UnsignedFrame {
  return partFrame('sign', origin, contentKey, witnessFile, random);
}

export function rejectFrameOf(origin: FrameOrigin, contentKey: Uint8Array, reason: RejectReason, random: Random): UnsignedFrame {
  return partFrame('reject', origin, contentKey, encodeReject(reason), random);
}

/** A `submitted`: `txId` is the proposal's transaction id (hex). */
export function submittedFrameOf(origin: FrameOrigin, contentKey: Uint8Array, txId: string, random: Random): UnsignedFrame {
  return partFrame('submitted', origin, contentKey, encodeSubmitted(txId), random);
}

/**
 * An `announce` (PROTOCOL 4.7): `announcement` is a signed vault announcement (a DRep key
 * announcement's canonical CBOR). `origin.proposalId` is fresh and random: it names no proposal.
 */
export function announceFrameOf(origin: FrameOrigin, announcement: Uint8Array, random: Random): UnsignedFrame {
  return { ...origin, nonce: random(FRAME_NONCE_BYTES), type: 'announce', body: { announcement } };
}

/** A `cancel`: an empty body. Only a device of the proposer's owner sends one. */
export function cancelFrameOf(origin: FrameOrigin, random: Random): UnsignedFrame {
  return { ...origin, nonce: random(FRAME_NONCE_BYTES), type: 'cancel', body: {} };
}

/**
 * A `note` (GV-114, PROTOCOL 4.9): `origin.proposalId` is fresh and random (the note's id), the
 * recipients are `keyWrapRecipients(manifest)` (the owners' devices, the sender's included), and the
 * note is sealed under a fresh content key. Throws `TypeError` for a caller error.
 */
export function noteFrameOf(origin: FrameOrigin, recipients: readonly WrapRecipient[], note: NotePayload, contentKey: Uint8Array, random: Random): UnsignedFrame {
  if (contentKey.length !== KEY_BYTES) throw new TypeError('A content key is 32 bytes');
  if (recipients.length === 0) throw new TypeError('A note has at least one recipient');
  const ref = refOf(origin);
  const sorted = [...recipients].sort((a, b) => compareBytes(a.deviceId, b.deviceId));
  const wraps = sorted.map(r => wrapContentKey({ ref, from: origin.from, to: r.deviceId, recipientKey: r.x25519Pub, contentKey, ephemeralSecret: random(KEY_BYTES), nonce: random(SEAL_NONCE_BYTES) }));
  return {
    ...origin,
    nonce: random(FRAME_NONCE_BYTES),
    type: 'note',
    body: { wraps, recipientSetHash: recipientSetHash(sorted.map(r => r.deviceId)), part: sealPart('note', ref, contentKey, random(SEAL_NONCE_BYTES), encodeNote(note)) },
  };
}
