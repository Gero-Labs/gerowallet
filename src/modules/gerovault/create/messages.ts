/**
 * The i18n key for every code the create flow can show, in one place, so a spec can check that
 * each one exists in every language and no screen builds a key from a code.
 */
import type { CosignerVerificationState } from '@/shared/gerovault';
import type { BackupProblem, CosignerProblem, QrRefusal, TemplateProblem } from './createVault';
import type { CreateEligibility } from './eligibility';
import type { CreateStep, UnlockProblem } from './useCreateVault';
import { LEDGER_VAULT_ERROR_KEYS } from '@/modules/gerovault/ledger/messages';
import { KEYSTONE_VAULT_ERROR_KEYS } from '@/modules/gerovault/keystone/messages';
import { TREZOR_VAULT_ERROR_KEYS } from '@/modules/gerovault/trezor/messages';

export const STEP_KEYS: Readonly<Record<CreateStep, string>> = {
  template: 'gerovault.create.steps.template',
  cosigners: 'gerovault.create.steps.cosigners',
  backup: 'gerovault.create.steps.backup',
  verify: 'gerovault.create.steps.verify',
};

export const BACKUP_PROBLEM_KEYS: Readonly<Record<BackupProblem, string>> = {
  INVALID_TIME: 'gerovault.create.backup.problem.invalidTime',
  BACKUP_TOO_SOON: 'gerovault.create.backup.problem.tooSoon',
  HOLDERS_REQUIRED: 'gerovault.create.backup.problem.holdersRequired',
  TOO_MANY_HOLDERS: 'gerovault.create.backup.problem.tooManyHolders',
  BACKUP_THRESHOLD_OUT_OF_RANGE: 'gerovault.create.backup.problem.threshold',
};

export const UNAVAILABLE_KEYS: Readonly<Record<Extract<CreateEligibility, { ok: false }>['reason'], string>> = {
  NO_WALLET: 'gerovault.create.unavailable.noWallet',
  NETWORK_CLOSED: 'gerovault.create.unavailable.network',
  NETWORK_NOT_OPEN: 'gerovault.create.unavailable.staged',
  WALLET_NOT_SUPPORTED: 'gerovault.create.unavailable.wallet',
  DEVICE_NOT_OPEN: 'gerovault.create.unavailable.device',
};

const LABEL_RULE = 'gerovault.create.labelRule';

export const TEMPLATE_PROBLEM_KEYS: Readonly<Record<TemplateProblem, string>> = {
  TOO_FEW_OWNERS: 'gerovault.create.template.problem.tooFewOwners',
  TOO_MANY_OWNERS: 'gerovault.create.template.problem.tooManyOwners',
  THRESHOLD_TOO_LOW: 'gerovault.create.template.problem.thresholdTooLow',
  THRESHOLD_OUT_OF_RANGE: 'gerovault.create.template.problem.thresholdTooHigh',
  NOT_ACKNOWLEDGED: 'gerovault.create.template.problem.notAcknowledged',
  INVALID_NAME: LABEL_RULE,
};

export const UNLOCK_PROBLEM_KEYS: Readonly<Record<UnlockProblem, string>> = {
  'wrong-password': 'gerovault.create.own.problem.wrongPassword',
  throttled: 'gerovault.create.own.problem.throttled',
  locked: 'gerovault.create.own.problem.locked',
  unavailable: 'gerovault.create.own.problem.unavailable',
  cancelled: 'gerovault.create.own.problem.cancelled',
  'not-supported': 'gerovault.create.own.problem.notSupported',
  'not-found': 'gerovault.create.own.problem.notFound',
  TOO_MANY_PENDING: 'gerovault.create.own.problem.tooManyPending',
  INDEX_SPACE_EXHAUSTED: 'gerovault.create.own.problem.indexSpace',
  INVALID_HISTORY: 'gerovault.create.own.problem.history',
  STORE_UNAVAILABLE: 'gerovault.create.own.problem.store',
  DEVICE_NOT_OPEN: 'gerovault.create.unavailable.device',
  NETWORK: 'gerovault.invite.problem.NETWORK',
  EXPIRED: 'gerovault.invite.problem.EXPIRED',
  KEY_GROUP_UNAVAILABLE: 'gerovault.create.own.problem.sameKeyWallet',
  CHAIN_UNREADABLE: 'gerovault.create.own.problem.chainScan',
  CHAIN_UNSUPPORTED: 'gerovault.create.own.problem.chainUnsupported',
  STAGE_FULL: 'gerovault.release.countFull',
  COUNT_UNKNOWN: 'gerovault.release.countUnknown',
  ...LEDGER_VAULT_ERROR_KEYS,
  ...KEYSTONE_VAULT_ERROR_KEYS,
  ...TREZOR_VAULT_ERROR_KEYS,
};

export const COSIGNER_PROBLEM_KEYS: Readonly<Record<CosignerProblem, string>> = {
  LABEL_REQUIRED: 'gerovault.create.cosigner.problem.labelRequired',
  INVALID_LABEL: LABEL_RULE,
  KEYS_REQUIRED: 'gerovault.create.cosigner.problem.keysRequired',
  TWO_KEYS_EXPECTED: 'gerovault.create.cosigner.problem.twoKeys',
  INVALID_VAULT_KEYS: 'gerovault.create.cosigner.problem.invalidVaultKeys',
  EXTENDED_KEY_NOT_ACCEPTED: 'gerovault.create.cosigner.problem.extendedKey',
  VAULT_KEYS_NOT_EXTERNAL: 'gerovault.create.cosigner.problem.vaultKeysNotExternal',
  INVALID_EXTERNAL_KEYS: 'gerovault.create.cosigner.problem.invalidExternalKeys',
  CIP1852_KEY: 'gerovault.create.cosigner.problem.cip1852Key',
  INDEX_REQUIRED: 'gerovault.create.cosigner.problem.indexRequired',
  INVALID_INDEX: 'gerovault.create.cosigner.problem.invalidIndex',
  SAME_AS_YOURS: 'gerovault.create.cosigner.problem.sameAsYours',
  SAME_AS_ANOTHER: 'gerovault.create.cosigner.problem.sameAsAnother',
  SAME_AS_OWNER: 'gerovault.create.backup.problem.sameAsOwner',
  INVITE_PENDING: 'gerovault.invite.card.pending',
};

export const QR_REFUSAL_KEYS: Readonly<Record<QrRefusal, string>> = {
  OTHER_VAULT: 'gerovault.create.qr.refusal.otherVault',
  DIFFERENT_KEYS: 'gerovault.create.qr.refusal.differentKeys',
  MALFORMED_QR: 'gerovault.create.qr.refusal.malformed',
};

/** A cosigner's state as the holders list shows it. `verified` is split by method there. */
export const COSIGNER_STATE_KEYS: Readonly<Record<CosignerVerificationState, string>> = {
  verified: 'gerovault.create.holders.state.verified',
  importerOnly: 'gerovault.create.holders.state.waitingFile',
  stale: 'gerovault.create.holders.state.stale',
  providerOnly: 'gerovault.create.holders.state.unverified',
  unverified: 'gerovault.create.holders.state.unverified',
};

export const VERIFIED_BY_KEYS: Readonly<Record<'number' | 'qr' | 'external' | 'endorsed', string>> = {
  number: 'gerovault.create.holders.state.byNumber',
  qr: 'gerovault.create.holders.state.byQr',
  external: 'gerovault.create.holders.state.byFile',
  endorsed: 'gerovault.create.holders.state.byFile',
};

const SAVE_PROBLEM_KEYS: Readonly<Record<string, string>> = {
  VAULT_EXISTS: 'gerovault.create.saveProblem.exists',
  STORE_UNAVAILABLE: 'gerovault.create.saveProblem.store',
  INDEX_TAKEN: 'gerovault.create.saveProblem.indexTaken',
  INDEX_TAKEN_ELSEWHERE: 'gerovault.create.saveProblem.indexTakenElsewhere',
  INDEX_HELD: 'gerovault.create.saveProblem.indexHeld',
  INVALID_HISTORY: 'gerovault.create.own.problem.history',
  KEY_GROUP_UNAVAILABLE: 'gerovault.create.own.problem.sameKeyWallet',
  STAGE_FULL: 'gerovault.release.countFull',
  COUNT_UNKNOWN: 'gerovault.release.countUnknown',
};

/** The Save refusals a new start cures: the vault gets another index. Nothing was saved for any of them. */
export const RESTART_SAVE_PROBLEMS: readonly string[] = ['INDEX_TAKEN', 'INDEX_TAKEN_ELSEWHERE', 'INDEX_HELD'];

/** A store or library code from Save. Unknown codes show with the code itself. */
export function saveProblemKey(code: string): string {
  return SAVE_PROBLEM_KEYS[code] ?? 'gerovault.create.saveProblem.other';
}

/** Every key above, for the spec that checks the catalogs. */
export const ALL_CREATE_MESSAGE_KEYS: readonly string[] = [
  ...Object.values(STEP_KEYS),
  ...Object.values(UNAVAILABLE_KEYS),
  ...Object.values(TEMPLATE_PROBLEM_KEYS),
  ...Object.values(UNLOCK_PROBLEM_KEYS),
  ...Object.values(COSIGNER_PROBLEM_KEYS),
  ...Object.values(BACKUP_PROBLEM_KEYS),
  ...Object.values(QR_REFUSAL_KEYS),
  ...Object.values(COSIGNER_STATE_KEYS),
  ...Object.values(VERIFIED_BY_KEYS),
  ...Object.values(SAVE_PROBLEM_KEYS),
  'gerovault.create.saveProblem.other',
  'gerovault.create.saveProblem.startAgain',
];
