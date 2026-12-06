/**
 * The frame envelope (`PROTOCOL.md` 4.0). Every frame a device posts to a vault room is sealed
 * whole, so gero-sync keeps no vault id, manifest hash, device id or recipient list: only what it
 * routes by, which travels beside the frame (the room, the proposal id and the kind).
 *
 *   envelopeKey = BLAKE2b-256("gero-vault/v1|room-envelope|" || manifestHash(first accepted manifest))
 *   Envelope    = { v: 2, n: bstr 24, ct: bstr }        ; canonical CBOR
 *   ct          = XChaCha20-Poly1305(envelopeKey, n, "gero-vault/v1|envelope|" || roomId, Frame)
 *
 * The room token is the same hash under another tag, and gero-sync reads it when a device joins:
 * the token does not give this key. The frame inside is unchanged (4), its signature included.
 * Pure: the nonce comes in from the caller.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { encodeCanonicalCbor } from '../canonicalCbor';
import { hexToBytes } from '../cbor';
import { manifestHash, taggedHash, type VaultManifest } from '../manifest';
import { Fields, InviteRefusal, ascii, concatBytes, decodeStrict, sameBytes } from '../invite/codec';
import {
  HASH_BYTES,
  KEY_BYTES,
  MAX_ENVELOPE_BYTES,
  MAX_FRAME_BYTES,
  PROPOSAL_PROTOCOL,
  ROOM_ID_BYTES,
  SEAL_NONCE_BYTES,
  TAG_BYTES,
  attemptProposal,
  refuseProposal,
  ProposalRefusal,
  type ProposalResult,
} from './constants';

export const ENVELOPE_VERSION = 2;
export const ENVELOPE_KEY_TAG = `${PROPOSAL_PROTOCOL}|room-envelope|`;
export const ENVELOPE_AAD_TAG = `${PROPOSAL_PROTOCOL}|envelope|`;

function keyBytes(envelopeKey: string): Uint8Array {
  const key = typeof envelopeKey === 'string' && envelopeKey === envelopeKey.toLowerCase() ? hexToBytes(envelopeKey) : undefined;
  if (!key || key.length !== KEY_BYTES) throw new TypeError('An envelope key is 32 bytes of lowercase hex');
  return key;
}

function aad(roomId: string): Uint8Array {
  const id = typeof roomId === 'string' && roomId === roomId.toLowerCase() ? hexToBytes(roomId) : undefined;
  if (!id || id.length !== ROOM_ID_BYTES) throw new TypeError('A room id is 16 bytes of lowercase hex');
  return concatBytes(ascii(ENVELOPE_AAD_TAG), id);
}

/** The envelope key of a manifest hash (hex): the hash of the FIRST manifest the owners accepted. */
export function envelopeKeyOfManifestHash(firstManifestHash: string): string {
  const hash = typeof firstManifestHash === 'string' && firstManifestHash === firstManifestHash.toLowerCase() ? hexToBytes(firstManifestHash) : undefined;
  if (!hash || hash.length !== HASH_BYTES) throw new TypeError('A manifest hash is 32 bytes of lowercase hex');
  return taggedHash(ENVELOPE_KEY_TAG, hash);
}

/** The envelope key of a vault from its first manifest (version 1), as its room is. */
export function envelopeKeyOfFirstManifest(manifest: VaultManifest): string {
  if (manifest.version !== 1) throw new TypeError('The envelope key is computed from the first manifest (version 1)');
  return envelopeKeyOfManifestHash(manifestHash(manifest));
}

/** Seals an encoded frame for the room `roomId`. */
export function sealEnvelope(frame: Uint8Array, envelopeKey: string, roomId: string, nonce: Uint8Array): Uint8Array {
  if (!(frame instanceof Uint8Array) || frame.length === 0 || frame.length > MAX_FRAME_BYTES) throw new TypeError(`A frame is 1 to ${MAX_FRAME_BYTES} bytes`);
  if (!(nonce instanceof Uint8Array) || nonce.length !== SEAL_NONCE_BYTES) throw new TypeError('An envelope nonce is 24 bytes');
  const ct = xchacha20poly1305(keyBytes(envelopeKey), nonce, aad(roomId)).encrypt(frame);
  const bytes = encodeCanonicalCbor({ v: ENVELOPE_VERSION, n: nonce, ct });
  if (bytes.length > MAX_ENVELOPE_BYTES) throw new TypeError(`An envelope is at most ${MAX_ENVELOPE_BYTES} bytes`);
  return bytes;
}

/**
 * Opens an envelope posted to room `roomId` and returns the encoded frame inside, still to be read
 * with `decodeFrame`. `BAD_FRAME` (detail `envelope` or the failed field) for anything but one
 * canonically encoded envelope of this version; `DECRYPT_FAILED` (detail `envelope`) when it was not
 * sealed for this room under this vault's key.
 */
export function openEnvelope(bytes: Uint8Array, envelopeKey: string, roomId: string): ProposalResult<Uint8Array> {
  return attemptProposal(() => {
    let n: Uint8Array;
    let ct: Uint8Array;
    try {
      const f = new Fields(decodeStrict(bytes, MAX_ENVELOPE_BYTES).value, ['v', 'n', 'ct'], [], 'envelope');
      if (f.uint('v') !== ENVELOPE_VERSION) refuseProposal('BAD_FRAME', 'envelope_v');
      n = f.bytes('n', SEAL_NONCE_BYTES);
      ct = f.boundedBytes('ct', MAX_FRAME_BYTES + TAG_BYTES);
      if (ct.length <= TAG_BYTES) refuseProposal('BAD_FRAME', 'envelope_ct');
      if (!sameBytes(bytes, encodeCanonicalCbor({ v: ENVELOPE_VERSION, n, ct }))) refuseProposal('BAD_FRAME', 'envelope_not_canonical');
    } catch (e) {
      if (e instanceof ProposalRefusal) throw e;
      if (e instanceof InviteRefusal) return refuseProposal('BAD_FRAME', 'envelope');
      if (e instanceof TypeError) return refuseProposal('BAD_FRAME', 'envelope');
      throw e;
    }
    try {
      return xchacha20poly1305(keyBytes(envelopeKey), n, aad(roomId)).decrypt(ct);
    } catch {
      return refuseProposal('DECRYPT_FAILED', 'envelope');
    }
  });
}
