/**
 * The i18n keys of a vault key held on a Ledger (GV-105), in one place so a spec checks each exists
 * in every language. `appOutdated` and `minVersion` name `LEDGER_VAULT_MIN_APP_LABEL` in their text
 * (every screen shows them without parameters); the spec checks each language says that version.
 */
import type { AttestedDigest } from '@/shared/gerovault';
import type { LedgerVaultErrorCode } from './ledgerVaultRules';

/** The lines that name the minimum app version. */
export const LEDGER_VERSION_KEYS: readonly string[] = ['gerovault.ledger.error.appOutdated', 'gerovault.ledger.minVersion'];

export const LEDGER_VAULT_ERROR_KEYS: Readonly<Record<LedgerVaultErrorCode, string>> = {
  LEDGER_REJECTED: 'gerovault.ledger.error.rejected',
  LEDGER_UNREACHABLE: 'gerovault.ledger.error.unreachable',
  LEDGER_APP_CLOSED: 'gerovault.ledger.error.appClosed',
  LEDGER_APP_OUTDATED: 'gerovault.ledger.error.appOutdated',
  LEDGER_WRONG_DEVICE: 'gerovault.ledger.error.wrongDevice',
  LEDGER_BAD_SIGNATURE: 'gerovault.ledger.error.badSignature',
  LEDGER_SCRIPT_MISMATCH: 'gerovault.ledger.error.scriptMismatch',
  LEDGER_UNSIGNABLE: 'gerovault.ledger.error.unsignable',
  LEDGER_UNSIGNABLE_BUILD: 'gerovault.ledger.error.unsignableBuild',
  LEDGER_HASH_MISMATCH: 'gerovault.ledger.error.hashMismatch',
  LEDGER_WRONG_PATH: 'gerovault.ledger.error.wrongPath',
  LEDGER_EXPIRED: 'gerovault.ledger.error.expired',
};

/** What the confirmation sheet calls each attestation the device is asked for. */
export const LEDGER_ATTEST_KIND_KEYS: Readonly<Record<AttestedDigest['kind'], string>> = {
  invite: 'gerovault.ledger.confirm.kind.invite',
  inviteAccept: 'gerovault.ledger.confirm.kind.inviteAccept',
  binding: 'gerovault.ledger.confirm.kind.binding',
  verification: 'gerovault.ledger.confirm.kind.other',
  removal: 'gerovault.ledger.confirm.kind.other',
  import: 'gerovault.ledger.confirm.kind.other',
  endorsement: 'gerovault.ledger.confirm.kind.other',
  drepKey: 'gerovault.ledger.confirm.kind.drepKey',
};

/** The DRep key's own signature of a DRep key announcement (GV-109): step 2 of 2 on the device. */
export const LEDGER_DREP_POSSESSION_KEY = 'gerovault.ledger.confirm.kind.drepPossession';

/** Every other line of the Ledger screens. */
export const LEDGER_NOTE_KEYS: readonly string[] = [
  LEDGER_DREP_POSSESSION_KEY,
  'gerovault.ledger.confirm.title',
  'gerovault.ledger.confirm.body',
  'gerovault.ledger.confirm.path',
  'gerovault.ledger.confirm.message',
  'gerovault.ledger.export.title',
  'gerovault.ledger.export.body',
  'gerovault.ledger.minVersion',
  'gerovault.ledger.unlock',
  'gerovault.ledger.join',
  'gerovault.ledger.check.action',
  'gerovault.ledger.check.title',
  'gerovault.ledger.check.body',
  'gerovault.ledger.check.hash',
  'gerovault.ledger.check.script',
  'gerovault.ledger.check.role.payment',
  'gerovault.ledger.check.role.stake',
  'gerovault.ledger.check.ok',
  'gerovault.ledger.check.text',
  'gerovault.ledger.check.info',
  'gerovault.ledger.check.again',
  'gerovault.ledger.progress',
  'gerovault.ledger.sign.button',
  'gerovault.ledger.sign.checkFirst',
  'gerovault.ledger.sign.title',
  'gerovault.ledger.sign.body',
  'gerovault.ledger.sign.ada',
  'gerovault.ledger.sign.change',
  'gerovault.ledger.sign.fee',
  'gerovault.ledger.sign.drepPath',
  'gerovault.ledger.sign.expertMode',
  'gerovault.ledger.sign.certificates',
  'gerovault.ledger.sign.withdrawals',
  'gerovault.ledger.sign.votes',
  'gerovault.ledger.sign.deposit',
  'gerovault.ledger.sign.cert.stakeRegister',
  'gerovault.ledger.sign.cert.stakeDeregister',
  'gerovault.ledger.sign.cert.stakeDelegate',
  'gerovault.ledger.sign.cert.voteDelegate',
  'gerovault.ledger.sign.cert.stakeVoteDelegate',
  'gerovault.ledger.sign.cert.drepRegister',
  'gerovault.ledger.sign.cert.drepRetire',
  'gerovault.ledger.sign.cert.drepUpdate',
  'gerovault.ledger.sign.cert.other',
  'gerovault.ledger.sign.more',
];

/** Every key above, for the catalog spec. */
export const ALL_LEDGER_MESSAGE_KEYS: readonly string[] = [
  ...new Set([...Object.values(LEDGER_VAULT_ERROR_KEYS), ...Object.values(LEDGER_ATTEST_KIND_KEYS), ...LEDGER_NOTE_KEYS]),
];
