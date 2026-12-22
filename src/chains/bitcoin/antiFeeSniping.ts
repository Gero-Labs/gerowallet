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
 *
 * A send that spends only Taproot coins sometimes takes a relative lock on one input
 * instead (BIP-326, {@link antiFeeSniping}).
 */

/** How old the tip's block may be for its height to set a locktime (Core: 8 hours). */
export const MAX_TIP_AGE_MS = 8 * 60 * 60 * 1000;

/** Locktimes at or above this are times, not heights (BIP-65 / consensus). */
const LOCKTIME_THRESHOLD = 500_000_000;

/** The most blocks a relative lock in nSequence can count (BIP-68: 16 bits). */
const MAX_RELATIVE_BLOCKS = 65_535;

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
  const height = currentTipHeight(tip, now);
  if (height === null) return 0;
  const base = height - 1;
  if (random() < 0.1) {
    return Math.max(0, base - Math.floor(random() * 100));
  }
  return base;
}

/** The tip's height while it is current and a valid block height, else null. */
function currentTipHeight(tip: TipForLocktime | null | undefined, now: number): number | null {
  if (!tip) return null;
  const { height, time } = tip;
  if (!Number.isSafeInteger(height) || height <= 0 || height >= LOCKTIME_THRESHOLD) return null;
  if (!Number.isFinite(time) || now - time > MAX_TIP_AGE_MS) return null;
  return height;
}

/** One input of a send, as BIP-326 weighs it. */
export interface SnipingInput {
  /** Whether it spends a Taproot (P2TR) output. */
  taproot: boolean;
  /** Height of the block that holds the coin, null when unconfirmed or unknown. */
  height: number | null;
}

/** The fields a send gets: a locktime, or (locktime 0) one input's relative lock. */
export interface AntiFeeSnipingFields {
  locktime: number;
  /** The input whose nSequence is set to `sequence` blocks (BIP-68, which also signals RBF). */
  relative?: { input: number; sequence: number };
}

/**
 * BIP-326: a send that spends only Taproot coins sets, half the time, a relative lock on one
 * random input instead of the locktime, so Taproot sends look like the off-chain protocols'
 * (which use nSequence) and still discourage fee sniping. The lock is the input's depth less
 * one block, the margin {@link antiFeeSnipingLocktime} keeps, never below 1, and one time in ten
 * up to 99 blocks less. Any input that is not Taproot, not confirmed at a known height, or deeper
 * than nSequence counts (65_535 blocks) takes the locktime, as BIP-326 says, and so does a send
 * that may not use a relative lock (`relativeAllowed` false: no RBF, or a Payjoin). No current tip sets
 * neither. `random` returns a number in [0, 1), as `Math.random` does.
 *
 * A coin's height comes from the sync server, as the tip does. A wrong one can only make the
 * lock too long, which the network refuses at broadcast (non-BIP68-final): nothing is sent.
 */
export function antiFeeSniping(
  tip: TipForLocktime | null | undefined,
  inputs: readonly SnipingInput[],
  now: number,
  relativeAllowed: boolean,
  random: () => number = Math.random,
): AntiFeeSnipingFields {
  const height = currentTipHeight(tip, now);
  if (height === null) return { locktime: 0 };
  const depths = inputs.map((input) => {
    const at = input.height;
    if (!input.taproot || at === null || !Number.isSafeInteger(at) || at <= 0 || at > height) return null;
    const depth = height - at + 1;
    return depth <= MAX_RELATIVE_BLOCKS ? depth : null;
  });
  if (!relativeAllowed || depths.length === 0 || depths.some((depth) => depth === null) || random() < 0.5) {
    return { locktime: antiFeeSnipingLocktime(tip, now, random) };
  }
  const input = Math.min(depths.length - 1, Math.floor(random() * depths.length));
  let sequence = Math.max(1, (depths[input] as number) - 1);
  if (random() < 0.1) {
    sequence = Math.max(1, sequence - Math.floor(random() * 100));
  }
  return { locktime: 0, relative: { input, sequence } };
}
