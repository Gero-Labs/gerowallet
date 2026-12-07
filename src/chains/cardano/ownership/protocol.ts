export const OWNERSHIP_TIMEOUT_MS = 30 * 60_000;

/** One request per dashboard port. No destination, path or secret key is accepted from the UI. */
export const OWNERSHIP_PORT = 'gero-ownership-proof-v1';
export type OwnershipMethod = 'browser' | 'cpu' | 'cuda';
/** `pairing` (native methods only) is the id of the Gero Prover pairing the user consented to. */
export type OwnershipRequest = { type: 'prove'; walletId: number; code?: string; method?: OwnershipMethod; pairing?: string } & (
  | { password: string; passKeyPrf?: never }
  // Some older PassKey wallets also require a spending password or password-sealed TOTP.
  | { passKeyPrf: number[]; password?: string }
);
export type OwnershipError = 'disabled' | 'locked' | 'unsupported' | 'changed' | 'unauthorized'
  | 'throttled' | 'busy' | 'timeout' | 'invalid' | 'failed' | 'cancelled' | 'unavailable' | 'nativeUnavailable' | 'nativeFailed' | 'nativeChanged' | 'nativeUncertain';
export type OwnershipStage = 'init' | 'preflight' | 'prove' | 'verified' | 'native' | 'verify';
export type OwnershipProgress = { type: 'progress'; stage: OwnershipStage; fraction: number };
// Only public ephemeral keys and authenticated ciphertext can cross the
// dashboard relay. The worker derives and retains all session secrets.
export type NativeEnvelope =
  | { type: 'hello'; v: 1; method: 'cpu' | 'cuda'; nonce: string }
  | { type: 'prove'; data: string };
export type OwnershipRelayRequest = { type: 'native-exchange'; packet: NativeEnvelope };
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
export interface OwnershipVerifyJob {
  type: 'ownership-verify';
  id: number;
  credential: string;
  challenge: string;
  proof: string;
}
export type OwnershipJobReply =
  | (OwnershipProgress & { id: number })
  | { type: 'ownership-result'; id: number; ok: true; credential: string }
  | { type: 'ownership-result'; id: number; ok: false; error: 'failed' | 'unavailable' | 'timeout' };
