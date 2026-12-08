/**
 * Frames (`PROTOCOL.md` 4): one item of a vault room, canonical CBOR, signed by the sender's
 * vault device key.
 *
 *   Frame = { v: 1, type, network, vaultId, manifestHash, proposalId, from, nonce, body, sig }
 *   frameDigest = BLAKE2b-256("gero-vault/v1|frame|" || canonicalCBOR(Frame without sig))
 *
 * A reader decodes strictly, checks every field, re-encodes and requires the same bytes, so one
 * frame has exactly one encoding (`BAD_FRAME` otherwise). Pure: the signer is passed in.
 */
import { verifyEd25519 } from '../attestation';
import { bytesToHex, hexToBytes, type CborValue } from '../cbor';
import { encodeCanonicalCbor, type CborWritable, type CborWritableMap } from '../canonicalCbor';
import { taggedHash } from '../manifest';
import { INVITE_NETWORKS, type InviteNetwork } from '../invite/constants';
import { Fields, InviteRefusal, decodeStrict, sameBytes } from '../invite/codec';
import {
  CHUNK_BYTES,
  DEVICE_ID_BYTES,
  FRAME_NONCE_BYTES,
  FRAME_TAG,
  FRAME_TYPES,
  FRAME_VERSION,
  HASH_BYTES,
  KEY_BYTES,
  MAX_ANNOUNCE_BYTES,
  MAX_CHUNKS,
  MAX_FRAME_BYTES,
  MAX_HEAD_BYTES,
  MAX_NOTE_BYTES,
  MAX_PLAINTEXT_BYTES,
  MAX_REJECT_BYTES,
  MAX_SIGN_BYTES,
  MAX_SUBMITTED_BYTES,
  MAX_WRAPS,
  PROPOSAL_ID_BYTES,
  ProposalRefusal,
  SEAL_NONCE_BYTES,
  SIGNATURE_BYTES,
  TAG_BYTES,
  VAULT_ID_BYTES,
  attemptProposal,
  refuseProposal,
  type FrameType,
  type ProposalResult,
} from './constants';

/** One recipient device's wrap of the content key (PROTOCOL 4.1). */
export interface Wrap {
  /** The recipient's device id. */
  readonly to: Uint8Array;
  /** The sender's ephemeral X25519 public key. */
  readonly eph: Uint8Array;
  readonly n: Uint8Array;
  /** The content key and its tag, 48 bytes. */
  readonly wk: Uint8Array;
}

/** An encrypted part: `ct = XChaCha20-Poly1305(K, n, aad(type, seq), plaintext)`. */
export interface Sealed {
  readonly n: Uint8Array;
  readonly ct: Uint8Array;
}

export interface FreezeBody {
  /** Sorted by `to`, bytewise; no duplicates. */
  readonly wraps: readonly Wrap[];
  readonly recipientSetHash: Uint8Array;
  readonly chunks: number;
  /** Plaintext bytes. */
  readonly size: number;
  readonly plainHash: Uint8Array;
  /** The sealed `ProposalHead`. */
  readonly head: Sealed;
}

export interface ChunkBody {
  readonly seq: number;
  readonly part: Sealed;
}

export interface PartBody {
  readonly part: Sealed;
}

export type EmptyBody = Readonly<Record<string, never>>;

/**
 * A note on a vault transaction (GV-114, PROTOCOL 4.9): a fresh content key wrapped to the owners'
 * devices as a freeze wraps it, and the note sealed under it. It belongs to no proposal.
 */
export interface NoteBody {
  /** Sorted by `to`, bytewise; no duplicates. */
  readonly wraps: readonly Wrap[];
  readonly recipientSetHash: Uint8Array;
  readonly part: Sealed;
}

/** A vault announcement in the clear (the envelope seals the whole frame): its own signatures make it what it is. */
export interface AnnounceBody {
  readonly announcement: Uint8Array;
}

export interface FrameBase {
  /** The wire name of the vault's network. */
  readonly network: InviteNetwork;
  readonly vaultId: Uint8Array;
  /** Of the manifest the sender holds and accepted. */
  readonly manifestHash: Uint8Array;
  readonly proposalId: Uint8Array;
  /** The sender's device id. */
  readonly from: Uint8Array;
  /** Random, unique per frame. */
  readonly nonce: Uint8Array;
}

export type FrameContent =
  | { readonly type: 'freeze'; readonly body: FreezeBody }
  | { readonly type: 'chunk'; readonly body: ChunkBody }
  | { readonly type: 'sign'; readonly body: PartBody }
  | { readonly type: 'reject'; readonly body: PartBody }
  | { readonly type: 'submitted'; readonly body: PartBody }
  | { readonly type: 'cancel'; readonly body: EmptyBody }
  | { readonly type: 'announce'; readonly body: AnnounceBody }
  | { readonly type: 'note'; readonly body: NoteBody };

export type UnsignedFrame = FrameBase & FrameContent;
export type Frame = UnsignedFrame & { readonly sig: Uint8Array };
export type FrameOf<T extends FrameType> = Extract<Frame, { type: T }>;

const sealedWritable = (s: Sealed): CborWritableMap => ({ n: s.n, ct: s.ct });

function bodyWritable(frame: FrameContent): CborWritableMap {
  switch (frame.type) {
    case 'freeze':
      return {
        wraps: frame.body.wraps.map(w => ({ to: w.to, eph: w.eph, n: w.n, wk: w.wk })),
        recipientSetHash: frame.body.recipientSetHash,
        chunks: frame.body.chunks,
        size: frame.body.size,
        plainHash: frame.body.plainHash,
        head: sealedWritable(frame.body.head),
      };
    case 'chunk':
      return { seq: frame.body.seq, part: sealedWritable(frame.body.part) };
    case 'cancel':
      return {};
    case 'announce':
      return { announcement: frame.body.announcement };
    case 'note':
      return { wraps: frame.body.wraps.map(w => ({ to: w.to, eph: w.eph, n: w.n, wk: w.wk })), recipientSetHash: frame.body.recipientSetHash, part: sealedWritable(frame.body.part) };
    default:
      return { part: sealedWritable(frame.body.part) };
  }
}

function writable(frame: UnsignedFrame, sig?: Uint8Array): CborWritable {
  return {
    v: FRAME_VERSION,
    type: frame.type,
    network: frame.network,
    vaultId: frame.vaultId,
    manifestHash: frame.manifestHash,
    proposalId: frame.proposalId,
    from: frame.from,
    nonce: frame.nonce,
    body: bodyWritable(frame),
    ...(sig ? { sig } : {}),
  };
}

const isBytes = (v: unknown, length: number): v is Uint8Array => v instanceof Uint8Array && v.length === length;

/** The largest plaintext each sealed part may hold. */
function partLimit(type: Exclude<FrameType, 'freeze' | 'cancel' | 'announce'>): number {
  return type === 'chunk' ? CHUNK_BYTES : type === 'sign' ? MAX_SIGN_BYTES : type === 'reject' ? MAX_REJECT_BYTES : type === 'note' ? MAX_NOTE_BYTES : MAX_SUBMITTED_BYTES;
}

/** Wraps sorted strictly by `to` (no device twice), each well formed: a freeze's and a note's. */
function wrapsProblem(wraps: readonly Wrap[] | undefined): string | null {
  if (!Array.isArray(wraps) || wraps.length === 0 || wraps.length > MAX_WRAPS) return 'body.wraps';
  for (let i = 0; i < wraps.length; i++) {
    const w = wraps[i];
    if (!isBytes(w?.to, DEVICE_ID_BYTES) || !isBytes(w.eph, KEY_BYTES) || !isBytes(w.n, SEAL_NONCE_BYTES) || !isBytes(w.wk, KEY_BYTES + TAG_BYTES)) return 'body.wraps';
    if (i > 0 && compareBytes(wraps[i - 1].to, w.to) >= 0) return 'body.wraps.order';
  }
  return null;
}

function sealedOk(s: Sealed | undefined, maxPlain: number): boolean {
  return !!s && isBytes(s.n, SEAL_NONCE_BYTES) && s.ct instanceof Uint8Array && s.ct.length > TAG_BYTES && s.ct.length <= maxPlain + TAG_BYTES;
}

/** Bytewise order: negative when `a` sorts first. */
export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/** The shape rules of a frame, shared by the writer (a caller error throws) and the reader (`BAD_FRAME`). */
function shapeProblem(frame: UnsignedFrame): string | null {
  if (!(FRAME_TYPES as readonly string[]).includes(frame.type)) return 'type';
  if (!(INVITE_NETWORKS as readonly string[]).includes(frame.network)) return 'network';
  if (!isBytes(frame.vaultId, VAULT_ID_BYTES)) return 'vaultId';
  if (!isBytes(frame.manifestHash, HASH_BYTES)) return 'manifestHash';
  if (!isBytes(frame.proposalId, PROPOSAL_ID_BYTES)) return 'proposalId';
  if (!isBytes(frame.from, DEVICE_ID_BYTES)) return 'from';
  if (!isBytes(frame.nonce, FRAME_NONCE_BYTES)) return 'nonce';
  if (frame.type === 'cancel') return frame.body && Object.keys(frame.body).length === 0 ? null : 'body';
  if (frame.type === 'announce') {
    const a = frame.body?.announcement;
    return a instanceof Uint8Array && a.length >= 1 && a.length <= MAX_ANNOUNCE_BYTES ? null : 'body.announcement';
  }
  if (frame.type === 'note') {
    const wraps = wrapsProblem(frame.body?.wraps);
    if (wraps) return wraps;
    if (!isBytes(frame.body.recipientSetHash, HASH_BYTES)) return 'body.hash';
    return sealedOk(frame.body.part, MAX_NOTE_BYTES) ? null : 'body.part';
  }
  if (frame.type === 'freeze') {
    const b = frame.body;
    if (!Array.isArray(b?.wraps) || b.wraps.length === 0 || b.wraps.length > MAX_WRAPS) return 'body.wraps';
    for (let i = 0; i < b.wraps.length; i++) {
      const w = b.wraps[i];
      if (!isBytes(w?.to, DEVICE_ID_BYTES) || !isBytes(w.eph, KEY_BYTES) || !isBytes(w.n, SEAL_NONCE_BYTES) || !isBytes(w.wk, KEY_BYTES + TAG_BYTES)) return 'body.wraps';
      // Strictly ascending: sorted, and no device twice.
      if (i > 0 && compareBytes(b.wraps[i - 1].to, w.to) >= 0) return 'body.wraps.order';
    }
    if (!isBytes(b.recipientSetHash, HASH_BYTES) || !isBytes(b.plainHash, HASH_BYTES)) return 'body.hash';
    if (!Number.isSafeInteger(b.chunks) || b.chunks < 1 || b.chunks > MAX_CHUNKS) return 'body.chunks';
    if (!Number.isSafeInteger(b.size) || b.size < 1 || b.size > MAX_PLAINTEXT_BYTES) return 'body.size';
    // Every chunk holds 1 to CHUNK_BYTES bytes, so these chunks can carry exactly this size.
    if (b.size < b.chunks || b.size > b.chunks * CHUNK_BYTES) return 'body.size';
    return sealedOk(b.head, MAX_HEAD_BYTES) ? null : 'body.head';
  }
  if (frame.type === 'chunk' && (!Number.isSafeInteger(frame.body?.seq) || frame.body.seq < 0 || frame.body.seq >= MAX_CHUNKS)) return 'body.seq';
  return sealedOk(frame.body?.part, partLimit(frame.type)) ? null : 'body.part';
}

function checkedForWriting(frame: UnsignedFrame): void {
  const problem = shapeProblem(frame);
  if (problem) throw new TypeError(`Not a frame this client writes: ${problem}`);
}

/** The canonical CBOR of a frame without its signature: what the digest hashes. */
export function unsignedFrameBytes(frame: UnsignedFrame): Uint8Array {
  checkedForWriting(frame);
  return encodeCanonicalCbor(writable(frame));
}

/** `BLAKE2b-256("gero-vault/v1|frame|" || canonicalCBOR(Frame without sig))`, 32 bytes: what `sig` signs. */
export function frameDigest(frame: UnsignedFrame): Uint8Array {
  return hexToBytes(taggedHash(FRAME_TAG, unsignedFrameBytes(frame))) as Uint8Array;
}

/** Signs a frame: `sign` is Ed25519 by the sender's vault device key over the 32-byte digest. */
export function signFrame(frame: UnsignedFrame, sign: (digest: Uint8Array) => Uint8Array): Frame {
  const sig = sign(frameDigest(frame));
  if (!isBytes(sig, SIGNATURE_BYTES)) throw new TypeError('A frame signature is 64 bytes');
  return Object.freeze({ ...frame, sig });
}

/** The frame as it travels. Throws `TypeError` for a frame above 65,536 bytes (a caller error). */
export function encodeFrame(frame: Frame): Uint8Array {
  checkedForWriting(frame);
  if (!isBytes(frame.sig, SIGNATURE_BYTES)) throw new TypeError('A frame signature is 64 bytes');
  const bytes = encodeCanonicalCbor(writable(frame, frame.sig));
  if (bytes.length > MAX_FRAME_BYTES) throw new TypeError(`A frame is at most ${MAX_FRAME_BYTES} bytes`);
  return bytes;
}

const SEALED_KEYS = ['n', 'ct'] as const;

function readSealed(f: Fields, key: string, maxPlain: number): Sealed {
  const s = f.record(key, SEALED_KEYS);
  return { n: s.bytes('n', SEAL_NONCE_BYTES), ct: s.boundedBytes('ct', maxPlain + TAG_BYTES) };
}

function readWrap(value: CborValue, where: string): Wrap {
  const w = new Fields(value, ['to', 'eph', 'n', 'wk'], [], where);
  return { to: w.bytes('to', DEVICE_ID_BYTES), eph: w.bytes('eph', KEY_BYTES), n: w.bytes('n', SEAL_NONCE_BYTES), wk: w.bytes('wk', KEY_BYTES + TAG_BYTES) };
}

function readContent(type: FrameType, f: Fields): FrameContent {
  switch (type) {
    case 'freeze': {
      const b = f.record('body', ['wraps', 'recipientSetHash', 'chunks', 'size', 'plainHash', 'head']);
      return {
        type,
        body: {
          wraps: b.list('wraps', MAX_WRAPS).map((w, i) => readWrap(w, `body.wraps.${i}`)),
          recipientSetHash: b.bytes('recipientSetHash', HASH_BYTES),
          chunks: b.uint('chunks', MAX_CHUNKS),
          size: b.uint('size', MAX_PLAINTEXT_BYTES),
          plainHash: b.bytes('plainHash', HASH_BYTES),
          head: readSealed(b, 'head', MAX_HEAD_BYTES),
        },
      };
    }
    case 'chunk': {
      const b = f.record('body', ['seq', 'part']);
      return { type, body: { seq: b.uint('seq', MAX_CHUNKS - 1), part: readSealed(b, 'part', CHUNK_BYTES) } };
    }
    case 'cancel':
      f.record('body', []);
      return { type, body: {} };
    case 'announce':
      return { type, body: { announcement: f.record('body', ['announcement']).boundedBytes('announcement', MAX_ANNOUNCE_BYTES) } };
    case 'note': {
      const b = f.record('body', ['wraps', 'recipientSetHash', 'part']);
      return {
        type,
        body: {
          wraps: b.list('wraps', MAX_WRAPS).map((w, i) => readWrap(w, `body.wraps.${i}`)),
          recipientSetHash: b.bytes('recipientSetHash', HASH_BYTES),
          part: readSealed(b, 'part', MAX_NOTE_BYTES),
        },
      };
    }
    default:
      return { type, body: { part: readSealed(f.record('body', ['part']), 'part', partLimit(type)) } };
  }
}

/**
 * Reads a frame. `BAD_FRAME` (with the failed field as the detail) for anything that is not one
 * well-formed, canonically encoded frame of this version. The signature is NOT checked here:
 * `verifyFrameSignature` does that with the sender's key from the manifest (`receive.ts`).
 */
export function decodeFrame(bytes: Uint8Array): ProposalResult<Frame> {
  return attemptProposal(() => {
    try {
      const f = new Fields(decodeStrict(bytes, MAX_FRAME_BYTES).value, ['v', 'type', 'network', 'vaultId', 'manifestHash', 'proposalId', 'from', 'nonce', 'body', 'sig'], [], 'frame');
      if (f.uint('v') !== FRAME_VERSION) refuseProposal('BAD_FRAME', 'v');
      const type = f.text('type') as FrameType;
      if (!(FRAME_TYPES as readonly string[]).includes(type)) refuseProposal('BAD_FRAME', 'type');
      const network = f.text('network') as InviteNetwork;
      if (!(INVITE_NETWORKS as readonly string[]).includes(network)) refuseProposal('BAD_FRAME', 'network');
      const frame = {
        network,
        vaultId: f.bytes('vaultId', VAULT_ID_BYTES),
        manifestHash: f.bytes('manifestHash', HASH_BYTES),
        proposalId: f.bytes('proposalId', PROPOSAL_ID_BYTES),
        from: f.bytes('from', DEVICE_ID_BYTES),
        nonce: f.bytes('nonce', FRAME_NONCE_BYTES),
        ...readContent(type, f),
        sig: f.bytes('sig', SIGNATURE_BYTES),
      } as Frame;
      const problem = shapeProblem(frame);
      if (problem) refuseProposal('BAD_FRAME', problem);
      if (!sameBytes(bytes, encodeCanonicalCbor(writable(frame, frame.sig)))) refuseProposal('BAD_FRAME', 'not_canonical');
      return Object.freeze(frame);
    } catch (e) {
      if (e instanceof ProposalRefusal) throw e;
      if (e instanceof InviteRefusal) return refuseProposal('BAD_FRAME', e.field ?? e.code.toLowerCase());
      if (e instanceof TypeError) return refuseProposal('BAD_FRAME', 'shape');
      throw e;
    }
  });
}

/** Whether `sig` is the device key's signature (strict Ed25519) over the frame digest. Never throws. */
export async function verifyFrameSignature(frame: Frame, ed25519Pub: string): Promise<boolean> {
  try {
    const key = hexToBytes(ed25519Pub);
    if (key?.length !== KEY_BYTES) return false;
    const { sig, ...unsigned } = frame;
    return await verifyEd25519(key, sig, frameDigest(unsigned as UnsignedFrame));
  } catch {
    return false;
  }
}

/** `<vaultId>:<proposalId>:<nonce>` in hex: the replay key a device keeps for every frame it accepted. */
export function replayKey(frame: Pick<FrameBase, 'vaultId' | 'proposalId' | 'nonce'>): string {
  return `${bytesToHex(frame.vaultId)}:${bytesToHex(frame.proposalId)}:${bytesToHex(frame.nonce)}`;
}
