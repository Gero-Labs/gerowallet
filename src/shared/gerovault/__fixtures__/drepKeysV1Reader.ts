/**
 * The DRep key announcement reader as it shipped before v 2 (GV-93; `drepKeys.ts` at 06fb1504),
 * frozen: what an extension build from before GV-109 does with an announcement. Tests only, so the
 * newer form can be shown to be refused cleanly by it (MALFORMED, never accepted, never a throw).
 * Do not update it with `drepKeys.ts`.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { verifyAttestation, verifyEd25519, type OwnerAttestation } from '../attestation';
import { bytesToHex, hexToBytes, readCbor, type CborItem } from '../cbor';
import { encodeCanonicalCbor, type CborWritable } from '../canonicalCbor';
import { WIRE_NETWORK } from '../manifest';
import type { VaultNetwork } from '../types';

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

export interface DRepKeyAnnouncement extends DRepKeyBody {
  readonly attestation: OwnerAttestation;
  /** 64 bytes, lowercase hex. */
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

function bodyWritable(body: DRepKeyBody): Map<string, CborWritable> {
  return new Map<string, CborWritable>([
    ['v', 1],
    ['network', WIRE_NETWORK[body.network]],
    ['vaultId', must(body.vaultId, 32)],
    ['credential', must(body.credential, 28)],
    ['drepKey', must(body.drepKey, 32)],
  ]);
}

/** The 32-byte digest both signatures are over, lowercase hex. */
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
  const map = bodyWritable(announcement);
  const proof = hexToBytes(announcement.attestation.proof);
  if (!proof || proof.length === 0) throw new TypeError('Expected a proof');
  map.set('attestation', new Map<string, CborWritable>([['method', announcement.attestation.method], ['proof', proof]]));
  map.set('possession', must(announcement.possession, 64));
  return bytesToHex(encodeCanonicalCbor(map));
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
  if (uintOf(f['v']) !== 1) throw new TypeError('version');
  const wire = f['network'].value.type === 'text' ? f['network'].value.value : '';
  const network = NETWORK_OF[wire];
  if (!network) throw new TypeError('network');
  const a = fields(f['attestation'], ['method', 'proof']);
  const announcement: DRepKeyAnnouncement = {
    network,
    vaultId: bytesOf(f['vaultId'], 32),
    credential: bytesOf(f['credential'], 28),
    drepKey: bytesOf(f['drepKey'], 32),
    attestation: { method: uintOf(a['method']), proof: bytesOf(a['proof']) },
    possession: bytesOf(f['possession'], 64),
  };
  if (encodeDRepKeyAnnouncement(announcement) !== bytesToHex(bytes)) throw new TypeError('not canonical');
  return announcement;
}

/**
 * Checks an announcement for one vault: its vault and network, an owner's credential, the owner's
 * attestation over the digest and the DRep key's own signature over it. Never throws.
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
  const held = await verifyEd25519(must(announcement.drepKey, 32), must(announcement.possession, 64), must(digest, 32));
  if (!held) return { ok: false, code: 'BAD_POSSESSION' };
  return { ok: true, announcement };
}
