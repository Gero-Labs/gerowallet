/**
 * The refusal codes and warnings of the review, as runtime lists, with the copy keys
 * `contracts.ts` names for them. The type checks below fail the build when a code is added to
 * `MidnightRefusalCode` or `MidnightReviewWarning` without being listed here.
 */
import type { MidnightRefusalCode, MidnightReviewWarning } from '@/modules/gerovault/midnight/contracts';

export const MIDNIGHT_REFUSAL_CODES = Object.freeze([
  'FILE_MALFORMED',
  'FILE_TOO_LARGE',
  'WRONG_TYPE',
  'UNSUPPORTED_VERSION',
  'WRONG_NETWORK',
  'NETWORK_CLOSED',
  'OTHER_VAULT',
  'VAULT_NOT_ACCEPTED',
  'UNKNOWN_BUILD',
  'BUILD_MISMATCH',
  'BUILD_NOT_ALLOWED',
  'NOT_A_SIGNER',
  'DIGEST_MISMATCH',
  'STATE_UNAVAILABLE',
  'NONCE_STALE',
  'NONCE_AHEAD',
  'EXPIRED',
  'EXPIRY_TOO_FAR',
  'AMOUNT_INVALID',
  'RECIPIENT_INVALID',
  'RECIPIENT_NOT_WHITELISTED',
  'OWNER_SET_INVALID',
  'THRESHOLD_INVALID',
  'KEY_INVALID',
  'KEY_REUSED',
  'GUARDIAN_IS_OWNER',
  'POLICY_INVALID',
  'POLICY_WIDENS',
  'GUARDIAN_THRESHOLD_INVALID',
  'RECOVERY_SETTINGS_INVALID',
  'NOT_PENDING',
  'MAINTENANCE_MISSING',
  'MAINTENANCE_UNEXPECTED',
  'MAINTENANCE_MALFORMED',
  'MAINTENANCE_MISMATCH',
  'MAINTENANCE_UNKNOWN_CIRCUIT',
  'MAINTENANCE_KEY_MISMATCH',
  'MAINTENANCE_AUTHORITY_INVALID',
  'MAINTENANCE_COMMITTEE_MISMATCH',
  'APPROVAL_MALFORMED',
  'APPROVAL_OTHER_REQUEST',
  'APPROVAL_SIGNATURE_INVALID',
  'APPROVAL_NOT_A_SIGNER',
  'APPROVAL_UPGRADE_INVALID',
  'APPROVAL_DUPLICATE',
] as const satisfies readonly MidnightRefusalCode[]);

export const MIDNIGHT_REVIEW_WARNINGS = Object.freeze([
  'TEST_DELAYS',
  'STATE_UNREAD',
  'ABOVE_BALANCE',
  'RECIPIENT_IS_OWN_ADDRESS',
] as const satisfies readonly MidnightReviewWarning[]);

// Every member of the unions is listed.
type Missing<Union, Listed> = Exclude<Union, Listed>;
const allRefusals: Missing<MidnightRefusalCode, (typeof MIDNIGHT_REFUSAL_CODES)[number]> extends never ? true : false = true;
const allWarnings: Missing<MidnightReviewWarning, (typeof MIDNIGHT_REVIEW_WARNINGS)[number]> extends never ? true : false = true;
void allRefusals;
void allWarnings;

/** `gerovaultMidnight.approve.refusal.<code>`. */
export function refusalCopyKey(code: MidnightRefusalCode): string {
  return `gerovaultMidnight.approve.refusal.${code}`;
}

/** `gerovaultMidnight.approve.warning.<code>`. */
export function warningCopyKey(code: MidnightReviewWarning): string {
  return `gerovaultMidnight.approve.warning.${code}`;
}
