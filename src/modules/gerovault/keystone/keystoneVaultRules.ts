/**
 * A vault key held on a Keystone (GV-108, issue 1864): the rules the worker and the pages share.
 *
 * What the Keystone 3 firmware does (keystone3-firmware 4.0.2, read 2026-12-03; the issue has the
 * sources):
 * - It exports `m/1854'/1815'/0'` only for a version 1 key-derivation call; a version 0 call (what
 *   pairing sends) refuses every path without `1852'/1815'`.
 * - It has no CIP-1854 multisig mode. A full sign request signs each extra signer whose master
 *   fingerprint is the device's, at any path, over the exact body bytes (no re-encoding), and shows
 *   the network, every output, the fee, the validity times, certificates, withdrawals, votes and
 *   the metadata. It does not show which paths sign.
 * - Before it checks a full request it reads the account path of the FIRST extra signer, and a path
 *   outside `1852'/1815'` fails the check. So the vault request lists a `1852'` placeholder first,
 *   under a fingerprint that is not the device's: the firmware takes its path for that lookup and
 *   signs only the keys under its own fingerprint (`keystonePlaceholderSigner`).
 * - CIP-8 at a 1854' path is refused (the expected key is derived from the paired 1852' account),
 *   so a Keystone attests with the expired transaction (method 1 of `attestation.ts`), signed as a
 *   full request: the device shows the digest in the transaction's metadata.
 * - A hash-only request shows the hash alone. A vault never uses it.
 *
 * The device signs; the worker decides. Kept free of page-only imports: the background imports it.
 */
import {
  ATTESTATION_METHOD,
  assembleExpiredTx,
  expiredTxAuxiliaryData,
  expiredTxBody,
  type AttestedDigest,
  type OwnerAttestation,
} from '@/shared/gerovault';

/** The largest transaction the firmware parses (`MAX_TRANSACTION_SIZE`, 16 KiB). */
export const KEYSTONE_MAX_TX_BYTES = 16 * 1024;

/**
 * - `KEYSTONE_CANCELLED`: the owner closed the QR sheet; nothing was signed here.
 * - `KEYSTONE_UNREACHABLE`: the page that shows the QR codes went away, or never answered.
 * - `KEYSTONE_WRONG_QR`: the camera read a QR code that is not the answer to this request.
 * - `KEYSTONE_WRONG_DEVICE`: the device's keys are not this wallet's.
 * - `KEYSTONE_BAD_SIGNATURE`: what came back does not verify; nothing was sent.
 * - `KEYSTONE_WRONG_KEY`: the device returned a witness for a key that was not asked; none is kept.
 * - `KEYSTONE_TOO_LARGE`: the transaction is larger than the firmware reads; nothing was asked of it.
 * - `KEYSTONE_NO_FINGERPRINT`: the wallet record has no master fingerprint to address the device.
 * - `KEYSTONE_EXPIRED`: the worker's allowance for this transaction is gone (used, or older than 5 minutes).
 */
export type KeystoneVaultErrorCode =
  | 'KEYSTONE_CANCELLED'
  | 'KEYSTONE_UNREACHABLE'
  | 'KEYSTONE_WRONG_QR'
  | 'KEYSTONE_WRONG_DEVICE'
  | 'KEYSTONE_BAD_SIGNATURE'
  | 'KEYSTONE_WRONG_KEY'
  | 'KEYSTONE_TOO_LARGE'
  | 'KEYSTONE_NO_FINGERPRINT'
  | 'KEYSTONE_EXPIRED';

export const KEYSTONE_VAULT_ERROR_CODES: readonly KeystoneVaultErrorCode[] = Object.freeze([
  'KEYSTONE_CANCELLED',
  'KEYSTONE_UNREACHABLE',
  'KEYSTONE_WRONG_QR',
  'KEYSTONE_WRONG_DEVICE',
  'KEYSTONE_BAD_SIGNATURE',
  'KEYSTONE_WRONG_KEY',
  'KEYSTONE_TOO_LARGE',
  'KEYSTONE_NO_FINGERPRINT',
  'KEYSTONE_EXPIRED',
]);

export function isKeystoneVaultErrorCode(value: unknown): value is KeystoneVaultErrorCode {
  return typeof value === 'string' && (KEYSTONE_VAULT_ERROR_CODES as readonly string[]).includes(value);
}

export class KeystoneVaultError extends Error {
  constructor(readonly code: KeystoneVaultErrorCode, readonly details?: Record<string, unknown>) {
    super(`Keystone vault key: ${code}`);
    this.name = 'KeystoneVaultError';
  }
}

/** Any failure as a `KeystoneVaultError`; anything unknown is `KEYSTONE_UNREACHABLE`. */
export function keystoneVaultFailure(error: unknown): KeystoneVaultError {
  if (error instanceof KeystoneVaultError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  return new KeystoneVaultError(isKeystoneVaultErrorCode(code) ? code : 'KEYSTONE_UNREACHABLE');
}

const XFP = /^[0-9a-f]{8}$/;

/** The wallet record's master fingerprint, lowercase. Throws `KEYSTONE_NO_FINGERPRINT`. */
export function keystoneFingerprint(wallet: { readonly xfp?: unknown } | null | undefined): string {
  const xfp = typeof wallet?.xfp === 'string' ? wallet.xfp.toLowerCase() : '';
  if (!XFP.test(xfp)) throw new KeystoneVaultError('KEYSTONE_NO_FINGERPRINT');
  return xfp;
}

/**
 * The extra signer a vault request lists first: a `1852'` account path, so the firmware's account
 * lookup passes, under the device's fingerprint with every bit flipped, so the firmware never signs
 * for it (it signs only extra signers under its own fingerprint). Its key hash is the vault key's
 * own: the firmware does not read it.
 */
export function keystonePlaceholderSigner(xfp: string, keyHash: string): { readonly keyHash: string; readonly xfp: string; readonly keyPath: string } {
  const own = keystoneFingerprint({ xfp });
  const flipped = (~parseInt(own, 16) >>> 0).toString(16).padStart(8, '0');
  return { keyHash, xfp: flipped, keyPath: "m/1852'/1815'/0'/2/0" };
}

/**
 * The expired transaction a Keystone signs to attest `subject` with the vault payment key whose
 * hash is `credential`, as the full transaction the device parses: `expiredTxBody`, an empty
 * witness set, valid, and the auxiliary data that carries the digest (shown on the device).
 */
export function keystoneAttestationTx(credential: string, subject: AttestedDigest): string {
  return `84${expiredTxBody(credential, subject)}a0f5${expiredTxAuxiliaryData(subject)}`;
}

/** What the page relays for an attestation: the device's one vkey witness over the expired transaction. */
export interface KeystoneSignedTx {
  readonly method: 'expiredTx';
  readonly vkeyHex: string;
  readonly signatureHex: string;
}

const HEX = (length: number) => new RegExp(`^[0-9a-f]{${length}}$`);
const VKEY = HEX(64);
const SIGNATURE = HEX(128);

/** A relayed answer with the right shape, lowercased, or null. */
export function readKeystoneSignedTx(value: unknown): KeystoneSignedTx | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v['method'] !== 'expiredTx') return null;
  const vkeyHex = typeof v['vkeyHex'] === 'string' ? v['vkeyHex'].toLowerCase() : '';
  const signatureHex = typeof v['signatureHex'] === 'string' ? v['signatureHex'].toLowerCase() : '';
  if (!VKEY.test(vkeyHex) || !SIGNATURE.test(signatureHex)) return null;
  return { method: 'expiredTx', vkeyHex, signatureHex };
}

/**
 * The stored expired-transaction attestation from the device's witness. The caller verifies it
 * against the participant's credential (`verifyAttestation`): this does not check the signature.
 */
export function keystoneAttestationOf(answer: KeystoneSignedTx, credential: string, subject: AttestedDigest): OwnerAttestation {
  const read = readKeystoneSignedTx(answer);
  if (!read) throw new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE');
  try {
    return { method: ATTESTATION_METHOD.EXPIRED_TX, proof: assembleExpiredTx(credential, subject, read.vkeyHex, read.signatureHex) };
  } catch {
    throw new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE');
  }
}
