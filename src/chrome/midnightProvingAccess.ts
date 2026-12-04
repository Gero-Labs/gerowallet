/**
 * Stops a connected site's DApp proving work the moment it loses access.
 *
 * A site's proving work outlives its request: browser jobs wait in the
 * prover's queue, uploads sit in the upload store, staged rows in IndexedDB,
 * and a "proof server needed" prompt may be parked. The proving handlers
 * re-check the whitelist on every request (requireMidnightProvingOrigin), but
 * a site that sends nothing more kept that work until it ran or expired.
 *
 * The one place every loss of access passes through is the background's
 * `walletStore`: disconnecting a site (the connected-sites list), logging out
 * and switching wallet all replace or edit `connectedDapps`, and locking sets
 * `isLocked`, which makes the gate refuse every site. This module watches
 * those two fields and, after each change, releases every origin with work
 * in flight that the gate would now refuse. It asks the same question the
 * gate asks (`allowed`), so the two cannot disagree.
 *
 * Chrome-free: the in-flight origins, the access check and the release are injected.
 */

import { watch, type WatchStopHandle } from 'vue';

export interface ProvingAccessDeps {
  /** Origins with proving work in flight (queued or running jobs, uploads, parked prompts). */
  origins(): Iterable<string>;
  /** Whether the proving gate would serve `origin` now. */
  allowed(origin: string): boolean;
  /** Drops everything `origin` has in flight. */
  release(origin: string): void;
}

/** Releases each in-flight origin that is no longer allowed. Returns the released origins. */
export function releaseRevokedProvingOrigins(deps: ProvingAccessDeps): string[] {
  const released: string[] = [];
  for (const origin of new Set(deps.origins())) {
    // OX Agent: [javascript-authorization-security] An origin the proving gate would refuse loses its in-flight work
    if (deps.allowed(origin)) continue;
    released.push(origin);
    try {
      deps.release(origin);
    } catch {
      // One origin's cleanup failing must not keep another's work alive.
    }
  }
  return released;
}

/**
 * Watches the store's connected sites and lock state (synchronously, so a
 * revoked site's queued jobs are dropped before anything else runs) and
 * releases what lost access after each change.
 */
export function watchMidnightProvingAccess(
  store: { connectedDapps?: unknown[]; isLocked: boolean },
  deps: ProvingAccessDeps,
): WatchStopHandle {
  return watch(
    () => [store.connectedDapps, store.isLocked],
    () => { releaseRevokedProvingOrigins(deps); },
    // Depth 2 from the tuple: the tuple, then the list's indices and length, so an
    // in-place splice is seen; the entries' own fields are not walked (depth 1 misses the splice).
    { deep: 2, flush: 'sync' },
  );
}
