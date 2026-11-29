/**
 * "Your sync" on the vault screen: whether what this device shows of the vault is fresh. Fresh
 * means the last read of the vault's address answered, and answered recently; anything else is
 * stale, and the tile says how long ago the last good read was. Pure.
 */

/** A read older than this is stale: a block arrives about every 20 seconds, and each one triggers a read. */
export const SYNC_STALE_MS = 3 * 60 * 1000;

export interface VaultSyncInput {
  /** When the vault's address last answered (ms); undefined before the first answer. */
  readonly lastReadMs: number | undefined;
  /** The last read failed or no reader is available. */
  readonly failed: boolean;
  readonly nowMs: number;
}

export interface VaultSyncState {
  readonly state: 'fresh' | 'stale' | 'reading';
  /** Whole seconds since the last good read; undefined before the first. */
  readonly agoSeconds?: number;
}

export function vaultSyncState(input: VaultSyncInput): VaultSyncState {
  if (input.lastReadMs === undefined) return { state: input.failed ? 'stale' : 'reading' };
  const agoSeconds = Math.max(0, Math.floor((input.nowMs - input.lastReadMs) / 1000));
  const fresh = !input.failed && input.nowMs - input.lastReadMs <= SYNC_STALE_MS;
  return { state: fresh ? 'fresh' : 'stale', agoSeconds };
}

/** `40s`, `3m`, `2h`: how long ago, for the tile's second line. */
export function agoText(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds / 3600)}h`;
}
