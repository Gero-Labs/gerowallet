import type { TextSecretPurpose } from './crypto';
import { SecretPurpose, sealGpw2, sealGpw2Text } from './secretEnvelope';

/**
 * The single writer for every secret stored under the spending password. Everything
 * is sealed as purpose-bound `gpw2` (Argon2id, XChaCha20-Poly1305), whatever format
 * the value it replaces had. Read the result back with the matching reader in
 * `crypto.ts`, which also opens every older format.
 */

export type KeySecretPurpose =
  | typeof SecretPurpose.RootKey
  | typeof SecretPurpose.ColdKey
  | typeof SecretPurpose.StrikeKey;

/** Seal a UTF-8 secret (mnemonic, MPC device share, 2FA data). */
export async function sealTextSecret(text: string, password: string, purpose: TextSecretPurpose): Promise<string> {
  return sealGpw2Text(text, password, purpose);
}

/** Seal raw key bytes (root key, SPO cold key, Strike key). */
export async function sealKeySecret(keyBytes: Uint8Array, password: string, purpose: KeySecretPurpose): Promise<string> {
  return sealGpw2(keyBytes, password, purpose);
}
