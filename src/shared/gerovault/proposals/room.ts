/**
 * The vault room (`PROTOCOL.md` 3): gero-sync's mailbox for one vault.
 *
 *   roomToken = BLAKE2b-256("gero-vault/v1|room-token|" || manifestHash(first accepted manifest))
 *   roomId    = hex( SHA-256("gero-vault/v1|room-id|" || roomToken)[0:16] )
 *
 * Only a holder of the manifest can compute the token; gero-sync checks the id against it and
 * keeps neither. Pure.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '../cbor';
import { manifestHash, taggedHash, type VaultManifest } from '../manifest';
import { HASH_BYTES, ROOM_ID_BYTES, ROOM_ID_TAG, ROOM_TOKEN_TAG } from './constants';

const utf8 = new TextEncoder();

export interface VaultRoom {
  /** 32 bytes, lowercase hex. Never logged, never shown: it is what lets a device join. */
  readonly roomToken: string;
  /** 16 bytes, lowercase hex. */
  readonly roomId: string;
}

function hex32(value: unknown): Uint8Array | undefined {
  const bytes = typeof value === 'string' && value === value.toLowerCase() ? hexToBytes(value) : undefined;
  return bytes?.length === HASH_BYTES ? bytes : undefined;
}

/** The room id of a room token (hex). Throws `TypeError` for anything but 32 bytes of lowercase hex. */
export function roomIdOfToken(roomToken: string): string {
  const token = hex32(roomToken);
  if (!token) throw new TypeError('A room token is 32 bytes of lowercase hex');
  const tag = utf8.encode(ROOM_ID_TAG);
  const preimage = new Uint8Array(tag.length + token.length);
  preimage.set(tag, 0);
  preimage.set(token, tag.length);
  return bytesToHex(sha256(preimage).subarray(0, ROOM_ID_BYTES));
}

/** The room of a manifest hash (hex): the hash of the FIRST manifest the vault's owners accepted. */
export function roomOfManifestHash(firstManifestHash: string): VaultRoom {
  const hash = hex32(firstManifestHash);
  if (!hash) throw new TypeError('A manifest hash is 32 bytes of lowercase hex');
  const roomToken = taggedHash(ROOM_TOKEN_TAG, hash);
  return Object.freeze({ roomToken, roomId: roomIdOfToken(roomToken) });
}

/**
 * The room of a vault from its first manifest (version 1). Throws `TypeError` for a later
 * revision: its room is the first manifest's, which the caller must have kept.
 */
export function roomOfFirstManifest(manifest: VaultManifest): VaultRoom {
  if (manifest.version !== 1) throw new TypeError('The room is computed from the first manifest (version 1)');
  return roomOfManifestHash(manifestHash(manifest));
}
