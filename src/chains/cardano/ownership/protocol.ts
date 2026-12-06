/** One request per dashboard port. No destination, path or secret key is accepted from the UI. */
export const OWNERSHIP_PORT = 'gero-ownership-proof-v1';
export type OwnershipRequest = { type: 'prove'; walletId: number; code?: string } & (
  | { password: string; passKeyPrf?: never }
  // Some older PassKey wallets also require a spending password or password-sealed TOTP.
  | { passKeyPrf: number[]; password?: string }
);
export type OwnershipError = 'disabled' | 'locked' | 'unsupported' | 'changed' | 'unauthorized'
  | 'throttled' | 'busy' | 'invalid' | 'failed' | 'cancelled' | 'unavailable';
export type OwnershipStage = 'init' | 'preflight' | 'prove' | 'verified';
export type OwnershipProgress = { type: 'progress'; stage: OwnershipStage; fraction: number };
export type OwnershipReply =
  | OwnershipProgress
  | { type: 'result'; ok: true; credential: string }
  | { type: 'result'; ok: false; error: OwnershipError; retryAfterMs?: number };

/** Private worker protocol. Chrome Ports serialize as JSON, so use a wipeable array. */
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
  | { type: 'ownership-result'; id: number; ok: false; error: 'failed' | 'unavailable' };
