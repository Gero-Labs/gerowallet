/**
 * The QR codes of a vault key held on a Keystone (GV-108), page side: the requests the device scans
 * and the reading of its answers. Nothing here decides what is signed: the worker checks the
 * transaction and every witness (`ledgerSignFlow.ts`, `inviteKeys.ts`).
 *
 * - `vaultKeyExportRequest` / `readVaultKeyExport`: `m/1852'/1815'/0'` and `m/1854'/1815'/0'` in one
 *   version 1 key-derivation call (version 0 refuses 1854'), each key taken only for its exact path.
 * - `vaultSignRequest`: a FULL sign request (never the hash-only one, which the device shows as a
 *   hash alone), with no UTxOs and the vault keys as extra signers after the 1852' placeholder the
 *   firmware's account lookup needs (`keystonePlaceholderSigner`).
 * - `readVaultWitnesses`: the device's answer to that request: its request id must be this one's, and
 *   every signature must verify over the transaction id.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519PublicKey, Ed25519PublicKeyHex, Ed25519Signature, Ed25519SignatureHex, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { CryptoMultiAccounts } from '@keystonehq/bc-ur-registry';
import { CardanoSignRequest } from '@keystonehq/bc-ur-registry-cardano';
import { Curve, DerivationAlgorithm, KeystoneSDK, QRHardwareCallVersion } from '@keystonehq/keystone-sdk';
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex } from '@/shared/gerovault/cbor';
import { KEYSTONE_MAX_TX_BYTES, KeystoneVaultError, keystoneFingerprint, keystonePlaceholderSigner } from './keystoneVaultRules';
import type { ScannedUR } from './keystonePrompt';

const sdk = new KeystoneSDK();

/**
 * How bytes are handed to the UR registry, which takes only its own Buffer. In the extension every
 * module shares one; under Vitest the registry runs on Node's while this file gets the polyfill, so
 * the specs point `bytes` at Node's Buffer.
 */
export const keystoneWire = {
  bytes: (data: Uint8Array | string): Buffer => (typeof data === 'string' ? Buffer.from(data, 'hex') : Buffer.from(data)),
};

/** The scanner's bytes as the registry reads them: a Buffer is passed on as it is, anything else copied. */
function registryBytes(bytes: Uint8Array): Buffer {
  return typeof (bytes as Buffer).readUInt8 === 'function' ? bytes as Buffer : keystoneWire.bytes(bytes);
}

export const CARDANO_ACCOUNT_PATH = "m/1852'/1815'/0'";
export const MULTISIG_ACCOUNT_PATH = "m/1854'/1815'/0'";
/** The UR type of each answer. */
export const EXPORT_ANSWER = 'crypto-multi-accounts';
export const SIGN_ANSWER = 'cardano-signature';

/** A UR in the form the QR sheet shows: its type and CBOR in hex. */
export interface QrRequest {
  readonly type: string;
  readonly cbor: string;
}

/**
 * The key-derivation call for both account keys. Version 1, so the device accepts the 1854' path;
 * each schema also names its chain type, which firmware before 3.0.4 checks the path against.
 */
export function vaultKeyExportRequest(): QrRequest {
  const ur = sdk.generateKeyDerivationCall({
    schemas: [
      { path: CARDANO_ACCOUNT_PATH, curve: Curve.ed25519, algo: DerivationAlgorithm.bip32ed25519, chainType: 'ADA' },
      { path: MULTISIG_ACCOUNT_PATH, curve: Curve.ed25519, algo: DerivationAlgorithm.bip32ed25519, chainType: 'ADA_CIP_1854' },
    ],
    origin: 'gerowallet',
    version: QRHardwareCallVersion.V1,
  });
  return { type: ur.type, cbor: Buffer.from(ur.cbor).toString('hex') };
}

export interface KeystoneVaultAccountKeys {
  /** `m/1852'/1815'/0'`, 128 hex (key and chain code): proves which Keystone answered. */
  readonly cardanoAccountKey: string;
  /** `m/1854'/1815'/0'`, 128 hex: every vault key of the wallet derives from it. */
  readonly multisigAccountKey: string;
  /** The device's master fingerprint, 8 hex. */
  readonly xfp: string;
}

const KEY_HEX = /^[0-9a-f]{64}$/;

/** Both account keys from the device's answer, each for its exact path. Throws `KeystoneVaultError`. */
export function readVaultKeyExport(ur: ScannedUR): KeystoneVaultAccountKeys {
  if (ur?.type !== EXPORT_ANSWER) throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  let accounts: CryptoMultiAccounts;
  try {
    accounts = CryptoMultiAccounts.fromCBOR(registryBytes(ur.cbor));
  } catch {
    throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  }
  let xfp: string;
  try {
    xfp = keystoneFingerprint({ xfp: Buffer.from(accounts.getMasterFingerprint() ?? []).toString('hex') });
  } catch {
    // An answer without a 4-byte device fingerprint is not a Keystone's answer (the registry cannot
    // encode one, so this is defensive); the wallet record is fine, so not KEYSTONE_NO_FINGERPRINT.
    throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  }
  const keyAt = (path: string): string => {
    const matches = accounts.getKeys().filter(key => `m/${key.getOrigin()?.getPath() ?? ''}` === path);
    // One key per path asked: anything else is not an answer to this request.
    if (matches.length !== 1) throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
    // A key that names its source must name the device that answered. One that names none is taken:
    // the 1852' key is matched to the wallet (`assertOwnKeystone`), and nothing is signed for a 1854'
    // key the device does not hold (every attestation and vault witness is checked against it).
    const source = matches[0].getOrigin()?.getSourceFingerprint();
    if (source && Buffer.from(source).toString('hex') !== xfp) throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
    const pk = Buffer.from(matches[0].getKey() ?? []).toString('hex');
    const cc = Buffer.from(matches[0].getChainCode() ?? []).toString('hex');
    if (!KEY_HEX.test(pk) || !KEY_HEX.test(cc)) throw new KeystoneVaultError('KEYSTONE_WRONG_DEVICE');
    return pk + cc;
  };
  return { cardanoAccountKey: keyAt(CARDANO_ACCOUNT_PATH), multisigAccountKey: keyAt(MULTISIG_ACCOUNT_PATH), xfp };
}

/** One vault key the device is to sign with: its hash (as the vault record holds it) and its path. */
export interface VaultSigner {
  readonly keyHash: string;
  readonly path: string;
}

/**
 * The full transaction the device parses for a vault body: the body as built, an empty witness set
 * (the vault's scripts are added when the transaction is assembled), valid, with any public message.
 */
export function vaultTxForDevice(bodyCbor: string, auxiliaryDataCbor?: string): string {
  return `84${bodyCbor}a0f5${auxiliaryDataCbor ?? 'f6'}`;
}

/** The sign request for `txCbor` with `signers` only. Throws `KEYSTONE_TOO_LARGE` or `KEYSTONE_NO_FINGERPRINT`. */
export function vaultSignRequest(input: { readonly txCbor: string; readonly xfp: string; readonly signers: readonly VaultSigner[] }): { readonly request: QrRequest; readonly requestId: string } {
  const xfp = keystoneFingerprint({ xfp: input.xfp });
  const bytes = keystoneWire.bytes(input.txCbor);
  if (bytes.length > KEYSTONE_MAX_TX_BYTES) throw new KeystoneVaultError('KEYSTONE_TOO_LARGE');
  if (!input.signers.length) throw new KeystoneVaultError('KEYSTONE_WRONG_KEY');
  const requestId = crypto.randomUUID();
  // Built here rather than through the SDK, whose wrapper switches a large transaction to the
  // hash-only request: a vault transaction is shown in full or not signed.
  const ur = CardanoSignRequest.constructCardanoSignRequest(
    bytes,
    [],
    [keystonePlaceholderSigner(xfp, input.signers[0].keyHash), ...input.signers.map(s => ({ keyHash: s.keyHash, xfp, keyPath: s.path }))],
    requestId,
    'gerowallet',
  ).toUR();
  return { request: { type: ur.type, cbor: Buffer.from(ur.cbor).toString('hex') }, requestId };
}

/** The id a transaction body hashes to. */
export function txIdOf(bodyCbor: string): string {
  return bytesToHex(blake2b(Buffer.from(bodyCbor, 'hex'), { dkLen: 32 }));
}

/**
 * The vkey witnesses in the device's answer to request `requestId`, each verified over `txId`.
 * Throws `KEYSTONE_WRONG_QR` (another QR code, or the answer to another request) or
 * `KEYSTONE_BAD_SIGNATURE`.
 */
export async function readVaultWitnesses(ur: ScannedUR, requestId: string, txId: string): Promise<{ vkey: string; signature: string }[]> {
  if (ur?.type !== SIGN_ANSWER) throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  let answer: { requestId: string; witnessSet: string };
  try {
    answer = sdk.cardano.parseSignature({ type: ur.type, cbor: registryBytes(ur.cbor) } as Parameters<typeof sdk.cardano.parseSignature>[0]);
  } catch {
    throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  }
  // A hash-only answer carries no request id: never one of ours.
  if (!answer?.requestId || answer.requestId !== requestId || !answer.witnessSet) throw new KeystoneVaultError('KEYSTONE_WRONG_QR');
  let signatures: Cardano.Signatures | undefined;
  try {
    signatures = Serialization.TransactionWitnessSet.fromCbor(HexBlob(answer.witnessSet)).toCore().signatures;
  } catch {
    throw new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE');
  }
  if (!signatures?.size) throw new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE');
  await ready();
  const out: { vkey: string; signature: string }[] = [];
  for (const [vkey, signature] of signatures) {
    let ok = false;
    try {
      ok = Ed25519PublicKey.fromHex(Ed25519PublicKeyHex(vkey)).verify(Ed25519Signature.fromHex(Ed25519SignatureHex(signature)), HexBlob(txId));
    } catch {
      // A key or signature that is not 32 or 64 bytes of hex: as unverifiable as a wrong one.
    }
    if (!ok) throw new KeystoneVaultError('KEYSTONE_BAD_SIGNATURE');
    out.push({ vkey: vkey.toLowerCase(), signature: signature.toLowerCase() });
  }
  return out;
}
