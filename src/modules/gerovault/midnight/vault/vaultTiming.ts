/**
 * GeroVault on Midnight: the times of a pending change or recovery, as the node will judge them.
 *
 * The contract compares chain times only through block-time claims (`blockTimeGte`, `blockTimeLt`
 * in the compiled contract), and the node accepts a claim within `NODE_TIME_MARGIN` (30 s) of its
 * block time (`MIDNIGHT_VAULT_TIMING` in `../contracts.ts`, #1747). So every chain time T has two
 * sides, and the screen needs both:
 *
 * - "from T" (`applyOwners`, `applyPolicy`, `applyGuardians`, `applyRecovery`: block time >= the
 *   pending change's `executableAfter`): a call built from T + 30 s is accepted, but one may
 *   already land from T - 30 s. Whoever applies waits for the later time; whoever defends (owners
 *   facing a recovery) acts before the earlier one.
 * - "until T" (`applyRecovery`: block time < `expiresAfter`): a call is accepted only until
 *   T - 30 s, but one may still land until T + 30 s. `clearExpiredRecovery` (block time >=
 *   `expiresAfter`) is accepted from T + 30 s.
 *
 * Between the two sides nothing is certain, and the phases say so (`opening`, `closing`). Times are
 * unix seconds of this device's clock; the chain's own numbers are kept beside the derived ones.
 * Pure, no clock read: the caller passes `now`.
 */
import { MIDNIGHT_VAULT_TIMING, type UnixSeconds } from '../contracts';

const MARGIN = MIDNIGHT_VAULT_TIMING.NODE_TIME_MARGIN;

/**
 * A pending owner, policy or guardian change:
 * - `waiting`: no apply can land yet;
 * - `opening`: one may land, one built now may still be refused;
 * - `due`: an apply built now is accepted.
 */
export type MidnightChangePhase = 'waiting' | 'opening' | 'due';

export interface MidnightChangeTiming {
  /** The chain's `executableAfter`. */
  readonly executableAfter: UnixSeconds;
  /** `executableAfter - 30 s`: the soonest the node may accept an apply. */
  readonly earliestApplyAt: UnixSeconds;
  /** `executableAfter + 30 s`: an apply built from here on is accepted. */
  readonly applyFrom: UnixSeconds;
  readonly phase: MidnightChangePhase;
  /** Seconds until `applyFrom`, 0 once it has passed. */
  readonly secondsUntilApply: number;
}

/**
 * A pending recovery:
 * - `waiting`: no apply can land yet; owners can cancel at once;
 * - `opening`: an apply may land; owners cancel now;
 * - `applicable`: anyone's apply built now is accepted;
 * - `closing`: an apply may still land, one built now may be refused, and the clear is not open yet;
 * - `expired`: no apply can land any more; anyone can clear it.
 */
export type MidnightRecoveryPhase = 'waiting' | 'opening' | 'applicable' | 'closing' | 'expired';

export interface MidnightRecoveryTiming {
  /** The chain's `executableAfter`. */
  readonly executableAfter: UnixSeconds;
  /** The chain's `expiresAfter`. */
  readonly expiresAfter: UnixSeconds;
  /** `executableAfter - 30 s`: the soonest the node may accept an apply. Owners cancel before it. */
  readonly earliestApplyAt: UnixSeconds;
  /** `executableAfter + 30 s`: an apply built from here on is accepted. */
  readonly applyFrom: UnixSeconds;
  /** `expiresAfter - 30 s`: the last moment an apply built now is accepted. */
  readonly applyUntil: UnixSeconds;
  /** `expiresAfter + 30 s`: no apply can land after it, and `clearExpiredRecovery` is accepted. */
  readonly expiredAt: UnixSeconds;
  readonly phase: MidnightRecoveryPhase;
  /** Seconds until `earliestApplyAt`, 0 once it has passed: how long owners have to cancel for sure. */
  readonly secondsUntilEarliestApply: number;
  /** Seconds until `expiredAt`, 0 once it has passed. */
  readonly secondsUntilExpired: number;
}

/** Whether `value` is unix seconds (a non-negative safe integer). */
export function isUnixSeconds(value: unknown): value is UnixSeconds {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function seconds(value: unknown, what: string): UnixSeconds {
  if (!isUnixSeconds(value)) throw new TypeError(`${what} is unix seconds`);
  return value;
}

const until = (now: UnixSeconds, at: UnixSeconds) => Math.max(0, at - now);

/** The timing of a pending owner, policy or guardian change. */
export function changeTiming(executableAfter: UnixSeconds, now: UnixSeconds): MidnightChangeTiming {
  seconds(executableAfter, 'executableAfter');
  seconds(now, 'now');
  const earliestApplyAt = Math.max(0, executableAfter - MARGIN);
  const applyFrom = executableAfter + MARGIN;
  const phase: MidnightChangePhase = now >= applyFrom ? 'due' : now >= earliestApplyAt ? 'opening' : 'waiting';
  return Object.freeze({ executableAfter, earliestApplyAt, applyFrom, phase, secondsUntilApply: until(now, applyFrom) });
}

/** The timing of a pending recovery. */
export function recoveryTiming(executableAfter: UnixSeconds, expiresAfter: UnixSeconds, now: UnixSeconds): MidnightRecoveryTiming {
  seconds(executableAfter, 'executableAfter');
  seconds(expiresAfter, 'expiresAfter');
  seconds(now, 'now');
  const earliestApplyAt = Math.max(0, executableAfter - MARGIN);
  const applyFrom = executableAfter + MARGIN;
  const applyUntil = Math.max(0, expiresAfter - MARGIN);
  const expiredAt = expiresAfter + MARGIN;
  // Checked from the last phase back, so a window too short to hold a sure apply (applyUntil before
  // applyFrom) goes from opening straight to closing.
  const phase: MidnightRecoveryPhase = now >= expiredAt ? 'expired'
    : now >= applyUntil && now >= earliestApplyAt ? 'closing'
      : now >= applyFrom ? 'applicable'
        : now >= earliestApplyAt ? 'opening'
          : 'waiting';
  return Object.freeze({
    executableAfter,
    expiresAfter,
    earliestApplyAt,
    applyFrom,
    applyUntil,
    expiredAt,
    phase,
    secondsUntilEarliestApply: until(now, earliestApplyAt),
    secondsUntilExpired: until(now, expiredAt),
  });
}

/** Whether a cool-down that lasts until `cooldownUntil` (chain time, "from" side) may still hold at `now`. */
export function cooldownActive(cooldownUntil: UnixSeconds, now: UnixSeconds): boolean {
  seconds(cooldownUntil, 'cooldownUntil');
  seconds(now, 'now');
  return cooldownUntil > 0 && now < cooldownUntil + MARGIN;
}
