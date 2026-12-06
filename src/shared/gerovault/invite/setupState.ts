/**
 * The two payloads that finish an invitation setup (`PROTOCOL.md` section 9):
 *
 *   BINDING      { v, kind: "binding", setupId, seq, binding }             cosigner -> initiator
 *   SETUP_STATE  { v, kind: "setup-state", setupId, seq, status, manifest } initiator -> one cosigner
 *   SETUP_STATE  { v, kind: "setup-state", setupId, seq, status: "cancelled", secret }   (the setup was cancelled)
 *
 * `binding` and `manifest` are byte strings holding the canonical CBOR the manifest module writes
 * (`encodeParticipantBinding`, `encodeManifest`), so each has exactly one encoding and the
 * manifest's own reader checks it.
 *
 * Nothing here trusts the sender. A cosigner checks a setup state against the invitation it
 * accepted and against keys it derived itself; the initiator checks a binding against the ACCEPT
 * of the same cosigner. Pure: no clock, no randomness, no storage.
 */
import {
  MAX_BINDING_BYTES,
  OwnerDeviceBinding,
  VaultManifest,
  decodeManifest,
  decodeParticipantBinding,
  deviceIdOf,
  encodeManifest,
  encodeParticipantBinding,
  manifestTemplate,
  proposerAdmissionDigest,
  verifyDeviceSignature,
  viewerAdmissionDigest,
} from '../manifest';
import { isUsableEd25519Key, verifyEd25519 } from '../attestation';
import { KeylessJoiner, verifyKeylessAdmission, writtenLabel } from './keyless';
import { CborWritable, encodeCanonicalCbor } from '../canonicalCbor';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes } from '../cbor';
import { InviteDevice, InviteVaultKeys, checkOwnerBinding, inviteVault } from './bindings';
import {
  INVITE_VERSION,
  InviteNetwork,
  KEY_BYTES,
  KeylessInviteRole,
  MAX_PLAINTEXT_BYTES,
  MAX_SETUP_PROPOSERS,
  MAX_SETUP_SEQ,
  PAYLOAD_KIND,
  SETUP_ID_BYTES,
  SETUP_STATUSES,
  SetupStatus,
  vaultNetworkOf,
} from './constants';
import { Fields, InviteResult, attempt, attemptAsync, bytesToHex, decodeStrict, expectHeader, refuse, requireCanonical, sameBytes } from './codec';

export interface BindingMessage {
  readonly setupId: Uint8Array;
  /** The `seq` of the setup state this binding answers. */
  readonly seq: number;
  readonly binding: OwnerDeviceBinding;
  /**
   * The sender's device admitting the proposers the state named (GV-153, section 12.5): for each
   * proposer (by device id), the sender device's signature over its admission digest. Absent when
   * it admits none.
   */
  readonly admissions?: readonly ProposerAdmission[];
}

/** One owner device's admission of one proposer, as a BINDING carries it. */
export interface ProposerAdmission {
  /** The proposer's device id, 16 bytes of lowercase hex. */
  readonly proposer: string;
  /** 64 bytes, lowercase hex: the admitting device's Ed25519 over the proposer's admission digest. */
  readonly signature: string;
}

/** The states that carry a manifest. */
export type ManifestStatus = Exclude<SetupStatus, 'cancelled'>;

export interface SetupStateMessage {
  readonly setupId: Uint8Array;
  /** Rises with every state the initiator sends for this setup. */
  readonly seq: number;
  /**
   * `bindings`: the manifest so far (the initiator's binding, and any cosigner's it already has);
   * each cosigner answers with its own BINDING. `final`: every owner has a binding.
   */
  readonly status: ManifestStatus;
  readonly manifest: VaultManifest;
  /** The manifest's canonical CBOR, lowercase hex, as it was received or sent. */
  readonly manifestCbor: string;
  /**
   * `bindings` only (GV-153, section 12.5): proposers who joined, for the owners to admit. Each
   * owner computes the proposer's binding body from these and the vault id (`keylessBody`).
   */
  readonly proposers?: readonly KeylessJoiner[];
}

/**
 * The initiator cancelled the setup after this cosigner joined. `secret` is the revoke secret of the
 * very invitation (or link copy) the cosigner accepted: its SHA-256 is that INVITE's `revokeHash`
 * (4.4), which only the initiator can open. No manifest: there is no vault.
 */
export interface SetupCancelMessage {
  readonly setupId: Uint8Array;
  readonly seq: number;
  readonly status: 'cancelled';
  readonly secret: Uint8Array;
}

function checked<T>(bytes: Uint8Array, decode: (b: Uint8Array) => InviteResult<T>): Uint8Array {
  const back = decode(bytes);
  if (back.ok === false) throw new TypeError(`Setup payload refused by its own reader: ${back.code}${back.field ? ` (${back.field})` : ''}`);
  return bytes;
}

function seqOf(f: Fields): number {
  const seq = f.uint('seq', MAX_SETUP_SEQ);
  if (seq < 1) refuse('BAD_FIELD', 'seq');
  return seq;
}

// ---------------------------------------------------------------------------------------------
// BINDING

/** The canonical CBOR of a BINDING. Throws for a message its own reader would refuse. */
export function encodeBindingMessage(message: BindingMessage): Uint8Array {
  const value: Record<string, CborWritable> = { v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING, setupId: message.setupId, seq: message.seq, binding: encodeParticipantBinding(message.binding) };
  if (message.admissions !== undefined) value['admissions'] = admissionsValue(message.admissions);
  return checked(encodeCanonicalCbor(value), decodeBindingMessage);
}

/** Admissions on the wire: sorted by proposer, raw bytes. */
function admissionsValue(admissions: readonly ProposerAdmission[]): CborWritable[] {
  return [...admissions]
    .sort((a, b) => (a.proposer < b.proposer ? -1 : a.proposer > b.proposer ? 1 : 0))
    .map(a => ({ proposer: hexToBytes(a.proposer) as Uint8Array, signature: hexToBytes(a.signature) as Uint8Array }));
}

function readAdmissions(f: Fields): ProposerAdmission[] {
  const list = f.list('admissions', MAX_SETUP_PROPOSERS).map((v, n) => {
    const a = new Fields(v, ['proposer', 'signature'], [], `admissions.${n}`);
    return { proposer: bytesToHex(a.bytes('proposer', 16)), signature: bytesToHex(a.bytes('signature', 64)) };
  });
  if (list.length === 0) refuse('BAD_FIELD', 'admissions');
  // Sorted, one per proposer: one encoding.
  if (list.some((a, i) => i > 0 && list[i - 1].proposer >= a.proposer)) refuse('BAD_FIELD', 'admissions.order');
  return list;
}

/** Structure of a BINDING (no signature check). */
export function decodeBindingMessage(bytes: Uint8Array): InviteResult<BindingMessage> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES.BINDING).value, ['v', 'kind', 'setupId', 'seq', 'binding'], ['admissions'], 'binding');
    expectHeader(f, PAYLOAD_KIND.BINDING);
    const setupId = f.bytes('setupId', SETUP_ID_BYTES);
    const seq = seqOf(f);
    const raw = f.boundedBytes('binding', MAX_BINDING_BYTES);
    const binding = decodeParticipantBinding(raw) ?? refuse('BAD_BINDING', 'encoding');
    const admissions = f.has('admissions') ? readAdmissions(f) : undefined;
    const value: Record<string, CborWritable> = { v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING, setupId, seq, binding: raw };
    if (admissions) value['admissions'] = admissionsValue(admissions);
    requireCanonical(bytes, value);
    return { setupId, seq, binding, ...(admissions ? { admissions } : {}) };
  });
}

/**
 * A BINDING the initiator may put in the manifest: for this setup, answering a state it sent
 * (`1 <= seq <= sentSeq`), and a binding that checks out for the vault id the initiator computed.
 * `ownerOf` names the cosigner the binding's vault keys belong to (their ACCEPT's keys and
 * device); a binding of nobody in the setup is refused.
 */
export async function openBindingMessage(
  bytes: Uint8Array,
  expect: {
    readonly setupId: Uint8Array;
    readonly network: InviteNetwork;
    readonly vaultId: string;
    readonly sentSeq: number;
    ownerOf(paymentKey: string): { readonly vaultKeys: InviteVaultKeys; readonly device: InviteDevice } | undefined;
    /** The proposers the states sent so far named (section 12.5): what an admission may be for. */
    readonly proposers?: readonly KeylessJoiner[];
  },
): Promise<InviteResult<BindingMessage>> {
  const decoded = decodeBindingMessage(bytes);
  if (decoded.ok === false) return decoded;
  return attemptAsync(async () => {
    const { setupId, seq, binding } = decoded.value;
    if (!sameBytes(setupId, expect.setupId)) refuse('WRONG_SETUP');
    if (seq > expect.sentSeq) refuse('BAD_FIELD', 'seq');
    const owner = binding.vaultKeys ? expect.ownerOf(binding.vaultKeys.payment) : undefined;
    if (!owner) return refuse('BAD_BINDING', 'owner');
    const bound = await checkOwnerBinding(binding, { vaultId: expect.vaultId, network: vaultNetworkOf(expect.network), vaultKeys: owner.vaultKeys, device: owner.device });
    if (bound.ok === false) refuse(bound.code, bound.field);
    // Each admission is this cosigner's device's, for a proposer the setup named: the device that
    // made the binding is the one its ACCEPT named, so its key is known.
    for (const admission of decoded.value.admissions ?? []) {
      const proposer = (expect.proposers ?? []).find(p => deviceIdOf(bytesToHex(p.device.ed25519Pub)) === admission.proposer);
      if (!proposer) refuse('BAD_FIELD', 'admissions.proposer');
      const ok = await verifyKeylessAdmission(expect.vaultId, proposer as KeylessJoiner, { deviceId: binding.deviceId, signature: admission.signature }, { ed25519Pub: binding.ed25519Pub });
      if (!ok) refuse('BAD_SIGNATURE', 'admissions');
    }
    return decoded.value;
  });
}

// ---------------------------------------------------------------------------------------------
// SETUP_STATE

/** The canonical CBOR of a SETUP_STATE `cancelled`: the revoke secret, and no manifest. */
export function encodeSetupCancel(message: { readonly setupId: Uint8Array; readonly seq: number; readonly secret: Uint8Array }): Uint8Array {
  return checked(
    encodeCanonicalCbor({ v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId: message.setupId, seq: message.seq, status: 'cancelled', secret: message.secret }),
    decodeSetupState,
  );
}

/** Proposers on the wire, sorted by Ed25519 key: one encoding. */
function proposersValue(proposers: readonly KeylessJoiner[]): CborWritable[] {
  return [...proposers]
    .sort((a, b) => (bytesToHex(a.device.ed25519Pub) < bytesToHex(b.device.ed25519Pub) ? -1 : 1))
    .map(p => ({ ed25519Pub: p.device.ed25519Pub, x25519Pub: p.device.x25519Pub, label: p.label }));
}

function readProposers(f: Fields): KeylessJoiner[] {
  const list = f.list('proposers', MAX_SETUP_PROPOSERS).map((v, n) => {
    const p = new Fields(v, ['ed25519Pub', 'x25519Pub', 'label'], [], `proposers.${n}`);
    const ed25519Pub = p.bytes('ed25519Pub', KEY_BYTES);
    if (!isUsableEd25519Key(bytesToHex(ed25519Pub))) refuse('BAD_KEY', `proposers.${n}.ed25519Pub`);
    const x25519Pub = p.x25519('x25519Pub');
    if (sameBytes(ed25519Pub, x25519Pub)) refuse('BAD_KEY', `proposers.${n}`);
    return { role: 'proposer' as const, label: writtenLabel(p, 'label', `proposers.${n}.label`), device: { ed25519Pub, x25519Pub } };
  });
  if (list.length === 0) refuse('BAD_FIELD', 'proposers');
  const keys = list.map(p => bytesToHex(p.device.ed25519Pub));
  if (keys.some((k, i) => i > 0 && keys[i - 1] >= k)) refuse('BAD_FIELD', 'proposers.order');
  return list;
}

/**
 * The canonical CBOR of a SETUP_STATE. `proposers` (GV-153) only with `bindings`. Throws for a
 * manifest that does not encode, or one too large.
 */
export function encodeSetupState(message: { readonly setupId: Uint8Array; readonly seq: number; readonly status: ManifestStatus; readonly manifest: VaultManifest; readonly proposers?: readonly KeylessJoiner[] }): Uint8Array {
  const manifest = hexToBytes(encodeManifest(message.manifest));
  const value: Record<string, CborWritable> = { v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId: message.setupId, seq: message.seq, status: message.status, manifest: manifest as Uint8Array };
  if (message.proposers?.length) value['proposers'] = proposersValue(message.proposers);
  return checked(encodeCanonicalCbor(value), decodeSetupState);
}

/**
 * Whether a SETUP_STATE with this manifest (and proposers) fits the 32,768-byte cap (GV-153,
 * section 12.7). Viewers and proposers make the final manifest larger: an initiator includes only
 * as many keyless entries as fit, and leaves the rest out, rather than failing at the last step.
 */
export function fitsSetupState(message: { readonly setupId: Uint8Array; readonly seq: number; readonly status: ManifestStatus; readonly manifest: VaultManifest; readonly proposers?: readonly KeylessJoiner[] }): boolean {
  try {
    return encodeSetupState(message).length <= MAX_PLAINTEXT_BYTES['SETUP-STATE'];
  } catch {
    return false;
  }
}

/** Structure of a SETUP_STATE: the envelope, and a manifest that decodes canonically (no signature check). */
export function decodeSetupState(bytes: Uint8Array): InviteResult<SetupStateMessage | SetupCancelMessage> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES['SETUP-STATE']).value, ['v', 'kind', 'setupId', 'seq', 'status'], ['manifest', 'secret', 'proposers'], 'state');
    expectHeader(f, PAYLOAD_KIND.SETUP_STATE);
    const setupId = f.bytes('setupId', SETUP_ID_BYTES);
    const seq = seqOf(f);
    const status = f.text('status');
    if (!(SETUP_STATUSES as readonly string[]).includes(status)) refuse('BAD_FIELD', 'status');
    if (status === 'cancelled') {
      // A cancel carries the revoke secret and nothing of a vault.
      if (f.has('manifest') || f.has('proposers')) refuse('BAD_FIELD', f.has('manifest') ? 'manifest' : 'proposers');
      if (!f.has('secret')) refuse('BAD_FIELD', 'secret');
      const secret = f.bytes('secret', KEY_BYTES);
      requireCanonical(bytes, { v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId, seq, status, secret });
      return { setupId, seq, status: 'cancelled' as const, secret };
    }
    if (f.has('secret') || !f.has('manifest')) refuse('BAD_FIELD', f.has('secret') ? 'secret' : 'manifest');
    const raw = f.boundedBytes('manifest', MAX_PLAINTEXT_BYTES['SETUP-STATE']);
    const read = decodeManifest(raw);
    if (read.ok === false) return refuse('BAD_MANIFEST', read.code);
    // Proposers to admit are asked for while bindings are collected, never in the final manifest.
    if (f.has('proposers') && status !== 'bindings') refuse('BAD_FIELD', 'proposers');
    const proposers = f.has('proposers') ? readProposers(f) : undefined;
    const value: Record<string, CborWritable> = { v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId, seq, status, manifest: raw };
    if (proposers) value['proposers'] = proposersValue(proposers);
    requireCanonical(bytes, value);
    return { setupId, seq, status: status as ManifestStatus, manifest: read.manifest, manifestCbor: read.cbor, ...(proposers ? { proposers } : {}) };
  });
}

export interface SetupStateExpectation {
  /** The setup this device accepted an invitation of. */
  readonly setupId: Uint8Array;
  readonly network: InviteNetwork;
  /** The terms the invitation named. */
  readonly owners: number;
  readonly threshold: number;
  /** The vault keys this device accepted with; absent for a keyless device (`keyless`). */
  readonly ownKeys?: InviteVaultKeys;
  /**
   * This device joined as a viewer or a proposer (GV-153, section 12): it holds no vault key, its
   * `final` binding is in that role, and a `bindings` state asks it to sign its binding body.
   */
  readonly keyless?: { readonly role: KeylessInviteRole };
  /**
   * An owner's client that handles keyless joiners (GV-153): it takes proposers to admit in a
   * `bindings` state and viewers and proposers in `final`, and shows them. Without it both are
   * refused (`BAD_FIELD` `proposers`, `BAD_MANIFEST` `roles`), so a client that cannot show who
   * else joins never accepts them unseen.
   */
  readonly allowKeyless?: boolean;
  /** The inviter's vault keys, from the checked INVITE. */
  readonly inviterKeys: InviteVaultKeys;
  /** This device's keys: a `final` manifest must hold its binding (under its owner, or in its keyless role). */
  readonly ownDevice: InviteDevice;
  /** The `seq` of the last state applied; absent when none was. */
  readonly appliedSeq?: number;
  /** The `revokeHash` of the invitation this device accepted: what a `cancelled` state must open. */
  readonly revokeHash?: Uint8Array;
}

/**
 * A SETUP_STATE a cosigner may act on (`PROTOCOL.md` 9.4). In this order:
 *
 * - the setup is the one it accepted (`WRONG_SETUP`) and the state is newer than the last one
 *   applied (`STALE_SEQ`);
 * - the manifest is the first revision of a standard vault on the invitation's network, with the
 *   invitation's threshold and owner count and nobody but owners, viewers and proposers
 *   (`WRONG_NETWORK`, `BAD_MANIFEST`);
 * - this device's own keys and the inviter's keys are among the owners (`BAD_MANIFEST`);
 * - the scripts and the vault id are the ones these owners' keys give, computed here
 *   (`BAD_MANIFEST`);
 * - every binding present is its entry's: signed by its device, attested by that entry's vault
 *   payment key, for this vault id (`BAD_BINDING`);
 * - `bindings` only for three or more owners, or with keyless joiners: to a two-owner cosigner when
 *   it names proposers to admit, to a keyless device always (`BAD_FIELD`); `final` only when every
 *   owner has a binding, this device's own among them (`BAD_FIELD`, `BAD_MANIFEST`);
 * - viewers and proposers (GV-153, section 12) only in `final`: each binding signed by its device,
 *   each admission by a device the manifest binds to an owner (`BAD_BINDING`). A keyless device
 *   (`expect.keyless`) checks no vault keys of its own; in `final` it must find its own binding in
 *   its role (`BAD_MANIFEST`, detail `own-device`, when it was left out).
 *
 * A `cancelled` state is checked on the first two points, then on its secret alone: SHA-256 of it
 * must be the `revokeHash` of the invitation this device accepted (`BAD_REVOKE`), the same proof a
 * REVOKE gives. gero-sync holds no such secret, so it cannot cancel a setup on the initiator's behalf.
 */
export async function openSetupState(bytes: Uint8Array, expect: SetupStateExpectation): Promise<InviteResult<SetupStateMessage | SetupCancelMessage>> {
  const decoded = decodeSetupState(bytes);
  if (decoded.ok === false) return decoded;
  return attemptAsync(async () => {
    const state = decoded.value;
    const { setupId, seq, status } = state;
    if (!sameBytes(setupId, expect.setupId)) refuse('WRONG_SETUP');
    if (expect.appliedSeq !== undefined && seq <= expect.appliedSeq) refuse('STALE_SEQ');
    if (state.status === 'cancelled') {
      if (!expect.revokeHash || !sameBytes(sha256(state.secret), expect.revokeHash)) refuse('BAD_REVOKE');
      return state;
    }
    // An owner checks its own keys, a keyless device its role: exactly one of them.
    if (!expect.keyless === !expect.ownKeys) return refuse('BAD_FIELD', 'expectation');
    const { manifest } = state;
    if (manifest.network !== vaultNetworkOf(expect.network)) refuse('WRONG_NETWORK');
    if (manifest.version !== 1 || manifest.prevManifestHash !== undefined) refuse('BAD_MANIFEST', 'version');
    const roles = manifest.roles;
    // Owners, and in the final manifest the viewers and proposers who joined (GV-153).
    const keylessEntries = roles.viewers.length + (roles.proposers?.length ?? 0);
    const takesKeyless = expect.keyless !== undefined || expect.allowKeyless === true;
    if (roles.backupHolders.length || roles.guardians.length || roles.delegates.length || roles.external.length
      || (keylessEntries > 0 && (status === 'bindings' || !takesKeyless))) {
      refuse('BAD_MANIFEST', 'roles');
    }
    if (state.proposers?.length && !expect.allowKeyless) refuse('BAD_FIELD', 'proposers');
    const template = manifestTemplate(manifest);
    if (template.kind !== 'standard' || template.threshold !== expect.threshold) refuse('BAD_MANIFEST', 'template');
    if (roles.owners.length !== expect.owners) refuse('BAD_MANIFEST', 'owners');
    // Two owners know every key at ACCEPT, so they need no bindings round, unless there are
    // proposers to admit (an owner) or a keyless device must sign its binding.
    if (status === 'bindings' && expect.owners < 3 && !expect.keyless && !state.proposers?.length) refuse('BAD_FIELD', 'status');

    const keysOf = (payment: string, stake: string): InviteVaultKeys => ({ payment: hexToBytes(payment) as Uint8Array, stake: hexToBytes(stake) as Uint8Array });
    const entryOf = (keys: InviteVaultKeys) => roles.owners.find(e => e.vaultKeys.payment === bytesToHex(keys.payment) && e.vaultKeys.stake === bytesToHex(keys.stake));
    const own = expect.ownKeys ? entryOf(expect.ownKeys) : undefined;
    if (!expect.keyless && !own) return refuse('BAD_MANIFEST', 'own');
    const inviter = entryOf(expect.inviterKeys);
    if (!inviter) return refuse('BAD_MANIFEST', 'inviter');
    // Every state carries the inviter's own binding (9.4), attested by the inviter's vault payment
    // key and checked below: without it a state is anybody's, and could stall this device with a
    // high `seq` or ask a keyless device to sign for a vault the inviter never set up.
    if (inviter.devices.length === 0) refuse('BAD_MANIFEST', 'inviter-unbound');

    // The scripts and the vault id, from the owners' keys alone: nothing of the sender's is taken.
    let built;
    try {
      built = await inviteVault(expect.network, expect.threshold, roles.owners.map(e => keysOf(e.vaultKeys.payment, e.vaultKeys.stake)));
    } catch {
      return refuse('BAD_MANIFEST', 'scripts');
    }
    if (built.scripts.payment.cbor !== manifest.paymentScript || built.scripts.stake.cbor !== manifest.stakeScript || built.vaultId !== manifest.vaultId) {
      refuse('BAD_MANIFEST', 'scripts');
    }

    for (const entry of roles.owners) {
      for (const binding of entry.devices) {
        const bound = await checkOwnerBinding(binding, { vaultId: built.vaultId, network: manifest.network, vaultKeys: keysOf(entry.vaultKeys.payment, entry.vaultKeys.stake) });
        if (bound.ok === false) refuse(bound.code, bound.field);
      }
    }
    // Viewers and proposers (GV-153): each binding signed by its device, each admission by an owner
    // device this manifest binds. That a proposer has owners of `threshold` distinct owners is the
    // manifest's own rule (`decodeManifest`).
    const ownerDevice = new Map(roles.owners.flatMap(e => e.devices.map(d => [d.deviceId, d.ed25519Pub] as const)));
    const admittedBy = async (binding: OwnerDeviceBinding, admission: { deviceId: string; signature: string } | undefined, digest: string): Promise<boolean> => {
      const key = admission ? ownerDevice.get(admission.deviceId) : undefined;
      return key !== undefined && verifyEd25519(hexToBytes(key) as Uint8Array, hexToBytes(admission?.signature ?? '') ?? new Uint8Array(), hexToBytes(digest) as Uint8Array);
    };
    // A viewer is admitted by the inviter's device (section 12.5).
    const inviterDevices = new Set(inviter.devices.map(d => d.deviceId));
    for (const binding of roles.viewers.flatMap(e => e.devices)) {
      if (!(await verifyDeviceSignature(binding))) refuse('BAD_BINDING', 'viewer.deviceSig');
      if (!inviterDevices.has(binding.admittedBy?.deviceId ?? '')) refuse('BAD_BINDING', 'viewer.admittedBy');
      if (!(await admittedBy(binding, binding.admittedBy, viewerAdmissionDigest(binding)))) refuse('BAD_BINDING', 'viewer.admittedBy');
    }
    for (const binding of (roles.proposers ?? []).flatMap(e => e.devices)) {
      if (!(await verifyDeviceSignature(binding))) refuse('BAD_BINDING', 'proposer.deviceSig');
      for (const admission of binding.admissions ?? []) {
        if (!(await admittedBy(binding, admission, proposerAdmissionDigest(binding)))) refuse('BAD_BINDING', 'proposer.admissions');
      }
    }
    if (status === 'final') {
      if (roles.owners.some(e => e.devices.length === 0)) refuse('BAD_MANIFEST', 'unbound');
      const ed = bytesToHex(expect.ownDevice.ed25519Pub);
      const x = bytesToHex(expect.ownDevice.x25519Pub);
      const mine = (d: OwnerDeviceBinding) => d.ed25519Pub === ed && d.x25519Pub === x;
      if (expect.keyless) {
        // Left out of the manifest (it did not sign in time, or a proposer was not admitted): no vault for this device.
        const slot = expect.keyless.role === 'viewer' ? roles.viewers : roles.proposers ?? [];
        if (!slot.some(e => e.devices.some(d => mine(d) && d.role === expect.keyless?.role))) refuse('BAD_MANIFEST', 'own-device');
      } else if (!own?.devices.some(mine)) {
        refuse('BAD_MANIFEST', 'own-device');
      }
    }
    return decoded.value;
  });
}
