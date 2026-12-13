/**
 * The i18n keys of a vault key held on a Trezor (GV-107), in one place so a spec checks each exists
 * in every language. `firmwareOutdated` and `minVersion` name `TREZOR_VAULT_MIN_FIRMWARE_LABEL` in
 * their text (every screen shows them without parameters); the spec checks each language says it.
 */
import type { AttestedDigest } from '@/shared/gerovault';
import type { TrezorVaultErrorCode } from './trezorVaultRules';

/** The lines that name the minimum firmware. */
export const TREZOR_VERSION_KEYS: readonly string[] = ['gerovault.trezor.error.firmwareOutdated', 'gerovault.trezor.minVersion'];

export const TREZOR_VAULT_ERROR_KEYS: Readonly<Record<TrezorVaultErrorCode, string>> = {
  TREZOR_REJECTED: 'gerovault.trezor.error.rejected',
  TREZOR_UNREACHABLE: 'gerovault.trezor.error.unreachable',
  TREZOR_NO_CARDANO: 'gerovault.trezor.error.noCardano',
  TREZOR_FIRMWARE_OUTDATED: 'gerovault.trezor.error.firmwareOutdated',
  TREZOR_WRONG_DEVICE: 'gerovault.trezor.error.wrongDevice',
  TREZOR_BAD_SIGNATURE: 'gerovault.trezor.error.badSignature',
  TREZOR_REFUSED: 'gerovault.trezor.error.refused',
  TREZOR_GOVERNANCE: 'gerovault.trezor.error.governance',
  TREZOR_UNSIGNABLE: 'gerovault.trezor.error.unsignable',
  TREZOR_UNSIGNABLE_BUILD: 'gerovault.trezor.error.unsignableBuild',
  TREZOR_GOVERNANCE_BUILD: 'gerovault.trezor.error.governanceBuild',
  TREZOR_HASH_MISMATCH: 'gerovault.trezor.error.hashMismatch',
  TREZOR_WRONG_PATH: 'gerovault.trezor.error.wrongPath',
  TREZOR_EXPIRED: 'gerovault.trezor.error.expired',
};

/** What the confirmation sheet calls each attestation the device is asked for. */
export const TREZOR_ATTEST_KIND_KEYS: Readonly<Record<AttestedDigest['kind'], string>> = {
  invite: 'gerovault.trezor.confirm.kind.invite',
  inviteAccept: 'gerovault.trezor.confirm.kind.inviteAccept',
  binding: 'gerovault.trezor.confirm.kind.binding',
  verification: 'gerovault.trezor.confirm.kind.other',
  removal: 'gerovault.trezor.confirm.kind.other',
  import: 'gerovault.trezor.confirm.kind.other',
  endorsement: 'gerovault.trezor.confirm.kind.other',
  drepKey: 'gerovault.trezor.confirm.kind.other',
};

/** Every other line of the Trezor screens. */
export const TREZOR_NOTE_KEYS: readonly string[] = [
  'gerovault.trezor.confirm.title',
  'gerovault.trezor.confirm.body',
  'gerovault.trezor.export.title',
  'gerovault.trezor.export.body',
  'gerovault.trezor.minVersion',
  'gerovault.trezor.unlock',
  'gerovault.trezor.join',
  'gerovault.trezor.sign.button',
  'gerovault.trezor.sign.title',
  'gerovault.trezor.sign.body',
  'gerovault.trezor.sign.details',
  'gerovault.trezor.sign.validFrom',
  'gerovault.trezor.sign.more',
  'gerovault.drepKeys.trezorNever',
];

/** Every key above, for the catalog spec. */
export const ALL_TREZOR_MESSAGE_KEYS: readonly string[] = [
  ...new Set([...Object.values(TREZOR_VAULT_ERROR_KEYS), ...Object.values(TREZOR_ATTEST_KIND_KEYS), ...TREZOR_NOTE_KEYS]),
];
