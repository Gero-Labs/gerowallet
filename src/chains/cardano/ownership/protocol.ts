export const OWNERSHIP_TIMEOUT_MS = 30 * 60_000;

/** One request per dashboard port. No destination, path or secret key is accepted from the UI. */
export const OWNERSHIP_PORT = 'gero-ownership-proof-v1';
/** Accept either legacy browser selection at the boundary. Both always use the CPU. */
export type OwnershipMethod = 'browser' | 'browser-cpu';
export type OwnershipBackend = 'cpu';
export type OwnershipRequest = { type: 'prove'; walletId: number; code?: string; method?: OwnershipMethod } & (
  | { password: string; passKeyPrf?: never }
  // Some older PassKey wallets also require a spending password or password-sealed TOTP.
  | { passKeyPrf: number[]; password?: string }
);
export type OwnershipError = 'disabled' | 'locked' | 'unsupported' | 'changed' | 'unauthorized'
  | 'throttled' | 'busy' | 'timeout' | 'invalid' | 'failed' | 'cancelled' | 'unavailable';
export type OwnershipStage = 'init' | 'preflight' | 'prove' | 'verified';
export type OwnershipProgress = {
  type: 'progress';
  stage: OwnershipStage;
  fraction: number;
  backend?: OwnershipBackend;
};

/** Construct a public progress event. Never forward worker-supplied fields verbatim. */
export function ownershipProgress(
  stage: OwnershipStage, fraction: number, backend?: OwnershipBackend,
): OwnershipProgress | undefined {
  if (!['init', 'preflight', 'prove', 'verified'].includes(stage)
    || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return undefined;
  const progress: OwnershipProgress = { type: 'progress', stage, fraction };
  if (backend === 'cpu') progress.backend = backend;
  return progress;
}

export type OwnershipReply =
  | OwnershipProgress
  | { type: 'result'; ok: true; credential: string }
  | { type: 'result'; ok: false; error: OwnershipError; retryAfterMs?: number };

/** Private worker protocol. Chrome Ports serialize as JSON, so use a wipeable array. */
export interface OwnershipJob {
  type: 'ownership-prove';
  id: number;
  method: OwnershipMethod;
  account: number;
  credential: string;
  root: number[];
}
export type OwnershipJobReply =
  | (OwnershipProgress & { id: number })
  | { type: 'ownership-result'; id: number; ok: true; credential: string }
  | { type: 'ownership-result'; id: number; ok: false; error: 'failed' | 'unavailable' | 'timeout' };
