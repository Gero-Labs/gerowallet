/**
 * The receiver checks of `PROTOCOL.md` 4.2 to 4.5, against the manifest THIS device accepted.
 * Nothing a frame says about its vault, its sender or its recipients is taken on its word.
 *
 * In order, for every frame (`checkSender`): its network, vault and manifest hash are this
 * room's (`WRONG_NETWORK`, `WRONG_VAULT`, `MANIFEST_STALE`); its sender is a device `bound` in the
 * manifest, of an owner, or of a proposer for a `freeze`, `chunk` or `cancel` only (`NOT_BOUND`, 4.8);
 * its signature is that device's (`BAD_FRAME`).
 *
 * Then by type: a `freeze` wraps the content key to exactly the manifest's key-wrap recipients
 * (`SUBSET_MISMATCH`), this device's own wrap opens it and the head opens (`DECRYPT_FAILED`); each
 * `chunk` opens; the pieces give `size` bytes that hash to `plainHash` (`DIGEST_MISMATCH`). What
 * the plaintext means (the bundle, a witness file) is checked by the caller with the spend-by-file
 * readers: this folder never parses them.
 *
 * Pure: no clock, no storage. Every function throws `ProposalRefusal` for untrusted input.
 */
import { bytesToHex, hexToBytes } from '../cbor';
import { WIRE_NETWORK, deviceStanding, keyWrapRecipients, manifestHash, normalizeManifest, type OwnerDeviceBinding, type VaultManifest } from '../manifest';
import type { InviteNetwork } from '../invite/constants';
import { sameBytes } from '../invite/codec';
import { refuseProposal, type RejectReason } from './constants';
import { compareBytes, verifyFrameSignature, type Frame, type FrameOf } from './frame';
import { decodeHead, decodeNote, decodeReject, decodeSubmitted, joinPlaintext, recipientSetHash, type NotePayload, type ProposalHead } from './payloads';
import { openPart, openWrap, type ProposalRef } from './seal';

/** What a room's frames are checked against: the manifest this device accepted, and its hashes. */
export interface RoomContext {
  readonly manifest: VaultManifest;
  readonly network: InviteNetwork;
  readonly vaultId: Uint8Array;
  readonly manifestHash: Uint8Array;
}

/** Throws `GeroVaultError('INVALID_MANIFEST')` for a manifest that does not validate. */
export function roomContext(manifest: VaultManifest): RoomContext {
  const m = normalizeManifest(manifest);
  return Object.freeze({
    manifest: m,
    network: WIRE_NETWORK[m.network] as InviteNetwork,
    vaultId: hexToBytes(m.vaultId) as Uint8Array,
    manifestHash: hexToBytes(manifestHash(m)) as Uint8Array,
  });
}

function everyBinding(m: VaultManifest): OwnerDeviceBinding[] {
  const r = m.roles;
  return [...r.owners, ...r.backupHolders, ...r.guardians, ...r.delegates, ...r.viewers, ...(r.proposers ?? [])].flatMap(e => e.devices);
}

/** The frames a proposer device may send (PROTOCOL 4.8): it prepares requests and withdraws its own, and signs nothing. */
const PROPOSER_FRAMES: ReadonlySet<Frame['type']> = new Set(['freeze', 'chunk', 'cancel']);

/** The proposer binding a device id names in the manifest, if any. */
export function proposerBinding(manifest: VaultManifest, deviceId: string): OwnerDeviceBinding | undefined {
  return (manifest.roles.proposers ?? []).flatMap(e => e.devices).find(b => b.deviceId === deviceId);
}

/**
 * The sender of a frame: a device `bound` in the manifest whose key signed the frame: an owner's,
 * or a proposer's for a `freeze`, `chunk` or `cancel` (GV-111; a proposer binding has no
 * `credential`). Phase 1 takes nothing from a backup holder or a viewer.
 */
export async function checkSender(frame: Frame, ctx: RoomContext): Promise<OwnerDeviceBinding> {
  if (frame.network !== ctx.network) return refuseProposal('WRONG_NETWORK');
  if (!sameBytes(frame.vaultId, ctx.vaultId)) return refuseProposal('WRONG_VAULT');
  if (!sameBytes(frame.manifestHash, ctx.manifestHash)) return refuseProposal('MANIFEST_STALE');
  const from = bytesToHex(frame.from);
  const named = everyBinding(ctx.manifest).find(b => b.deviceId === from);
  // A removed device (a tombstone), a lapsed viewer and a device the manifest never held all end here.
  if (!named) return refuseProposal('NOT_BOUND', 'unknown');
  const standing = deviceStanding(ctx.manifest, named.ed25519Pub);
  if (standing.status !== 'bound') return refuseProposal('NOT_BOUND', standing.status);
  if (standing.binding.role === 'proposer') {
    if (!PROPOSER_FRAMES.has(frame.type)) return refuseProposal('NOT_BOUND', 'proposer');
  } else if (standing.binding.role !== 'owner' || !standing.binding.credential) {
    return refuseProposal('NOT_BOUND', 'role');
  }
  if (!(await verifyFrameSignature(frame, standing.binding.ed25519Pub))) return refuseProposal('BAD_FRAME', 'sig');
  return standing.binding;
}

const refOf = (frame: Pick<Frame, 'vaultId' | 'proposalId'>): ProposalRef => ({ vaultId: frame.vaultId, proposalId: frame.proposalId });

/** This device as a recipient: its device id and its X25519 secret (the binding's `x25519Pub` is the public half). */
export interface OwnDevice {
  readonly deviceId: Uint8Array;
  readonly x25519Secret: Uint8Array;
}

export interface OpenedFreeze {
  readonly contentKey: Uint8Array;
  readonly head: ProposalHead;
  readonly chunks: number;
  readonly size: number;
  readonly plainHash: Uint8Array;
}

/**
 * The wraps of a `freeze` whose sender `checkSender` accepted: exactly the manifest's key-wrap
 * recipients, plus the proposer itself for a proposer's freeze (4.8), and a `recipientSetHash` that
 * recomputes (`SUBSET_MISMATCH`). Opens nothing: a viewer device (GV-153), which has no wrap, checks
 * this much of a request before it shows that one was made.
 */
export function checkFreezeWraps(frame: FrameOf<'freeze'>, ctx: RoomContext): void {
  // A proposer's freeze also wraps to the proposer's own device, so it can show its own request (4.8).
  const sender = proposerBinding(ctx.manifest, bytesToHex(frame.from));
  const expected = [...keyWrapRecipients(ctx.manifest), ...(sender ? [sender] : [])].map(b => hexToBytes(b.deviceId) as Uint8Array).sort(compareBytes);
  const wraps = frame.body.wraps;
  if (wraps.length !== expected.length || wraps.some((w, i) => !sameBytes(w.to, expected[i]))) return refuseProposal('SUBSET_MISMATCH', 'wraps');
  if (!sameBytes(frame.body.recipientSetHash, recipientSetHash(expected))) return refuseProposal('SUBSET_MISMATCH', 'recipientSetHash');
}

/**
 * Opens a `freeze` whose sender `checkSender` accepted: the wraps cover exactly the manifest's
 * key-wrap recipients and `recipientSetHash` recomputes (`SUBSET_MISMATCH`), this device's wrap
 * opens the content key and the head opens under it (`DECRYPT_FAILED`), the head reads (`BAD_FRAME`).
 */
export function openFreeze(frame: FrameOf<'freeze'>, ctx: RoomContext, own: OwnDevice): OpenedFreeze {
  checkFreezeWraps(frame, ctx);
  const wraps = frame.body.wraps;
  const mine = wraps.find(w => sameBytes(w.to, own.deviceId));
  if (!mine) return refuseProposal('SUBSET_MISMATCH', 'own');
  const ref = refOf(frame);
  const contentKey = openWrap(ref, frame.from, mine, own.x25519Secret);
  const head = decodeHead(openPart('freeze', ref, contentKey, frame.body.head));
  return Object.freeze({ contentKey, head, chunks: frame.body.chunks, size: frame.body.size, plainHash: frame.body.plainHash });
}

/** One chunk's bytes. Throws `DECRYPT_FAILED`, and `BAD_FRAME` for an index the freeze does not have. */
export function openChunk(frame: FrameOf<'chunk'>, contentKey: Uint8Array, chunks: number): Uint8Array {
  if (frame.body.seq >= chunks) return refuseProposal('BAD_FRAME', 'body.seq');
  return openPart('chunk', refOf(frame), contentKey, frame.body.part, frame.body.seq);
}

/**
 * The plaintext once every chunk arrived, or undefined while one is missing. Throws
 * `DIGEST_MISMATCH` when the pieces do not give `size` bytes that hash to `plainHash`.
 */
export function assemblePlaintext(freeze: Pick<OpenedFreeze, 'chunks' | 'size' | 'plainHash'>, parts: ReadonlyMap<number, Uint8Array>): Uint8Array | undefined {
  const ordered: Uint8Array[] = [];
  for (let seq = 0; seq < freeze.chunks; seq++) {
    const part = parts.get(seq);
    if (!part) return undefined;
    ordered.push(part);
  }
  return joinPlaintext(ordered, freeze);
}

/** The witness file bytes of a `sign`. Throws `DECRYPT_FAILED`. */
export function openSign(frame: FrameOf<'sign'>, contentKey: Uint8Array): Uint8Array {
  return openPart('sign', refOf(frame), contentKey, frame.body.part);
}

/** The reason of a `reject`. Throws `DECRYPT_FAILED`, `BAD_FRAME`. */
export function openReject(frame: FrameOf<'reject'>, contentKey: Uint8Array): RejectReason {
  return decodeReject(openPart('reject', refOf(frame), contentKey, frame.body.part));
}

/** The transaction id a `submitted` names; the caller requires it to be the proposal's (`DIGEST_MISMATCH`). */
export function openSubmitted(frame: FrameOf<'submitted'>, contentKey: Uint8Array): string {
  return decodeSubmitted(openPart('submitted', refOf(frame), contentKey, frame.body.part));
}

/**
 * Whether a room can exist for a manifest (PROTOCOL 1): every owner has a bound device, and no
 * owner is an external cosigner (made from pasted keys). Otherwise the vault keeps signing files.
 */
export function manifestHasRoom(manifest: VaultManifest): boolean {
  const m = normalizeManifest(manifest);
  if (m.roles.external.some(e => e.role === 'owner')) return false;
  return m.roles.owners.length > 0 && m.roles.owners.every(o => o.devices.length > 0);
}

/**
 * Opens a `note` (GV-114, PROTOCOL 4.9) whose sender `checkSender` accepted as an owner device: the
 * wraps cover exactly the manifest's key-wrap recipients (`SUBSET_MISMATCH`), this device's wrap
 * opens the key and the note opens under it (`DECRYPT_FAILED`), the note reads (`BAD_FRAME`).
 */
export function openNote(frame: FrameOf<'note'>, ctx: RoomContext, own: OwnDevice): NotePayload {
  const expected = keyWrapRecipients(ctx.manifest).map(b => hexToBytes(b.deviceId) as Uint8Array).sort(compareBytes);
  const wraps = frame.body.wraps;
  if (wraps.length !== expected.length || wraps.some((w, i) => !sameBytes(w.to, expected[i]))) return refuseProposal('SUBSET_MISMATCH', 'wraps');
  if (!sameBytes(frame.body.recipientSetHash, recipientSetHash(expected))) return refuseProposal('SUBSET_MISMATCH', 'recipientSetHash');
  const mine = wraps.find(w => sameBytes(w.to, own.deviceId));
  if (!mine) return refuseProposal('SUBSET_MISMATCH', 'own');
  const ref = refOf(frame);
  return decodeNote(openPart('note', ref, openWrap(ref, frame.from, mine, own.x25519Secret), frame.body.part));
}
