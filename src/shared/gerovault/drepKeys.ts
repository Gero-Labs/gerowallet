/**
 * DRep key announcements (GV-93, slice 2): how an owner tells the others which key is theirs for
 * the vault's DRep script (`drep.ts`). Phase 1 manifests carry payment and stake keys only, so the
 * DRep keys are exchanged on top of an existing vault: its addresses and id never change.
 *
 *   DRepKeyAnnouncement {
 *     v           1 | 2, the form of `possession`
 *     network     "cardano-mainnet" | "cardano-preprod" | "cardano-preview"
 *     vaultId     bytes 32
 *     credential  bytes 28, the owner's vault payment credential
 *     drepKey     bytes 32, the owner's role-3 public key at m/1854'/1815'/0'/3/i
 *     attestation { method: uint, proof: bytes }, the owner's vault payment key attesting the digest
 *     possession  v 1: bytes 64, Ed25519 by `drepKey` over the digest (software wallets)
 *                 v 2: bytes, a CIP-8 signature by `drepKey` over the digest in the stored form of
 *                      `attestation.ts` (`[ COSE_Sign1, COSE_Key ]`), its protected header exactly
 *                      `{ 1: -8, "address": blake2b-224(drepKey) }` and its payload the digest, not
 *                      hashed (`verifyKeyPossession`): what a Ledger can sign (GV-109)
 *   }
 *   digest = blake2b-256("gero-vault/v1|drep-key|" || canonical CBOR of the claim:
 *            { v: 1, network, vaultId, credential, drepKey })
 *
 * The digest is the claim's, the same for both forms (its `v` stays 1): a device signs the very
 * digest the software key signs raw. The outer `v` says how `possession` is read, so a reader from
 * before v 2 refuses a v 2 announcement as malformed instead of misreading it.
 *
 * The attestation says the owner names this key; the possession signature says the key is held by
 * whoever named it, so an owner cannot name a key that is someone else's. Canonical CBOR is both
 * what is signed and what travels; a reader re-encodes and requires the same bytes.
 *
 * Which signers make which form: software and PassKey wallets v 1; a Ledger (Cardano app 8.0.4 or
 * later, which signs messages with a CIP-1854 DRep key) v 2. A Trezor signs no DRep certificate or
 * vote, so it shares no DRep key; a Keystone signs no CIP-8 message at a 1854' path.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { MAX_ATTESTATION_BYTES, verifyAttestation, verifyEd25519, verifyKeyPossession, type OwnerAttestation } from './attestation';
import { bytesToHex, hexToBytes, readCbor, type CborItem } from './cbor';
import { encodeCanonicalCbor, type CborWritable } from './canonicalCbor';
import { WIRE_NETWORK } from './manifest';
import type { VaultNetwork } from './types';

export const DREP_KEY_TAG = 'gero-vault/v1|drep-key|';
/** The text form's prefix, for copy and paste. */
export const DREP_KEY_TEXT_PREFIX = 'gerovault-drep-key:';
export const MAX_DREP_KEY_ANNOUNCEMENT_BYTES = 4096;

export interface DRepKeyBody {
  readonly network: VaultNetwork;
  /** Lowercase hex. */
  readonly vaultId: string;
  readonly credential: string;
  readonly drepKey: string;
}

/** How `possession` is read: 1 a raw Ed25519 signature, 2 a CIP-8 signature (a Ledger's). */
export type DRepKeyVersion = 1 | 2;
export const DREP_KEY_VERSION = Object.freeze({ RAW: 1, CIP8: 2 } as const);

export interface DRepKeyAnnouncement extends DRepKeyBody {
  /** Absent when written: 1. Always present when read. */
  readonly v?: DRepKeyVersion;
  readonly attestation: OwnerAttestation;
  /** v 1: 64 bytes; v 2: the stored CIP-8 proof. Lowercase hex. */
  readonly possession: string;
}

export type DRepKeyRefusal = 'MALFORMED' | 'WRONG_VAULT' | 'WRONG_NETWORK' | 'NOT_AN_OWNER' | 'BAD_ATTESTATION' | 'BAD_POSSESSION';
export type DRepKeyCheck = { readonly ok: true; readonly announcement: DRepKeyAnnouncement } | { readonly ok: false; readonly code: DRepKeyRefusal };

const BODY_KEYS = ['v', 'network', 'vaultId', 'credential', 'drepKey'] as const;
const ALL_KEYS = [...BODY_KEYS, 'attestation', 'possession'] as const;
const NETWORK_OF: Readonly<Record<string, VaultNetwork>> = Object.fromEntries(Object.entries(WIRE_NETWORK).map(([n, wire]) => [wire, n as VaultNetwork]));

function must(hex: string, length: number): Uint8Array {
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length !== length) throw new TypeError('Expected bytes');
  return bytes;
}

function bodyWritable(body: DRepKeyBody, v: DRepKeyVersion = 1): Map<string, CborWritable> {
  return new Map<string, CborWritable>([
    ['v', v],
    ['network', WIRE_NETWORK[body.network]],
    ['vaultId', must(body.vaultId, 32)],
    ['credential', must(body.credential, 28)],
    ['drepKey', must(body.drepKey, 32)],
  ]);
}

/** The 32-byte digest both signatures are over, lowercase hex: the claim's, the same for every `v`. */
export function drepKeyDigest(body: DRepKeyBody): string {
  const bytes = encodeCanonicalCbor(bodyWritable(body));
  const tag = new TextEncoder().encode(DREP_KEY_TAG);
  const input = new Uint8Array(tag.length + bytes.length);
  input.set(tag);
  input.set(bytes, tag.length);
  return bytesToHex(blake2b(input, { dkLen: 32 }));
}

/** The announcement's canonical CBOR, lowercase hex. */
export function encodeDRepKeyAnnouncement(announcement: DRepKeyAnnouncement): string {
  const v = announcement.v ?? 1;
  if (v !== 1 && v !== 2) throw new TypeError('Expected version 1 or 2');
  const map = bodyWritable(announcement, v);
  const proof = hexToBytes(announcement.attestation.proof);
  if (!proof || proof.length === 0) throw new TypeError('Expected a proof');
  map.set('attestation', new Map<string, CborWritable>([['method', announcement.attestation.method], ['proof', proof]]));
  map.set('possession', v === 1 ? must(announcement.possession, 64) : possessionProof(announcement.possession));
  return bytesToHex(encodeCanonicalCbor(map));
}

/** A v 2 possession: the stored CIP-8 proof, bounded as an attestation is. */
function possessionProof(hex: string): Uint8Array {
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length === 0 || bytes.length > MAX_ATTESTATION_BYTES) throw new TypeError('Expected a proof');
  return bytes;
}

function fields(item: CborItem, keys: readonly string[]): Record<string, CborItem> {
  if (item.value.type !== 'map') throw new TypeError('map');
  const out: Record<string, CborItem> = {};
  for (const [k, v] of item.value.value) {
    if (k.value.type !== 'text' || !keys.includes(k.value.value)) throw new TypeError('key');
    out[k.value.value] = v;
  }
  if (Object.keys(out).length !== keys.length) throw new TypeError('keys');
  return out;
}
const bytesOf = (item: CborItem, length?: number): string => {
  if (item.value.type !== 'bytes' || (length !== undefined && item.value.value.length !== length)) throw new TypeError('bytes');
  return bytesToHex(item.value.value);
};
const uintOf = (item: CborItem): number => {
  if (item.value.type !== 'int' || item.value.value < 0n || item.value.value > 0xffffn) throw new TypeError('uint');
  return Number(item.value.value);
};

/** Reads an announcement (hex), strictly: canonical CBOR, exactly its fields. Throws `TypeError`. */
export function decodeDRepKeyAnnouncement(hex: string): DRepKeyAnnouncement {
  const bytes = hexToBytes(hex);
  if (!bytes || bytes.length > MAX_DREP_KEY_ANNOUNCEMENT_BYTES) throw new TypeError('size');
  const f = fields(readCbor(bytes, { maxDepth: 4, maxItems: 32 }), ALL_KEYS);
  const v = uintOf(f['v']);
  if (v !== 1 && v !== 2) throw new TypeError('version');
  const wire = f['network'].value.type === 'text' ? f['network'].value.value : '';
  const network = NETWORK_OF[wire];
  if (!network) throw new TypeError('network');
  const a = fields(f['attestation'], ['method', 'proof']);
  const announcement: DRepKeyAnnouncement = {
    v,
    network,
    vaultId: bytesOf(f['vaultId'], 32),
    credential: bytesOf(f['credential'], 28),
    drepKey: bytesOf(f['drepKey'], 32),
    attestation: { method: uintOf(a['method']), proof: bytesOf(a['proof']) },
    possession: v === 1 ? bytesOf(f['possession'], 64) : bytesToHex(possessionProof(bytesOf(f['possession']))),
  };
  if (encodeDRepKeyAnnouncement(announcement) !== bytesToHex(bytes)) throw new TypeError('not canonical');
  return announcement;
}

/**
 * Checks an announcement for one vault: its vault and network, an owner's credential, the owner's
 * attestation over the digest and the DRep key's own signature over it, in either form. Never throws.
 */
export async function verifyDRepKeyAnnouncement(
  hex: string,
  vault: { readonly vaultId: string; readonly network: VaultNetwork; readonly owners: readonly string[] },
): Promise<DRepKeyCheck> {
  let announcement: DRepKeyAnnouncement;
  try {
    announcement = decodeDRepKeyAnnouncement(hex);
  } catch {
    return { ok: false, code: 'MALFORMED' };
  }
  if (announcement.vaultId !== vault.vaultId) return { ok: false, code: 'WRONG_VAULT' };
  if (announcement.network !== vault.network) return { ok: false, code: 'WRONG_NETWORK' };
  if (!vault.owners.includes(announcement.credential)) return { ok: false, code: 'NOT_AN_OWNER' };
  const digest = drepKeyDigest(announcement);
  const attested = await verifyAttestation(announcement.attestation, announcement.credential, { kind: 'drepKey', digest, network: announcement.network });
  if (!attested.ok) return { ok: false, code: 'BAD_ATTESTATION' };
  const held = announcement.v === 2
    ? await verifyKeyPossession(announcement.possession, announcement.drepKey, digest)
    : await verifyEd25519(must(announcement.drepKey, 32), must(announcement.possession, 64), must(digest, 32));
  if (!held) return { ok: false, code: 'BAD_POSSESSION' };
  return { ok: true, announcement };
}

/** The text an owner copies: the prefix and the announcement in base64url. */
export function drepKeyText(announcementHex: string): string {
  const binary = String.fromCharCode(...(hexToBytes(announcementHex) ?? []));
  return `${DREP_KEY_TEXT_PREFIX}${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** The announcement (hex) in a pasted text, or undefined. */
export function drepKeyFromText(text: string): string | undefined {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!trimmed.startsWith(DREP_KEY_TEXT_PREFIX)) return undefined;
  const body = trimmed.slice(DREP_KEY_TEXT_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || body.length > Math.ceil((MAX_DREP_KEY_ANNOUNCEMENT_BYTES * 4) / 3)) return undefined;
  try {
    const binary = atob(body.replace(/-/g, '+').replace(/_/g, '/'));
    return bytesToHex(Uint8Array.from(binary, c => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}
