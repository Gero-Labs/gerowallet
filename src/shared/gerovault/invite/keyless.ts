/**
 * Viewers and proposers in an invitation setup (GV-153 #1928, `PROTOCOL.md` section 12): devices
 * that join a vault at setup and hold no vault key.
 *
 *   KEYLESS ACCEPT   { body: { v, kind: "accept-keyless", network, setupId, invite, role, label,
 *                      device, acceptedAt }, deviceSig, mac }                 joiner -> initiator
 *   KEYLESS BINDING  { v, kind: "binding-keyless", setupId, seq, deviceId, deviceSig }
 *                                                                              joiner -> initiator
 *   proposer admissions, in a cosigner's BINDING (`setupState.ts`)             cosigner -> initiator
 *
 * A keyless device has no vault payment key, so it signs with its vault device key (the key its
 * manifest binding names). It joins by QR or link only: the ACCEPT always carries the link's MAC.
 * Its binding body is fixed by what it accepted with (`keylessBody`): the vault id, the role, its
 * two device keys and its label. So the initiator and every cosigner compute it themselves, and the
 * device itself only signs it (`deviceSig`), once the vault id is known (a `bindings` state).
 *
 * Pure: no clock, no randomness, no storage. Decoders never throw for untrusted input.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { isUsableEd25519Key, verifyEd25519 } from '../attestation';
import { CborValue } from '../cbor';
import { CborWritable, CborWritableMap, encodeCanonicalCbor } from '../canonicalCbor';
import { writeLabel } from '../labels';
import {
  bindingDeviceDigest,
  deviceBinding,
  deviceIdOf,
  proposerAdmissionDigest,
  viewerAdmissionDigest,
  type DeviceBindingBody,
  type ViewerAdmission,
} from '../manifest';
import {
  ACCEPT_KEYLESS_DIGEST_TAG,
  CLOCK_SKEW_S,
  INVITE_VERSION,
  InviteNetwork,
  KEY_BYTES,
  KEYLESS_ROLES,
  KeylessInviteRole,
  MAX_PLAINTEXT_BYTES,
  MAX_SETUP_SEQ,
  PAYLOAD_KIND,
  SETUP_ID_BYTES,
} from './constants';
import { InviteDevice } from './bindings';
import { acceptMac } from './payloads';
import {
  Fields,
  InviteResult,
  ascii,
  attempt,
  attemptAsync,
  bytesToHex,
  concatBytes,
  decodeStrict,
  expectHeader,
  hexToBytes,
  refuse,
  requireCanonical,
  sameBytes,
} from './codec';

const SIGNATURE_BYTES = 64;
const DEVICE_ID_BYTES = 16;

export interface KeylessAcceptBody {
  readonly network: InviteNetwork;
  readonly setupId: Uint8Array;
  /** The digest of the INVITE body accepted (32 bytes): an invitation with this very `role`. */
  readonly invite: Uint8Array;
  readonly role: KeylessInviteRole;
  /** How the joiner names its device; it becomes the binding's label. */
  readonly label: string;
  /** The joining device: its vault device key (it signs this ACCEPT) and its invite key. */
  readonly device: InviteDevice;
  readonly acceptedAt: number;
}

export interface SignedKeylessAccept {
  readonly body: KeylessAcceptBody;
  /** Ed25519 by `body.device.ed25519Pub` over the digest's 32 bytes. */
  readonly deviceSig: Uint8Array;
  /** HMAC-SHA256 under the link's MAC key (`acceptMac`): a keyless device joins by QR or link only. */
  readonly mac: Uint8Array;
  /** `blake2b-256("gero-vault-invite/v1|ACCEPT-KEYLESS|" || canonical CBOR of body)`, lowercase hex. */
  readonly digest: string;
}

export interface KeylessBindingMessage {
  readonly setupId: Uint8Array;
  /** The `seq` of the `bindings` state it answers. */
  readonly seq: number;
  /** The device's id (16 bytes, lowercase hex): which keyless joiner this is. */
  readonly deviceId: string;
  /** 64 bytes, lowercase hex: by the device's key over `bindingDeviceDigest(keylessBody(...))`. */
  readonly deviceSig: string;
}

/** A keyless joiner as an initiator or a cosigner knows it: from its checked ACCEPT. */
export interface KeylessJoiner {
  readonly role: KeylessInviteRole;
  readonly label: string;
  readonly device: InviteDevice;
}

const taggedDigest = (tag: string, bytes: Uint8Array) => bytesToHex(blake2b(concatBytes(ascii(tag), bytes), { dkLen: 32 }));

type LabelRule = (label: string) => string;
const asRead: LabelRule = label => label;

function checked<T>(bytes: Uint8Array, decode: (b: Uint8Array) => InviteResult<T>): Uint8Array {
  const back = decode(bytes);
  if (back.ok === false) throw new TypeError(`Keyless payload refused by its own reader: ${back.code}${back.field ? ` (${back.field})` : ''}`);
  return bytes;
}

// ---------------------------------------------------------------------------------------------
// The keyless binding body

/**
 * The binding body of a keyless joiner for a vault: its role, its two device keys, its label and
 * the vault id, binding version 1. Every party computes the same body from the ACCEPT and the vault
 * id, so nobody has to send it. Throws `GeroVaultError('INVALID_DEVICE_BINDING')`.
 */
export function keylessBody(vaultId: string, joiner: KeylessJoiner): DeviceBindingBody {
  return deviceBinding({
    vaultId,
    role: joiner.role,
    ed25519Pub: bytesToHex(joiner.device.ed25519Pub),
    x25519Pub: bytesToHex(joiner.device.x25519Pub),
    label: joiner.label,
  });
}

/** What a keyless device signs once it knows the vault id: `bindingDeviceDigest` of its body, 32 bytes. */
export function keylessBindingSubject(vaultId: string, joiner: KeylessJoiner): Uint8Array {
  return hexToBytes(bindingDeviceDigest(keylessBody(vaultId, joiner))) as Uint8Array;
}

/** What an owner device signs to admit a keyless joiner: the viewer or the proposer admission digest of its body, 32 bytes. */
export function keylessAdmissionSubject(vaultId: string, joiner: KeylessJoiner): Uint8Array {
  const body = keylessBody(vaultId, joiner);
  return hexToBytes(joiner.role === 'viewer' ? viewerAdmissionDigest(body) : proposerAdmissionDigest(body)) as Uint8Array;
}

/** Whether `signature` (64 bytes, hex) is `ed25519Pub`'s over the admission digest of the joiner's body. Never throws. */
export async function verifyKeylessAdmission(vaultId: string, joiner: KeylessJoiner, admission: ViewerAdmission, admitter: { readonly ed25519Pub: string }): Promise<boolean> {
  try {
    if (deviceIdOf(admitter.ed25519Pub) !== admission.deviceId) return false;
    const signature = hexToBytes(admission.signature);
    const key = hexToBytes(admitter.ed25519Pub);
    if (!signature || !key) return false;
    return await verifyEd25519(key, signature, keylessAdmissionSubject(vaultId, joiner));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// KEYLESS ACCEPT

function bodyValue(body: KeylessAcceptBody, label: LabelRule = writeLabel): CborWritableMap {
  return {
    v: INVITE_VERSION,
    kind: PAYLOAD_KIND.ACCEPT_KEYLESS,
    network: body.network,
    setupId: body.setupId,
    invite: body.invite,
    role: body.role,
    label: label(body.label),
    device: { ed25519Pub: body.device.ed25519Pub, x25519Pub: body.device.x25519Pub },
    acceptedAt: body.acceptedAt,
  };
}

/**
 * A label that becomes a binding's label (GV-153): it must already be what the write rule makes of
 * it (`writeLabel`), as an honest writer sends it. A label only the read rule takes would make the
 * binding body unbuildable for everyone (`keylessBody` throws), and stall the setup it joined.
 */
export function writtenLabel(f: Fields, key: string, name: string): string {
  const label = f.label(key);
  let written: string;
  try {
    written = writeLabel(label);
  } catch {
    return refuse('BAD_FIELD', name);
  }
  if (written !== label) refuse('BAD_FIELD', name);
  return label;
}

function readBody(value: CborValue): KeylessAcceptBody {
  const f = new Fields(value, ['v', 'kind', 'network', 'setupId', 'invite', 'role', 'label', 'device', 'acceptedAt'], [], 'body');
  expectHeader(f, PAYLOAD_KIND.ACCEPT_KEYLESS);
  const role = f.text('role');
  if (!(KEYLESS_ROLES as readonly string[]).includes(role)) refuse('BAD_FIELD', 'body.role');
  const d = f.record('device', ['ed25519Pub', 'x25519Pub']);
  const ed25519Pub = d.bytes('ed25519Pub', KEY_BYTES);
  if (!isUsableEd25519Key(bytesToHex(ed25519Pub))) refuse('BAD_KEY', 'body.device.ed25519Pub');
  const x25519Pub = d.x25519('x25519Pub');
  if (sameBytes(ed25519Pub, x25519Pub)) refuse('BAD_KEY', 'body.device');
  return {
    network: f.network('network'),
    setupId: f.bytes('setupId', SETUP_ID_BYTES),
    invite: f.bytes('invite', 32),
    role: role as KeylessInviteRole,
    label: writtenLabel(f, 'label', 'body.label'),
    device: { ed25519Pub, x25519Pub },
    acceptedAt: f.uint('acceptedAt'),
  };
}

/** The canonical CBOR of a keyless ACCEPT body (what is hashed). Throws for a body the reader would refuse. */
export function encodeKeylessAcceptBody(body: KeylessAcceptBody): Uint8Array {
  return checked(encodeCanonicalCbor(bodyValue(body)), b => attempt(() => readBody(decodeStrict(b, MAX_PLAINTEXT_BYTES.ACCEPT).value)));
}

/** `blake2b-256("gero-vault-invite/v1|ACCEPT-KEYLESS|" || canonical CBOR of body)`, lowercase hex: what `deviceSig` and the MAC cover. */
export function keylessAcceptDigest(body: KeylessAcceptBody): string {
  return taggedDigest(ACCEPT_KEYLESS_DIGEST_TAG, encodeKeylessAcceptBody(body));
}

/** The signed keyless ACCEPT: `{ body, deviceSig, mac }`, canonical CBOR, sealed as KIND `ACCEPT`. */
export function encodeSignedKeylessAccept(body: KeylessAcceptBody, deviceSig: Uint8Array, mac: Uint8Array): Uint8Array {
  return checked(encodeCanonicalCbor({ body: bodyValue(body), deviceSig, mac }), decodeSignedKeylessAccept);
}

/** Structure of a keyless ACCEPT (no signature, MAC or time check). */
export function decodeSignedKeylessAccept(bytes: Uint8Array): InviteResult<SignedKeylessAccept> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES.ACCEPT).value, ['body', 'deviceSig', 'mac'], [], 'accept');
    const body = readBody(f.raw('body'));
    const deviceSig = f.bytes('deviceSig', SIGNATURE_BYTES);
    const mac = f.bytes('mac', 32);
    const value = bodyValue(body, asRead);
    requireCanonical(bytes, { body: value, deviceSig, mac } as Record<string, CborWritable>);
    return { body, deviceSig, mac, digest: taggedDigest(ACCEPT_KEYLESS_DIGEST_TAG, encodeCanonicalCbor(value)) };
  });
}

/**
 * A keyless ACCEPT the initiator may use (section 12.2): canonical, for this setup, network and
 * invitation, in the role that invitation named, accepted before it expired and not dated ahead of
 * `now`, with the MAC of the link it came through, and signed by the device key it names.
 */
export async function openSignedKeylessAccept(
  bytes: Uint8Array,
  now: number,
  expect: {
    readonly setupId: Uint8Array;
    readonly network: InviteNetwork;
    readonly inviteDigest: string;
    readonly inviteExpiresAt: number;
    readonly role: KeylessInviteRole;
    readonly macKey: Uint8Array;
  },
): Promise<InviteResult<SignedKeylessAccept>> {
  const decoded = decodeSignedKeylessAccept(bytes);
  if (decoded.ok === false) return decoded;
  return attemptAsync(async () => {
    const { body, deviceSig, mac, digest } = decoded.value;
    if (!sameBytes(body.setupId, expect.setupId)) refuse('WRONG_SETUP');
    if (body.network !== expect.network) refuse('WRONG_NETWORK');
    if (bytesToHex(body.invite) !== expect.inviteDigest) refuse('WRONG_INVITE');
    if (body.role !== expect.role) refuse('BAD_FIELD', 'body.role');
    if (body.acceptedAt > now + CLOCK_SKEW_S) refuse('NOT_YET_VALID');
    if (body.acceptedAt >= expect.inviteExpiresAt) refuse('EXPIRED');
    if (!sameBytes(mac, acceptMac(expect.macKey, digest))) refuse('BAD_MAC');
    if (!(await verifyEd25519(body.device.ed25519Pub, deviceSig, hexToBytes(digest) as Uint8Array))) refuse('BAD_SIGNATURE', 'deviceSig');
    return decoded.value;
  });
}

// ---------------------------------------------------------------------------------------------
// KEYLESS BINDING

/** The canonical CBOR of a keyless BINDING, sealed as KIND `BINDING`. */
export function encodeKeylessBindingMessage(message: KeylessBindingMessage): Uint8Array {
  const deviceId = hexToBytes(message.deviceId);
  const deviceSig = hexToBytes(message.deviceSig);
  if (deviceId?.length !== DEVICE_ID_BYTES || deviceSig?.length !== SIGNATURE_BYTES) throw new TypeError('A device id is 16 bytes and a device signature 64');
  return checked(
    encodeCanonicalCbor({ v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING_KEYLESS, setupId: message.setupId, seq: message.seq, deviceId, deviceSig }),
    decodeKeylessBindingMessage,
  );
}

/** Structure of a keyless BINDING (no signature check). */
export function decodeKeylessBindingMessage(bytes: Uint8Array): InviteResult<KeylessBindingMessage> {
  return attempt(() => {
    const f = new Fields(decodeStrict(bytes, MAX_PLAINTEXT_BYTES.BINDING).value, ['v', 'kind', 'setupId', 'seq', 'deviceId', 'deviceSig'], [], 'binding');
    expectHeader(f, PAYLOAD_KIND.BINDING_KEYLESS);
    const setupId = f.bytes('setupId', SETUP_ID_BYTES);
    const seq = f.uint('seq', MAX_SETUP_SEQ);
    if (seq < 1) refuse('BAD_FIELD', 'seq');
    const deviceId = f.bytes('deviceId', DEVICE_ID_BYTES);
    const deviceSig = f.bytes('deviceSig', SIGNATURE_BYTES);
    requireCanonical(bytes, { v: INVITE_VERSION, kind: PAYLOAD_KIND.BINDING_KEYLESS, setupId, seq, deviceId, deviceSig });
    return { setupId, seq, deviceId: bytesToHex(deviceId), deviceSig: bytesToHex(deviceSig) };
  });
}

/**
 * A keyless BINDING the initiator may put in the manifest (section 12.4): for this setup, answering
 * a state it sent (`1 <= seq <= sentSeq`), from a keyless joiner of the setup (`joinerOf` by device
 * id, else `BAD_BINDING`), whose device key signed the body computed here for the vault id.
 */
export async function openKeylessBindingMessage(
  bytes: Uint8Array,
  expect: {
    readonly setupId: Uint8Array;
    readonly vaultId: string;
    readonly sentSeq: number;
    joinerOf(deviceId: string): KeylessJoiner | undefined;
  },
): Promise<InviteResult<KeylessBindingMessage & { readonly joiner: KeylessJoiner }>> {
  const decoded = decodeKeylessBindingMessage(bytes);
  if (decoded.ok === false) return decoded;
  return attemptAsync(async () => {
    const { setupId, seq, deviceId, deviceSig } = decoded.value;
    if (!sameBytes(setupId, expect.setupId)) refuse('WRONG_SETUP');
    if (seq > expect.sentSeq) refuse('BAD_FIELD', 'seq');
    const joiner = expect.joinerOf(deviceId);
    if (!joiner || deviceIdOf(bytesToHex(joiner.device.ed25519Pub)) !== deviceId) return refuse('BAD_BINDING', 'device');
    let subject: Uint8Array;
    try {
      subject = keylessBindingSubject(expect.vaultId, joiner);
    } catch {
      return refuse('BAD_BINDING', 'body');
    }
    if (!(await verifyEd25519(joiner.device.ed25519Pub, hexToBytes(deviceSig) as Uint8Array, subject))) refuse('BAD_BINDING', 'deviceSig');
    return { ...decoded.value, joiner };
  });
}
