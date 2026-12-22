/**
 * What the sealed parts hold (`PROTOCOL.md` 4.2 to 4.4), and the cutting of a proposal's plaintext
 * into chunks. Each small payload is canonical CBOR: decoded strictly, checked field by field and
 * re-encoded to the same bytes, or refused `BAD_FRAME`. Pure.
 *
 *   ProposalHead = { txId: bstr 32, bundleHash: bstr 32, expiresAt: uint (unix s), memo: tstr,
 *                    ? hints: [+ { o: uint, h: tstr }], ? ref: tstr,
 *                    ? requestKind: tstr }   (GV-140; absent for a Cardano transaction, the only kind read)
 *   reject       = { reason: tstr }           one of `REJECT_REASONS`
 *   submitted    = { txId: bstr 32 }
 *
 * The plaintext of a proposal is the bundle file exactly as the spend-by-file path writes it; a
 * `sign` part is the witness file the same way. Both are UTF-8 text this file never parses.
 */
import { bytesToHex, hexToBytes, type CborValue } from '../cbor';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { taggedHash } from '../manifest';
import { Fields, InviteRefusal, decodeStrict, sameBytes } from '../invite/codec';
import {
  CHUNK_BYTES,
  DEVICE_ID_BYTES,
  HASH_BYTES,
  MAX_CHUNKS,
  MAX_HEAD_BYTES,
  MAX_HINTS,
  MAX_HINT_OUTPUT,
  DEFAULT_REQUEST_KIND,
  MAX_MEMO_CHARS,
  MAX_NOTE_BYTES,
  MAX_PLAINTEXT_BYTES,
  MAX_REFERENCE_CHARS,
  MAX_REJECT_BYTES,
  MAX_SUBMITTED_BYTES,
  PLAINTEXT_TAG,
  ProposalRefusal,
  RECIPIENTS_TAG,
  REJECT_REASONS,
  refuseProposal,
  type RejectReason,
} from './constants';
import { compareBytes } from './frame';

/** The sealed head of a `freeze`: what a device shows before every chunk arrived. */
export interface ProposalHead {
  /** 32 bytes, lowercase hex. */
  readonly txId: string;
  /** `signingBundleHash(vaultId, bodyCbor)`, 32 bytes, lowercase hex. */
  readonly bundleHash: string;
  /** The bundle's validity upper bound, unix seconds. */
  readonly expiresAt: number;
  /** The proposer's note: a claim, shown as text only. At most 280 UTF-16 code units. */
  readonly memo: string;
  /**
   * The handles the proposer typed, by the output they resolved to (GV-102). A hint, never proof:
   * every receiving device looks each handle up again and compares it with the output's address.
   * Absent when no payment was typed as a handle, so such a head is byte-identical to one without.
   */
  readonly hints?: readonly RecipientHint[];
  /**
   * The proposer's reference (GV-114): an invoice or order number. A claim, shown as the proposer's
   * text, never as a verified fact. Absent when there is none, so such a head is byte-identical to one without.
   */
  readonly ref?: string;
}

/**
 * Code points a reference never holds (PROTOCOL 4.2), by Unicode general category so every client
 * applies the same rule: controls (Cc), format characters (Cf: zero-width, bidi controls, BOM), lone
 * surrogates (Cs), private use (Co), and line and paragraph separators (Zl, Zp). Unassigned code
 * points are not named, as they differ between Unicode versions.
 */
const NOT_IN_A_REFERENCE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
/** A separator (category Z) at either end. */
const SPACE_AT_AN_END = /^\p{Z}|\p{Z}$/u;

/**
 * A reference as a head or a note carries it (GV-114): 1 to 64 UTF-16 code units, none of
 * `NOT_IN_A_REFERENCE`, and no separator at either end.
 */
export function isReference(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_REFERENCE_CHARS && !NOT_IN_A_REFERENCE.test(value) && !SPACE_AT_AN_END.test(value);
}

/** A note's text (PROTOCOL 4.9): 1 to 280 UTF-16 code units with at least one code point that is not a separator (Z) or a control (Cc). */
export function isNoteText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_MEMO_CHARS && /[^\p{Z}\p{Cc}]/u.test(value);
}

/** One payment typed as an ADA Handle: the output index it paid and the handle, lowercase with its `$`. */
export interface RecipientHint {
  readonly output: number;
  readonly handle: string;
}

/** A handle as ADA Handle writes it: `$`, 1 to 15 of a-z 0-9 . - _, optionally `@` and a root handle. */
export const HINT_HANDLE = /^\$[a-z0-9._-]{1,15}(@[a-z0-9._-]{1,15})?$/;

/** Throws `TypeError` for hints this client would not write: in output order, one per output, valid handles. */
export function checkHints(hints: readonly RecipientHint[]): void {
  if (!Array.isArray(hints) || hints.length > MAX_HINTS) throw new TypeError(`At most ${MAX_HINTS} hints`);
  let last = -1;
  for (const hint of hints) {
    if (!Number.isSafeInteger(hint?.output) || hint.output < 0 || hint.output > MAX_HINT_OUTPUT || hint.output <= last) throw new TypeError('Hints name outputs in increasing order, once each');
    if (typeof hint.handle !== 'string' || !HINT_HANDLE.test(hint.handle)) throw new TypeError('A hint names a handle');
    last = hint.output;
  }
}

const HEX32 = /^[0-9a-f]{64}$/;
const MAX_UNIX_SECONDS = 99_999_999_999;

function strict<T>(bytes: Uint8Array, maxBytes: number, read: (bytes: Uint8Array) => T): T {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length > maxBytes) return refuseProposal('BAD_FRAME', 'size');
    return read(bytes);
  } catch (e) {
    if (e instanceof ProposalRefusal) throw e;
    if (e instanceof InviteRefusal) return refuseProposal('BAD_FRAME', e.field ?? e.code.toLowerCase());
    throw e;
  }
}

function canonical(bytes: Uint8Array, again: Uint8Array): void {
  if (!sameBytes(bytes, again)) refuseProposal('BAD_FRAME', 'not_canonical');
}

/** Throws `TypeError` for a head this client would not write. */
export function encodeHead(head: ProposalHead): Uint8Array {
  if (!HEX32.test(head.txId) || !HEX32.test(head.bundleHash)) throw new TypeError('A head names a transaction id and a bundle hash, 32 bytes each');
  if (!Number.isSafeInteger(head.expiresAt) || head.expiresAt < 0 || head.expiresAt > MAX_UNIX_SECONDS) throw new TypeError('expiresAt is unix seconds');
  if (typeof head.memo !== 'string' || head.memo.length > MAX_MEMO_CHARS) throw new TypeError(`A memo is at most ${MAX_MEMO_CHARS} characters`);
  const hints = head.hints ?? [];
  checkHints(hints);
  if (head.ref !== undefined && !isReference(head.ref)) throw new TypeError(`A reference is 1 to ${MAX_REFERENCE_CHARS} characters of text`);
  const bytes = encodeCanonicalCbor({
    txId: hexToBytes(head.txId) as Uint8Array,
    bundleHash: hexToBytes(head.bundleHash) as Uint8Array,
    expiresAt: head.expiresAt,
    memo: head.memo,
    ...(hints.length > 0 ? { hints: hints.map(hint => ({ o: hint.output, h: hint.handle })) } : {}),
    ...(head.ref !== undefined ? { ref: head.ref } : {}),
  });
  if (bytes.length > MAX_HEAD_BYTES) throw new TypeError('The head is too large');
  return bytes;
}

/** Throws `ProposalRefusal('BAD_FRAME')`. */
export function decodeHead(bytes: Uint8Array): ProposalHead {
  return strict(bytes, MAX_HEAD_BYTES, b => {
    const value = decodeStrict(b, MAX_HEAD_BYTES).value;
    // The kind first (GV-140): every other field of a head belongs to its kind, and a kind this
    // client does not read is refused by name, never read as a Cardano request.
    checkRequestKind(value);
    const f = new Fields(value, ['txId', 'bundleHash', 'expiresAt', 'memo'], ['hints', 'ref'], 'head');
    const hints = f.has('hints') ? readHints(f.raw('hints')) : undefined;
    const ref = f.has('ref') ? f.text('ref') : undefined;
    if (ref !== undefined && !isReference(ref)) refuseProposal('BAD_FRAME', 'head.ref');
    const head: ProposalHead = {
      txId: bytesToHex(f.bytes('txId', HASH_BYTES)),
      bundleHash: bytesToHex(f.bytes('bundleHash', HASH_BYTES)),
      expiresAt: f.uint('expiresAt', MAX_UNIX_SECONDS),
      memo: f.text('memo'),
      ...(hints ? { hints } : {}),
      ...(ref !== undefined ? { ref } : {}),
    };
    if (head.memo.length > MAX_MEMO_CHARS) refuseProposal('BAD_FRAME', 'head.memo');
    canonical(b, encodeHead(head));
    return Object.freeze(head);
  });
}

/**
 * `requestKind` as a head may carry it (PROTOCOL 4.2). Absent: a Cardano transaction. Named as the
 * default, or not text: `BAD_FRAME` (the default is written by leaving the field out, so a head has
 * one encoding). Any other name: `UNKNOWN_KIND`, as no other kind is defined yet.
 */
function checkRequestKind(value: CborValue): void {
  if (value?.type !== 'map') return;
  const entry = value.value.find(([k]) => k.value.type === 'text' && k.value.value === 'requestKind');
  if (!entry) return;
  const kind = entry[1].value;
  if (kind.type !== 'text' || kind.value === DEFAULT_REQUEST_KIND) refuseProposal('BAD_FRAME', 'head.requestKind');
  refuseProposal('UNKNOWN_KIND', 'head.requestKind');
}

/** `hints` as a head carries it: a non-empty array, each `{ o, h }`, checked as `checkHints`. */
function readHints(value: CborValue): RecipientHint[] {
  if (value?.type !== 'array' || value.value.length === 0) return refuseProposal('BAD_FRAME', 'head.hints');
  const hints = value.value.map((item, i) => {
    const f = new Fields(item.value, ['o', 'h'], [], `head.hints[${i}]`);
    return Object.freeze({ output: f.uint('o', MAX_HINT_OUTPUT), handle: f.text('h') });
  });
  try {
    checkHints(hints);
  } catch {
    return refuseProposal('BAD_FRAME', 'head.hints');
  }
  return Object.freeze(hints) as RecipientHint[];
}

export function encodeReject(reason: RejectReason): Uint8Array {
  if (!(REJECT_REASONS as readonly string[]).includes(reason)) throw new TypeError('Not a reject reason');
  return encodeCanonicalCbor({ reason });
}

/** Throws `ProposalRefusal('BAD_FRAME')`, an unknown reason among them. */
export function decodeReject(bytes: Uint8Array): RejectReason {
  return strict(bytes, MAX_REJECT_BYTES, b => {
    const reason = new Fields(decodeStrict(b, MAX_REJECT_BYTES).value, ['reason'], [], 'reject').text('reason');
    if (!(REJECT_REASONS as readonly string[]).includes(reason)) refuseProposal('BAD_FRAME', 'reject.reason');
    canonical(b, encodeReject(reason as RejectReason));
    return reason as RejectReason;
  });
}

export function encodeSubmitted(txId: string): Uint8Array {
  if (!HEX32.test(txId)) throw new TypeError('A transaction id is 32 bytes of lowercase hex');
  return encodeCanonicalCbor({ txId: hexToBytes(txId) as Uint8Array });
}

/** The transaction id a `submitted` names (hex). Throws `ProposalRefusal('BAD_FRAME')`. */
export function decodeSubmitted(bytes: Uint8Array): string {
  return strict(bytes, MAX_SUBMITTED_BYTES, b => {
    const txId = bytesToHex(new Fields(decodeStrict(b, MAX_SUBMITTED_BYTES).value, ['txId'], [], 'submitted').bytes('txId', HASH_BYTES));
    canonical(b, encodeSubmitted(txId));
    return txId;
  });
}

/** `BLAKE2b-256("gero-vault/v1|proposal|" || plaintext)`, 32 bytes. */
export function plaintextHash(plaintext: Uint8Array): Uint8Array {
  return hexToBytes(taggedHash(PLAINTEXT_TAG, plaintext)) as Uint8Array;
}

/** Device ids sorted bytewise. Throws `TypeError` for an id of another length or one named twice. */
export function sortedDeviceIds(ids: readonly Uint8Array[]): Uint8Array[] {
  const sorted = [...ids].sort(compareBytes);
  for (let i = 0; i < sorted.length; i++) {
    if (!(sorted[i] instanceof Uint8Array) || sorted[i].length !== DEVICE_ID_BYTES) throw new TypeError('A device id is 16 bytes');
    if (i > 0 && compareBytes(sorted[i - 1], sorted[i]) === 0) throw new TypeError('A device is named twice');
  }
  return sorted;
}

/** `BLAKE2b-256("gero-vault/v1|recipients|" || canonicalCBOR([to…] sorted))`, 32 bytes. */
export function recipientSetHash(ids: readonly Uint8Array[]): Uint8Array {
  return hexToBytes(taggedHash(RECIPIENTS_TAG, encodeCanonicalCbor(sortedDeviceIds(ids)))) as Uint8Array;
}

/** The plaintext cut into pieces of at most 49,152 bytes, in order. Throws `TypeError` outside 1 byte to 4 MiB. */
export function splitPlaintext(plaintext: Uint8Array): Uint8Array[] {
  if (!(plaintext instanceof Uint8Array) || plaintext.length === 0 || plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new TypeError(`A proposal is 1 to ${MAX_PLAINTEXT_BYTES} bytes`);
  }
  const parts: Uint8Array[] = [];
  for (let at = 0; at < plaintext.length; at += CHUNK_BYTES) parts.push(plaintext.subarray(at, Math.min(plaintext.length, at + CHUNK_BYTES)));
  if (parts.length > MAX_CHUNKS) throw new TypeError(`A proposal is at most ${MAX_CHUNKS} chunks`);
  return parts;
}

/**
 * The pieces joined again, checked against the freeze: `size` bytes that hash to `plainHash`.
 * Throws `ProposalRefusal('DIGEST_MISMATCH')`. `parts` holds every index 0 to `chunks - 1`.
 */
export function joinPlaintext(parts: readonly Uint8Array[], expect: { readonly chunks: number; readonly size: number; readonly plainHash: Uint8Array }): Uint8Array {
  if (parts.length !== expect.chunks || parts.some(p => !(p instanceof Uint8Array))) return refuseProposal('DIGEST_MISMATCH', 'chunks');
  const size = parts.reduce((n, p) => n + p.length, 0);
  if (size !== expect.size) return refuseProposal('DIGEST_MISMATCH', 'size');
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  if (!sameBytes(plaintextHash(out), expect.plainHash)) return refuseProposal('DIGEST_MISMATCH', 'plainHash');
  return out;
}

/** A note on a vault transaction (GV-114): any of the owners' own text about a History row, a deposit included. */
export interface NotePayload {
  /** The transaction it is about, 32 bytes, lowercase hex. */
  readonly txId: string;
  /** At most 280 UTF-16 code units: shown as the author's text only. */
  readonly text: string;
  readonly ref?: string;
}

/** Throws `TypeError` for a note this client would not write. */
export function encodeNote(note: NotePayload): Uint8Array {
  if (!HEX32.test(note.txId)) throw new TypeError('A note names a transaction id');
  if (!isNoteText(note.text)) throw new TypeError(`A note is 1 to ${MAX_MEMO_CHARS} characters, not only spaces`);
  if (note.ref !== undefined && !isReference(note.ref)) throw new TypeError(`A reference is 1 to ${MAX_REFERENCE_CHARS} characters of text`);
  const bytes = encodeCanonicalCbor({ txId: hexToBytes(note.txId) as Uint8Array, text: note.text, ...(note.ref !== undefined ? { ref: note.ref } : {}) });
  if (bytes.length > MAX_NOTE_BYTES) throw new TypeError('The note is too large');
  return bytes;
}

/** Throws `ProposalRefusal('BAD_FRAME')`. */
export function decodeNote(bytes: Uint8Array): NotePayload {
  return strict(bytes, MAX_NOTE_BYTES, b => {
    const f = new Fields(decodeStrict(b, MAX_NOTE_BYTES).value, ['txId', 'text'], ['ref'], 'note');
    const ref = f.has('ref') ? f.text('ref') : undefined;
    const note: NotePayload = { txId: bytesToHex(f.bytes('txId', HASH_BYTES)), text: f.text('text'), ...(ref !== undefined ? { ref } : {}) };
    if (!isNoteText(note.text)) refuseProposal('BAD_FRAME', 'note.text');
    if (ref !== undefined && !isReference(ref)) refuseProposal('BAD_FRAME', 'note.ref');
    canonical(b, encodeNote(note));
    return Object.freeze(note);
  });
}
