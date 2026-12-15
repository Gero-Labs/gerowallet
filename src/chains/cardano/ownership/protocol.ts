export const OWNERSHIP_TIMEOUT_MS = 30 * 60_000;

/** One request per dashboard port. No destination, path or secret key is accepted from the UI. */
export const OWNERSHIP_PORT = 'gero-ownership-proof-v1';
/** The check has one way to run, so a request names no method, helper or pairing. */
export type OwnershipRequest = { type: 'prove'; walletId: number; code?: string } & (
  | { password: string; passKeyPrf?: never }
  // Some older PassKey wallets also require a spending password or password-sealed TOTP.
  | { passKeyPrf: number[]; password?: string }
);
export type OwnershipError = 'disabled' | 'locked' | 'unsupported' | 'changed' | 'unauthorized'
  | 'throttled' | 'busy' | 'timeout' | 'invalid' | 'failed' | 'cancelled' | 'unavailable';
export type OwnershipStage = 'init' | 'preflight' | 'prove' | 'verified';
export type OwnershipProgress = { type: 'progress'; stage: OwnershipStage; fraction: number };

/** Construct a public progress event. Never forward worker-supplied fields verbatim. */
export function ownershipProgress(stage: OwnershipStage, fraction: number): OwnershipProgress | undefined {
  if (!['init', 'preflight', 'prove', 'verified'].includes(stage)
    || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return undefined;
  return { type: 'progress', stage, fraction };
}

export type OwnershipReply =
  | OwnershipProgress
  | { type: 'result'; ok: true; credential: string }
  | { type: 'result'; ok: false; error: OwnershipError; retryAfterMs?: number };

/** Private worker protocol. Chrome Ports serialize as JSON, so use a wipeable array.
 * Each hop refuses a job that carries any other key, such as a method or a pairing. */
export interface OwnershipJob {
  type: 'ownership-prove';
  id: number;
  account: number;
  credential: string;
  root: number[];
}
export type OwnershipJobReply =
  | (OwnershipProgress & { id: number })
  | { type: 'ownership-result'; id: number; ok: true; credential: string }
  | { type: 'ownership-result'; id: number; ok: false; error: 'failed' | 'unavailable' | 'timeout' };
