/**
 * The activity log of a vault's requests (GV-113, reduced: no hash chain; `PROTOCOL.md` 7): who
 * proposed, signed, rejected, cancelled and submitted each request, from which device and when this
 * device saw it, each act backed where it can be by the signed frame it came in.
 *
 * A frame proves that a device bound in the manifest sent it for this vault and this proposal: its
 * signature is checked against that device's key, from a binding or, for a device removed since, its
 * tombstone. Its sealed parts stay sealed: the export carries no key that opens them, so the
 * transaction id and memo of a request are this device's own reading, never proven by the export.
 * Times are when this device accepted or sent each frame; a frame carries no time of its sender's.
 *
 * `verifyActivityExport` checks an exported log offline against the manifest inside it, with no
 * Gero service. Pure: no clock, no storage.
 */
import { bytesToHex, hexToBytes } from '../cbor';
import { decodeManifest, type VaultManifest } from '../manifest';
import type { FrameType } from './constants';
import { decodeFrame, verifyFrameSignature, type Frame } from './frame';

export const ACTIVITY_FORMAT = 'gero-vault-activity/v1';

/** The acts a log shows, one per frame type that is not a chunk or an announcement. */
export type ActivityKind = 'proposed' | 'signed' | 'rejected' | 'cancelled' | 'submitted';
export const KIND_OF_FRAME: Readonly<Partial<Record<FrameType, ActivityKind>>> = {
  freeze: 'proposed', sign: 'signed', reject: 'rejected', cancel: 'cancelled', submitted: 'submitted',
};
export const FRAME_OF_KIND: Readonly<Record<ActivityKind, FrameType>> = {
  proposed: 'freeze', signed: 'sign', rejected: 'reject', cancelled: 'cancel', submitted: 'submitted',
};

/**
 * What a frame proves for one act:
 * - `ok`: a device of the manifest signed this frame, for this vault, this proposal and this act;
 * - `not_a_frame`: the bytes do not read as a frame;
 * - `wrong_vault`, `mismatch`: another vault, or another proposal, act or sender than the entry says;
 * - `unknown_device`: the sender is not a device of the manifest (bound or removed);
 * - `bad_signature`: the signature is not that device's.
 */
export type EvidenceVerdict = 'ok' | 'not_a_frame' | 'wrong_vault' | 'mismatch' | 'unknown_device' | 'bad_signature';

/** Every device a manifest knows, bound now or removed (tombstone), with what it is. */
export interface KnownDevice {
  readonly deviceId: string;
  readonly ed25519Pub: string;
  readonly role: 'owner' | 'backupHolder' | 'viewer' | 'proposer';
  /** The owner or backup holder it belongs to; absent for a viewer or a proposer. */
  readonly credential?: string;
  /** Its label in the manifest (a claim); absent for a removed device. */
  readonly label?: string;
  readonly removed: boolean;
}

export function knownDevices(manifest: VaultManifest): KnownDevice[] {
  const r = manifest.roles;
  const bound = (role: KnownDevice['role'], list: readonly { readonly devices: readonly { deviceId: string; ed25519Pub: string; label: string; credential?: string }[] }[]) =>
    list.flatMap(e => e.devices.map(d => ({ deviceId: d.deviceId, ed25519Pub: d.ed25519Pub, role, ...(d.credential ? { credential: d.credential } : {}), label: d.label, removed: false })));
  const removed = (role: KnownDevice['role'], list: readonly { credential: string; removedDevices: readonly { deviceId: string; ed25519Pub: string }[] }[]) =>
    list.flatMap(e => e.removedDevices.map(t => ({ deviceId: t.deviceId, ed25519Pub: t.ed25519Pub, role, credential: e.credential, removed: true })));
  return [
    ...bound('owner', r.owners), ...bound('backupHolder', r.backupHolders), ...bound('viewer', r.viewers), ...bound('proposer', r.proposers ?? []),
    ...removed('owner', r.owners), ...removed('backupHolder', r.backupHolders),
  ];
}

/** Checks one kept frame for the act an entry names. Never throws. */
export async function checkEvidence(
  frameBytes: Uint8Array,
  devices: readonly KnownDevice[],
  expect: { readonly vaultId: string; readonly proposalId: string; readonly kind: ActivityKind; readonly deviceId?: string },
): Promise<EvidenceVerdict> {
  const decoded = decodeFrame(frameBytes);
  if (decoded.ok === false) return 'not_a_frame';
  const frame: Frame = decoded.value;
  if (bytesToHex(frame.vaultId) !== expect.vaultId) return 'wrong_vault';
  const from = bytesToHex(frame.from);
  if (bytesToHex(frame.proposalId) !== expect.proposalId || frame.type !== FRAME_OF_KIND[expect.kind] || (expect.deviceId !== undefined && from !== expect.deviceId)) return 'mismatch';
  const device = devices.find(d => d.deviceId === from);
  if (!device) return 'unknown_device';
  return (await verifyFrameSignature(frame, device.ed25519Pub)) ? 'ok' : 'bad_signature';
}

// -------------------------------------------------------------------------------------------------
// The export

export interface ActivityExportEntry {
  readonly kind: ActivityKind;
  /** The sending device, hex; absent for a signature imported by file (its device is not known). */
  readonly deviceId?: string;
  /** The owner who acted (payment key hash); absent for a proposer device. */
  readonly credential?: string;
  /** How a signature came to this device: its own wallet, the room, or a file. */
  readonly via?: 'own' | 'room' | 'file';
  /** A reject's reason. */
  readonly reason?: string;
  /** When this device accepted or sent it (ISO 8601): this device's clock, not the sender's. */
  readonly seenAt: string;
  /** The signed frame, canonical CBOR hex; absent when this device holds none for the act. */
  readonly frame?: string;
}

export interface ActivityExportRequest {
  readonly proposalId: string;
  /** This device's reading of the request: not proven by the frames (their parts are sealed). */
  readonly txId?: string;
  /** Present only when the exporter chose to include memos. */
  readonly memo?: string;
  readonly entries: readonly ActivityExportEntry[];
}

export interface ActivityExport {
  readonly format: typeof ACTIVITY_FORMAT;
  readonly vaultId: string;
  readonly network: string;
  readonly exportedAt: string;
  /** The manifest this device holds, canonical CBOR hex: what every frame is checked against. */
  readonly manifest: string;
  readonly requests: readonly ActivityExportRequest[];
}

export interface ActivityVerification {
  /** The manifest reads and is this vault's. */
  readonly manifestOk: boolean;
  /** One verdict per entry that carries a frame, in order. */
  readonly frames: readonly { readonly proposalId: string; readonly index: number; readonly kind: ActivityKind; readonly verdict: EvidenceVerdict }[];
  /** Entries with no frame: shown as this device's notes only (a file signature, or one never sent). */
  readonly unproven: number;
  /** Every frame verified. */
  readonly ok: boolean;
}

const HEX = /^(?:[0-9a-f]{2})+$/;

/**
 * Verifies an exported activity log offline: the manifest decodes and is the export's vault, and
 * every frame is a frame of that vault, for its entry's proposal, act and device, signed by a device
 * the manifest names. Never throws; a file that is not an export is `manifestOk: false`.
 */
export async function verifyActivityExport(text: string): Promise<ActivityVerification> {
  const fail: ActivityVerification = { manifestOk: false, frames: [], unproven: 0, ok: false };
  let parsed: ActivityExport;
  try {
    parsed = JSON.parse(text) as ActivityExport;
  } catch {
    return fail;
  }
  if (!parsed || parsed.format !== ACTIVITY_FORMAT || typeof parsed.manifest !== 'string' || !Array.isArray(parsed.requests)) return fail;
  const decoded = decodeManifest(parsed.manifest);
  if (decoded.ok === false || decoded.manifest.vaultId !== parsed.vaultId) return fail;
  const devices = knownDevices(decoded.manifest);
  const frames: { proposalId: string; index: number; kind: ActivityKind; verdict: EvidenceVerdict }[] = [];
  let unproven = 0;
  for (const request of parsed.requests) {
    for (const [index, entry] of (request?.entries ?? []).entries()) {
      if (typeof entry?.frame !== 'string') {
        unproven++;
        continue;
      }
      const verdict = HEX.test(entry.frame)
        ? await checkEvidence(hexToBytes(entry.frame) as Uint8Array, devices, { vaultId: parsed.vaultId, proposalId: String(request.proposalId), kind: entry.kind, ...(entry.deviceId ? { deviceId: entry.deviceId } : {}) })
        : 'not_a_frame';
      frames.push({ proposalId: String(request.proposalId), index, kind: entry.kind, verdict });
    }
  }
  return { manifestOk: true, frames, unproven, ok: frames.every(f => f.verdict === 'ok') };
}
