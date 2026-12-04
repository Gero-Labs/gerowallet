/**
 * The i18n keys of a vault key held on a Keystone (GV-108), in one place so a spec checks each exists
 * in every language.
 */
import type { KeystoneVaultErrorCode } from './keystoneVaultRules';

export const KEYSTONE_VAULT_ERROR_KEYS: Readonly<Record<KeystoneVaultErrorCode, string>> = {
  KEYSTONE_CANCELLED: 'gerovault.keystone.error.cancelled',
  KEYSTONE_UNREACHABLE: 'gerovault.keystone.error.unreachable',
  KEYSTONE_WRONG_QR: 'gerovault.keystone.error.wrongQr',
  KEYSTONE_WRONG_DEVICE: 'gerovault.keystone.error.wrongDevice',
  KEYSTONE_BAD_SIGNATURE: 'gerovault.keystone.error.badSignature',
  KEYSTONE_WRONG_KEY: 'gerovault.keystone.error.wrongKey',
  KEYSTONE_TOO_LARGE: 'gerovault.keystone.error.tooLarge',
  KEYSTONE_NO_FINGERPRINT: 'gerovault.keystone.error.noFingerprint',
  KEYSTONE_EXPIRED: 'gerovault.keystone.error.expired',
};

/** Every other line of the Keystone screens. */
export const KEYSTONE_NOTE_KEYS: readonly string[] = [
  'gerovault.keystone.unlock',
  'gerovault.keystone.join',
  'gerovault.keystone.sign.button',
  'gerovault.keystone.title.export',
  'gerovault.keystone.title.attest',
  'gerovault.keystone.title.sign',
  'gerovault.keystone.export.body',
  'gerovault.keystone.attest.body',
  'gerovault.keystone.attest.metadata',
  'gerovault.keystone.sign.body',
  'gerovault.keystone.sign.noPaths',
  'gerovault.keystone.sign.more',
  'gerovault.keystone.sign.ttl',
  'gerovault.keystone.sign.validityStart',
  'gerovault.keystone.scan.show',
  'gerovault.keystone.scan.read',
  'gerovault.keystone.scan.firmware',
  'gerovault.keystone.scan.again',
  'gerovault.keystone.scan.noCamera',
];

/** Every key above, for the catalog spec. */
export const ALL_KEYSTONE_MESSAGE_KEYS: readonly string[] = [...new Set([...Object.values(KEYSTONE_VAULT_ERROR_KEYS), ...KEYSTONE_NOTE_KEYS])];
