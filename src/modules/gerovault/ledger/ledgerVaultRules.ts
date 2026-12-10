/**
 * A vault key held on a Ledger (GV-105, issue 1861): the rules the worker and the pages share.
 *
 * - The device holds the CIP-1854 account `m/1854'/1815'/0'`; the vault keys at an index are
 *   derived from its public key, as for every other wallet (`keys.ts`).
 * - The vault payment key attests INVITE, ACCEPT and binding digests with the Cardano app's CIP-8
 *   message signing (`signMessage`): the 32-byte digest as the payload, not hashed, shown in hex,
 *   with the key hash as the address field. That is the stored CIP-8 form of `attestation.ts`
 *   with a 28-byte signed address, which `verifyAttestation` reads unchanged.
 * - The device signs; the worker decides. The page only relays the device's answer, and the
 *   worker rebuilds the attestation here and verifies it against the participant's credential.
 *
 * Kept free of page-only imports: the background imports this file.
 */
import { blake2b } from '@noble/hashes/blake2.js';
import { ATTESTATION_METHOD, DREP_ROLE, ROLE, cip8Proof, type AttestedDigest, type OwnerAttestation } from '@/shared/gerovault';
import { encodeCanonicalCbor, type CborWritable } from '@/shared/gerovault/canonicalCbor';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { vaultKeyPath } from '@/shared/gerovault/paths';
import type { KeystoneSignedTx, KeystoneVaultErrorCode } from '@/modules/gerovault/keystone/keystoneVaultRules';
import type { TrezorVaultErrorCode } from '@/modules/gerovault/trezor/trezorVaultRules';

/**
 * The oldest Cardano app that may hold a vault key: 8.0.4 added the DRep role under 1854'
 * (CHANGELOG, "Multisig DRep key support"), and any vault can later act as a DRep, which needs
 * that key's witness. One rule for every vault (decided 2026-12-03).
 */
export const LEDGER_VAULT_MIN_APP = Object.freeze({ major: 8, minor: 0, patch: 4 });
export const LEDGER_VAULT_MIN_APP_LABEL = `${LEDGER_VAULT_MIN_APP.major}.${LEDGER_VAULT_MIN_APP.minor}.${LEDGER_VAULT_MIN_APP.patch}`;

export interface LedgerAppVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

/** Whether the Cardano app at `version` may hold a vault key. Anything unreadable is too old. */
export function ledgerAppMeetsVaultMinimum(version: Partial<LedgerAppVersion> | null | undefined): boolean {
  const parts = [version?.major, version?.minor, version?.patch];
  if (!parts.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0)) return false;
  const [major, minor, patch] = parts as number[];
  const min = LEDGER_VAULT_MIN_APP;
  if (major !== min.major) return major > min.major;
  if (minor !== min.minor) return minor > min.minor;
  return patch >= min.patch;
}

/** The name of the port a vault page opens so the worker can ask its Ledger to attest. */
export const LEDGER_ATTEST_PORT = 'gerovault-ledger-attest';

/**
 * - `LEDGER_REJECTED`: the owner declined on the device.
 * - `LEDGER_UNREACHABLE`: no Ledger, a locked one, a closed picker, a lost connection, or the page
 *   that holds it went away.
 * - `LEDGER_APP_CLOSED`: the Cardano app is not open on the device.
 * - `LEDGER_APP_OUTDATED`: the app is older than `LEDGER_VAULT_MIN_APP` (`details.required`).
 * - `LEDGER_WRONG_DEVICE`: the device's keys are not this wallet's.
 * - `LEDGER_BAD_SIGNATURE`: what came back does not verify; nothing was sent.
 * - `LEDGER_SCRIPT_MISMATCH`: the device computed another script hash than the vault record holds.
 * - `LEDGER_UNSIGNABLE`: a vault transaction the Ledger cannot sign (`isLedgerSignable`), or a digest
 *   the page will not sign with the key named; nothing was asked of it.
 * - `LEDGER_UNSIGNABLE_BUILD`: the same, found while a Ledger owner builds a request: it is not proposed.
 * - `LEDGER_HASH_MISMATCH`: the device computed another transaction id than the request's; no witness is kept.
 * - `LEDGER_WRONG_PATH`: the device returned a witness for a key that was not asked; none is kept.
 * - `LEDGER_EXPIRED`: the worker's allowance for this transaction is gone (used, or older than 5 minutes).
 */
export type LedgerVaultErrorCode =
  | 'LEDGER_REJECTED'
  | 'LEDGER_UNREACHABLE'
  | 'LEDGER_APP_CLOSED'
  | 'LEDGER_APP_OUTDATED'
  | 'LEDGER_WRONG_DEVICE'
  | 'LEDGER_BAD_SIGNATURE'
  | 'LEDGER_SCRIPT_MISMATCH'
  | 'LEDGER_UNSIGNABLE'
  | 'LEDGER_UNSIGNABLE_BUILD'
  | 'LEDGER_HASH_MISMATCH'
  | 'LEDGER_WRONG_PATH'
  | 'LEDGER_EXPIRED';

export const LEDGER_VAULT_ERROR_CODES: readonly LedgerVaultErrorCode[] = Object.freeze([
  'LEDGER_REJECTED',
  'LEDGER_UNREACHABLE',
  'LEDGER_APP_CLOSED',
  'LEDGER_APP_OUTDATED',
  'LEDGER_WRONG_DEVICE',
  'LEDGER_BAD_SIGNATURE',
  'LEDGER_SCRIPT_MISMATCH',
  'LEDGER_UNSIGNABLE',
  'LEDGER_UNSIGNABLE_BUILD',
  'LEDGER_HASH_MISMATCH',
  'LEDGER_WRONG_PATH',
  'LEDGER_EXPIRED',
]);

export function isLedgerVaultErrorCode(value: unknown): value is LedgerVaultErrorCode {
  return typeof value === 'string' && (LEDGER_VAULT_ERROR_CODES as readonly string[]).includes(value);
}

export class LedgerVaultError extends Error {
  constructor(readonly code: LedgerVaultErrorCode, readonly details?: Record<string, unknown>) {
    super(`Ledger vault key: ${code}`);
    this.name = 'LedgerVaultError';
  }
}

export const outdatedApp = (): LedgerVaultError => new LedgerVaultError('LEDGER_APP_OUTDATED', { required: LEDGER_VAULT_MIN_APP_LABEL });

/** The path the device signs an attestation with: the vault payment key, `m/1854'/1815'/0'/0/index`. */
export function ledgerAttestationPath(index: number): number[] {
  return [...vaultKeyPath(ROLE.PAYMENT, index)];
}

/**
 * Which vault key signs a digest on the device: the payment key (every attestation) or the DRep
 * key, `m/1854'/1815'/0'/3/index`, only for the possession proof of a DRep key announcement (GV-109).
 */
export type LedgerDigestSigner = 'payment' | 'drep';

/** The path the device signs a DRep key announcement's possession proof with. */
export function ledgerDRepPossessionPath(index: number): number[] {
  // Checked as a vault index, then role 3 (not a `Role` of `keys.ts`) in place of the payment role.
  const path = [...vaultKeyPath(ROLE.PAYMENT, index)];
  path[3] = DREP_ROLE;
  return path;
}

/** What the device answers to `signMessage`, as ledgerjs returns it. */
export interface LedgerSignedDigest {
  readonly signatureHex: string;
  readonly signingPublicKeyHex: string;
  readonly addressFieldHex: string;
}

const HEX = (length: number) => new RegExp(`^[0-9a-f]{${length}}$`);
const SIGNATURE = HEX(128);
const PUBLIC_KEY = HEX(64);
const KEY_HASH = HEX(56);

/** A device answer with the right shape, lowercased, or null. */
export function readSignedDigest(value: unknown): LedgerSignedDigest | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const [signatureHex, signingPublicKeyHex, addressFieldHex] = [v['signatureHex'], v['signingPublicKeyHex'], v['addressFieldHex']]
    .map(x => (typeof x === 'string' ? x.toLowerCase() : ''));
  if (!SIGNATURE.test(signatureHex) || !PUBLIC_KEY.test(signingPublicKeyHex) || !KEY_HASH.test(addressFieldHex)) return null;
  return { signatureHex, signingPublicKeyHex, addressFieldHex };
}

/**
 * The stored CIP-8 attestation of `subject.digest` from the device's answer. The device signs
 * `["Signature1", protected, h'', payload]` with the protected header `{ 1: -8, "address": <key
 * hash> }`; this rebuilds exactly those bytes. The address field must be the hash of the signing
 * key (`KEY_HASH` mode), else it is refused. The caller verifies the result against the
 * participant's credential (`verifyAttestation`): this does not check the signature.
 */
export function ledgerAttestationOf(answer: LedgerSignedDigest, subject: AttestedDigest): OwnerAttestation {
  const read = readSignedDigest(answer);
  const key = read ? hexToBytes(read.signingPublicKeyHex) : undefined;
  const address = read ? hexToBytes(read.addressFieldHex) : undefined;
  const signature = read ? hexToBytes(read.signatureHex) : undefined;
  const payload = hexToBytes(subject.digest);
  if (!key || !address || !signature || payload?.length !== 32) throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
  if (bytesToHex(blake2b(key, { dkLen: 28 })) !== bytesToHex(address)) throw new LedgerVaultError('LEDGER_BAD_SIGNATURE');
  const protectedBytes = encodeCanonicalCbor(new Map<number | string, CborWritable>([[1, -8], ['address', address]]));
  const sign1 = encodeCanonicalCbor([protectedBytes, new Map<number, CborWritable>(), payload, signature]);
  const coseKey = encodeCanonicalCbor(new Map<number, CborWritable>([[1, 1], [3, -8], [-1, 6], [-2, key]]));
  return { method: ATTESTATION_METHOD.CIP8, proof: cip8Proof(bytesToHex(sign1), bytesToHex(coseKey)) };
}

// ---- the attestation port --------------------------------------------------------------------
// One port for every device a page reaches (a Ledger, a Keystone since GV-108 and a Trezor since
// GV-107): the worker asks, the page answers in its device's own form, and the worker verifies
// (`inviteKeys.ts`).

/** Worker to page. `network` is the attested digest's: a Keystone signs a transaction for it. */
export type LedgerAttesterRequest =
  | { readonly type: 'hello'; readonly attesterId: string }
  | {
    readonly type: 'attest';
    readonly reqId: number;
    readonly index: number;
    readonly kind: AttestedDigest['kind'];
    readonly digest: string;
    readonly network: AttestedDigest['network'];
    /** Absent: the vault payment key. `drep` only with kind `drepKey`, and only a Ledger signs it. */
    readonly signer?: LedgerDigestSigner;
  };

/**
 * Page to worker. `busy` keeps the worker awake while the owner reads the device. A Ledger answers
 * its CIP-8 signature, a Trezor the same CIP-8 form (`trezorVaultRules.ts`), and a Keystone the
 * witness of an expired transaction (`keystoneVaultRules.ts`).
 */
export type LedgerAttesterReply =
  | { readonly type: 'busy'; readonly reqId: number }
  | { readonly type: 'result'; readonly reqId: number; readonly ok: true; readonly signed: LedgerSignedDigest | KeystoneSignedTx }
  | { readonly type: 'result'; readonly reqId: number; readonly ok: false; readonly code: LedgerVaultErrorCode | KeystoneVaultErrorCode | TrezorVaultErrorCode };

/** An attester id: 16 random bytes the worker chose, in hex. */
export const ATTESTER_ID = HEX(32);
