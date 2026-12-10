/**
 * A vault key held on a Trezor (GV-107, issue 1863): the rules the worker and the pages share.
 *
 * The design is the Ledger's (`ledger/ledgerVaultRules.ts`):
 * - The device holds the CIP-1854 account `m/1854'/1815'/0'`; the vault keys at an index are
 *   derived from its public key, as for every other wallet (`keys.ts`).
 * - The vault payment key attests INVITE, ACCEPT and binding digests with the firmware's CIP-8
 *   message signing (`cardanoSignMessage`, firmware 2.9.1 and later): the 32-byte digest as the
 *   payload, shown in hex, and no address parameters, so the address header is the signing key's
 *   hash. The device signs `["Signature1", {1: -8, "address": <key hash>}, h'', payload]`, the same
 *   bytes as a Ledger in KEY_HASH mode, so the page relays the answer in the Ledger's form and the
 *   worker rebuilds and verifies it with `ledgerAttestationOf` unchanged.
 * - The device signs; the worker decides. The page relays the device's answer, nothing more.
 *
 * What the firmware does, read from trezor-firmware `main` (2026-12-03) and Connect 10.0.1:
 * - multisig mode signs only with 1854' (and minting) keys, and refuses collateral, reference
 *   inputs, outputs given by path, pool registration, and certificates or withdrawals on anything
 *   but a script (`sign_tx/multisig_signer.py`);
 * - it has no DRep certificates, no combined certificates and no votes, proposals, treasury or
 *   donation fields (`messages-cardano.proto`, `sign_tx/signer.py`): a vault transaction that acts as
 *   the vault's DRep can never be signed on a Trezor (`TREZOR_GOVERNANCE`).
 *
 * Kept free of page-only imports: the background imports this file.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { readSignedDigest, type LedgerSignedDigest } from '@/modules/gerovault/ledger/ledgerVaultRules';

/**
 * The oldest firmware that may hold a vault key: 2.9.1 added Cardano message signing (core
 * CHANGELOG, "Cardano: Add support for signing arbitrary messages", 17 September 2025), which every
 * attestation needs, and Connect refuses the call below it. One rule for every vault action.
 */
export const TREZOR_VAULT_MIN_FIRMWARE = Object.freeze({ major: 2, minor: 9, patch: 1 });
export const TREZOR_VAULT_MIN_FIRMWARE_LABEL = `${TREZOR_VAULT_MIN_FIRMWARE.major}.${TREZOR_VAULT_MIN_FIRMWARE.minor}.${TREZOR_VAULT_MIN_FIRMWARE.patch}`;

export interface TrezorFirmwareVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

/** Whether firmware `version` may hold a vault key. Anything unreadable is too old. */
export function trezorFirmwareMeetsVaultMinimum(version: Partial<TrezorFirmwareVersion> | null | undefined): boolean {
  const parts = [version?.major, version?.minor, version?.patch];
  if (!parts.every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0)) return false;
  const [major, minor, patch] = parts as number[];
  const min = TREZOR_VAULT_MIN_FIRMWARE;
  if (major !== min.major) return major > min.major;
  if (minor !== min.minor) return minor > min.minor;
  return patch >= min.patch;
}

/**
 * - `TREZOR_REJECTED`: the owner declined on the device or closed Trezor Suite's window.
 * - `TREZOR_UNREACHABLE`: no Trezor, a locked one, Trezor Suite not answering, or the page that holds it went away.
 * - `TREZOR_NO_CARDANO`: a device without Cardano (Trezor Model One).
 * - `TREZOR_FIRMWARE_OUTDATED`: firmware older than `TREZOR_VAULT_MIN_FIRMWARE` (`details.required`).
 * - `TREZOR_WRONG_DEVICE`: the device's keys are not this wallet's.
 * - `TREZOR_BAD_SIGNATURE`: what came back does not verify; nothing was sent.
 * - `TREZOR_REFUSED`: the device answered and refused the request (a firmware refusal, a wrong
 *   PIN, a parameter Connect would not take); nothing was signed.
 * - `TREZOR_GOVERNANCE`: the transaction acts as the vault's DRep (a DRep certificate or a vote),
 *   which the firmware cannot sign; nothing was asked of the device.
 * - `TREZOR_UNSIGNABLE`: any other vault transaction the Trezor cannot sign (`isTrezorSignable`); nothing was asked of it.
 * - `TREZOR_UNSIGNABLE_BUILD`: the same, found while a Trezor owner builds a request: it is not proposed.
 * - `TREZOR_GOVERNANCE_BUILD`: `TREZOR_GOVERNANCE`, found while a Trezor owner builds a request: it is
 *   not proposed (an owner who signs with something else can propose it).
 * - `TREZOR_HASH_MISMATCH`: the device computed another transaction id than the request's; no witness is kept.
 * - `TREZOR_WRONG_PATH`: the device returned a witness for a key that was not asked; none is kept.
 * - `TREZOR_EXPIRED`: the worker's allowance for this transaction is gone (used, or older than 5 minutes).
 */
export type TrezorVaultErrorCode =
  | 'TREZOR_REJECTED'
  | 'TREZOR_UNREACHABLE'
  | 'TREZOR_NO_CARDANO'
  | 'TREZOR_FIRMWARE_OUTDATED'
  | 'TREZOR_WRONG_DEVICE'
  | 'TREZOR_BAD_SIGNATURE'
  | 'TREZOR_REFUSED'
  | 'TREZOR_GOVERNANCE'
  | 'TREZOR_UNSIGNABLE'
  | 'TREZOR_UNSIGNABLE_BUILD'
  | 'TREZOR_GOVERNANCE_BUILD'
  | 'TREZOR_HASH_MISMATCH'
  | 'TREZOR_WRONG_PATH'
  | 'TREZOR_EXPIRED';

export const TREZOR_VAULT_ERROR_CODES: readonly TrezorVaultErrorCode[] = Object.freeze([
  'TREZOR_REJECTED',
  'TREZOR_UNREACHABLE',
  'TREZOR_NO_CARDANO',
  'TREZOR_FIRMWARE_OUTDATED',
  'TREZOR_WRONG_DEVICE',
  'TREZOR_BAD_SIGNATURE',
  'TREZOR_REFUSED',
  'TREZOR_GOVERNANCE',
  'TREZOR_UNSIGNABLE',
  'TREZOR_UNSIGNABLE_BUILD',
  'TREZOR_GOVERNANCE_BUILD',
  'TREZOR_HASH_MISMATCH',
  'TREZOR_WRONG_PATH',
  'TREZOR_EXPIRED',
]);

export function isTrezorVaultErrorCode(value: unknown): value is TrezorVaultErrorCode {
  return typeof value === 'string' && (TREZOR_VAULT_ERROR_CODES as readonly string[]).includes(value);
}

export class TrezorVaultError extends Error {
  constructor(readonly code: TrezorVaultErrorCode, readonly details?: Record<string, unknown>) {
    super(`Trezor vault key: ${code}`);
    this.name = 'TrezorVaultError';
  }
}

export const outdatedFirmware = (): TrezorVaultError => new TrezorVaultError('TREZOR_FIRMWARE_OUTDATED', { required: TREZOR_VAULT_MIN_FIRMWARE_LABEL });

/**
 * Connect's failure codes that mean the owner said no: on the device (`Failure_ActionCancelled`,
 * a cancelled PIN prompt `Failure_PinCancelled`), in Trezor Suite (`Method_Cancel`), or by closing
 * Suite's window (`Method_Interrupted`).
 */
const REJECTED = new Set(['Failure_ActionCancelled', 'Failure_PinCancelled', 'Method_Cancel', 'Method_Interrupted', 'Method_PermissionsNotGranted']);

/** The session's passphrase is not the wallet's (Connect's `Device_InvalidState`): another wallet on the same device. */
const WRONG_WALLET = new Set(['Device_InvalidState']);

/**
 * The device or Connect answered and refused: any firmware `Failure_*` other than a cancel (a
 * request the firmware will not sign, a wrong PIN), a parameter Connect would not take, or a
 * firmware exception. The device was reached, so "could not reach" would mislead.
 */
const REFUSED_CODES = new Set(['Method_InvalidParameter', 'Method_NotAllowed', 'Device_FwException']);

/** Any failure of a Trezor call as a `TrezorVaultError`. A Connect answer carries `{ code }`. */
export function trezorVaultFailure(error: unknown): TrezorVaultError {
  if (error instanceof TrezorVaultError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== 'string') return new TrezorVaultError('TREZOR_UNREACHABLE');
  if (REJECTED.has(code)) return new TrezorVaultError('TREZOR_REJECTED');
  if (WRONG_WALLET.has(code)) return new TrezorVaultError('TREZOR_WRONG_DEVICE');
  if (code.startsWith('Failure_') || REFUSED_CODES.has(code)) return new TrezorVaultError('TREZOR_REFUSED');
  return new TrezorVaultError('TREZOR_UNREACHABLE');
}

const HEX = (length: number) => new RegExp(`^[0-9a-f]{${length}}$`);
const SIGNATURE = HEX(128);
const PUBLIC_KEY = HEX(64);
const KEY_HASH = HEX(56);

/**
 * Connect's `cardanoSignMessage` answer in the Ledger's form, or null when it has another shape:
 * the raw signature, the signing public key and the address header, which without address
 * parameters is the signing key's 28-byte hash. The worker checks the rest (`ledgerAttestationOf`).
 */
export function trezorSignedDigest(payload: unknown): LedgerSignedDigest | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { signature?: unknown; pubKey?: unknown; headers?: { protected?: { address?: unknown } } };
  const lower = (x: unknown): string => (typeof x === 'string' ? x.toLowerCase() : '');
  const signatureHex = lower(p.signature);
  const signingPublicKeyHex = lower(p.pubKey);
  const addressFieldHex = lower(p.headers?.protected?.address);
  if (!SIGNATURE.test(signatureHex) || !PUBLIC_KEY.test(signingPublicKeyHex) || !KEY_HASH.test(addressFieldHex)) return null;
  return readSignedDigest({ signatureHex, signingPublicKeyHex, addressFieldHex });
}

// ---- what no Trezor can sign -------------------------------------------------------------------

const DREP_CERTIFICATES = new Set<Cardano.CertificateType>([
  Cardano.CertificateType.RegisterDelegateRepresentative,
  Cardano.CertificateType.UnregisterDelegateRepresentative,
  Cardano.CertificateType.UpdateDelegateRepresentative,
  Cardano.CertificateType.AuthorizeCommitteeHot,
  Cardano.CertificateType.ResignCommitteeCold,
]);

/** Whether the body does something the firmware has no field for: acting as a DRep, voting, proposing, the treasury. */
export function governanceProblem(body: Cardano.TxBody): string | null {
  if ((body.votingProcedures?.length ?? 0) > 0) return 'votes';
  if ((body.proposalProcedures?.length ?? 0) > 0) return 'governance proposals';
  if (body.treasuryValue !== undefined || body.donation !== undefined) return 'treasury';
  if ((body.certificates ?? []).some(c => DREP_CERTIFICATES.has(c.__typename))) return 'DRep certificate';
  return null;
}

/** Whether `bodyCbor` acts as a DRep or votes: what no Trezor can sign. False for a body that does not parse. */
export function trezorGovernanceRefused(bodyCbor: string): boolean {
  try {
    return governanceProblem(Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore()) !== null;
  } catch {
    return false;
  }
}
