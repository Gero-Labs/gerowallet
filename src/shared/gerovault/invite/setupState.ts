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
  encodeManifest,
  encodeParticipantBinding,
  manifestTemplate,
} from '../manifest';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes } from '../cbor';
import { InviteDevice, InviteVaultKeys, checkOwnerBinding, inviteVault } from './bindings';
import {
  INVITE_VERSION,
  InviteNetwork,
  KEY_BYTES,
  MAX_PLAINTEXT_BYTES,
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
  return checked(
    encodeCanonicalCbor({ v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING, setupId: message.setupId, seq: message.seq, binding: encodeParticipantBinding(message.binding) }),
    decodeBindingMessage,
  );
}

/** Structure of a BINDING (no signature check). */
export function decodeBindingMessage(bytes: Uint8Array): InviteResult<BindingMessage> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES.BINDING).value, ['v', 'kind', 'setupId', 'seq', 'binding'], [], 'binding');
    expectHeader(f, PAYLOAD_KIND.BINDING);
    const setupId = f.bytes('setupId', SETUP_ID_BYTES);
    const seq = seqOf(f);
    const raw = f.boundedBytes('binding', MAX_BINDING_BYTES);
    const binding = decodeParticipantBinding(raw) ?? refuse('BAD_BINDING', 'encoding');
    requireCanonical(bytes, { v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING, setupId, seq, binding: raw });
    return { setupId, seq, binding };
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

/** The canonical CBOR of a SETUP_STATE. Throws for a manifest that does not encode, or one too large. */
export function encodeSetupState(message: { readonly setupId: Uint8Array; readonly seq: number; readonly status: ManifestStatus; readonly manifest: VaultManifest }): Uint8Array {
  const manifest = hexToBytes(encodeManifest(message.manifest));
  return checked(
    encodeCanonicalCbor({ v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId: message.setupId, seq: message.seq, status: message.status, manifest }),
    decodeSetupState,
  );
}

/** Structure of a SETUP_STATE: the envelope, and a manifest that decodes canonically (no signature check). */
export function decodeSetupState(bytes: Uint8Array): InviteResult<SetupStateMessage | SetupCancelMessage> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES['SETUP-STATE']).value, ['v', 'kind', 'setupId', 'seq', 'status'], ['manifest', 'secret'], 'state');
    expectHeader(f, PAYLOAD_KIND.SETUP_STATE);
    const setupId = f.bytes('setupId', SETUP_ID_BYTES);
    const seq = seqOf(f);
    const status = f.text('status');
    if (!(SETUP_STATUSES as readonly string[]).includes(status)) refuse('BAD_FIELD', 'status');
    if (status === 'cancelled') {
      // A cancel carries the revoke secret and nothing of a vault.
      if (f.has('manifest')) refuse('BAD_FIELD', 'manifest');
      if (!f.has('secret')) refuse('BAD_FIELD', 'secret');
      const secret = f.bytes('secret', KEY_BYTES);
      requireCanonical(bytes, { v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId, seq, status, secret });
      return { setupId, seq, status: 'cancelled' as const, secret };
    }
    if (f.has('secret') || !f.has('manifest')) refuse('BAD_FIELD', f.has('secret') ? 'secret' : 'manifest');
    const raw = f.boundedBytes('manifest', MAX_PLAINTEXT_BYTES['SETUP-STATE']);
    const read = decodeManifest(raw);
    if (read.ok === false) return refuse('BAD_MANIFEST', read.code);
    requireCanonical(bytes, { v: INVITE_VERSION, kind: PAYLOAD_KIND.SETUP_STATE, setupId, seq, status, manifest: raw });
    return { setupId, seq, status: status as ManifestStatus, manifest: read.manifest, manifestCbor: read.cbor };
  });
}

export interface SetupStateExpectation {
  /** The setup this device accepted an invitation of. */
  readonly setupId: Uint8Array;
  readonly network: InviteNetwork;
  /** The terms the invitation named. */
  readonly owners: number;
  readonly threshold: number;
  /** The vault keys this device accepted with. */
  readonly ownKeys: InviteVaultKeys;
  /** The inviter's vault keys, from the checked INVITE. */
  readonly inviterKeys: InviteVaultKeys;
  /** This device's keys: a `final` manifest must hold its binding. */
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
 *   invitation's threshold and owner count and nobody but owners (`WRONG_NETWORK`, `BAD_MANIFEST`);
 * - this device's own keys and the inviter's keys are among the owners (`BAD_MANIFEST`);
 * - the scripts and the vault id are the ones these owners' keys give, computed here
 *   (`BAD_MANIFEST`);
 * - every binding present is its entry's: signed by its device, attested by that entry's vault
 *   payment key, for this vault id (`BAD_BINDING`);
 * - `bindings` only for three or more owners; `final` only when every owner has a binding, this
 *   device's own among them (`BAD_FIELD`, `BAD_MANIFEST`).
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
    const { manifest } = state;
    if (manifest.network !== vaultNetworkOf(expect.network)) refuse('WRONG_NETWORK');
    if (manifest.version !== 1 || manifest.prevManifestHash !== undefined) refuse('BAD_MANIFEST', 'version');
    const roles = manifest.roles;
    if (roles.backupHolders.length || roles.guardians.length || roles.delegates.length || roles.viewers.length || roles.external.length) {
      refuse('BAD_MANIFEST', 'roles');
    }
    const template = manifestTemplate(manifest);
    if (template.kind !== 'standard' || template.threshold !== expect.threshold) refuse('BAD_MANIFEST', 'template');
    if (roles.owners.length !== expect.owners) refuse('BAD_MANIFEST', 'owners');
    if (status === 'bindings' && expect.owners < 3) refuse('BAD_FIELD', 'status');

    const keysOf = (payment: string, stake: string): InviteVaultKeys => ({ payment: hexToBytes(payment) as Uint8Array, stake: hexToBytes(stake) as Uint8Array });
    const entryOf = (keys: InviteVaultKeys) => roles.owners.find(e => e.vaultKeys.payment === bytesToHex(keys.payment) && e.vaultKeys.stake === bytesToHex(keys.stake));
    const own = entryOf(expect.ownKeys);
    if (!own) return refuse('BAD_MANIFEST', 'own');
    if (!entryOf(expect.inviterKeys)) refuse('BAD_MANIFEST', 'inviter');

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
    if (status === 'final') {
      if (roles.owners.some(e => e.devices.length === 0)) refuse('BAD_MANIFEST', 'unbound');
      const ed = bytesToHex(expect.ownDevice.ed25519Pub);
      const x = bytesToHex(expect.ownDevice.x25519Pub);
      if (!own.devices.some(d => d.ed25519Pub === ed && d.x25519Pub === x)) refuse('BAD_MANIFEST', 'own-device');
    }
    return decoded.value;
  });
}
