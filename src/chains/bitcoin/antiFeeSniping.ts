/**
 * Anti-fee-sniping: the locktime Bitcoin Core gives a wallet's sends (`DiscourageFeeSniping`
 * in its wallet), so Gero's sends look like Core's and Sparrow's instead of carrying the
 * locktime 0 that marks them out, and so a miner re-mining the last block cannot take
 * them into it.
 *
 * Its locktime is one block below the tip Gero last heard of, and one time in ten a
 * random height up to 99 blocks lower still (as Core does, for transactions that were
 * delayed or held back). Core uses the tip itself; Gero learns the tip from gero-sync but
 * broadcasts through another server, and a node whose tip is one block behind refuses a
 * transaction locked to the new tip as non-final. A signed transaction cannot be rebuilt
 * on a hardware wallet, so the block of margin is kept. Its inputs must not be final
 * (sequence below 0xffffffff), which every send of Gero's already is (RBF).
 *
 * No tip, or one older than {@link MAX_TIP_AGE_MS}, gives 0 (no locktime), as Core does
 * when its chain is not current: a locktime from a stale tip says when the wallet was
 * last in touch.
 */

/** How old the tip's block may be for its height to set a locktime (Core: 8 hours). */
export const MAX_TIP_AGE_MS = 8 * 60 * 60 * 1000;

/** Locktimes at or above this are times, not heights (BIP-65 / consensus). */
const LOCKTIME_THRESHOLD = 500_000_000;

export interface TipForLocktime {
  /** Block height of the chain tip. */
  height: number;
  /** That block's timestamp, in milliseconds. */
  time: number;
}

/**
 * The locktime for a send built now: one below the tip's height (sometimes lower), or 0
 * when the tip is unknown or stale. `random` returns a number in [0, 1), as
 * `Math.random` does.
 */
export function antiFeeSnipingLocktime(
  tip: TipForLocktime | null | undefined,
  now: number,
  random: () => number = Math.random,
): number {
  if (!tip) return 0;
  const { height, time } = tip;
  if (!Number.isSafeInteger(height) || height <= 0 || height >= LOCKTIME_THRESHOLD) return 0;
  if (!Number.isFinite(time) || now - time > MAX_TIP_AGE_MS) return 0;
  const base = height - 1;
  if (random() < 0.1) {
    return Math.max(0, base - Math.floor(random() * 100));
  }
  return base;
}
