/**
 * Which submitted certificate transactions still owe the stake account a REST refresh.
 *
 * Gero Sync's account push is a partial projection: it never carries `drep_id` or the
 * pool, and `WalletBg.mergeAccountInfo` keeps a stored field the push leaves out. So
 * after the wallet's own vote delegation, pool delegation or (de)registration, the
 * stored delegation stays the old one until `refreshStakeAccountInfo()` reads the
 * account again, which on its own happens at most hourly. My governance then kept
 * naming the previous DRep for up to an hour after the new one was on chain.
 *
 * A submitted transaction with a certificate is expected here. Once Gero Sync has
 * confirmed it (its history row is no longer pending), the next pushes refresh the
 * account until two reads have SUCCEEDED, at least `MIN_REFRESH_GAP_MS` apart, because
 * the REST provider can index the block a little after Gero Sync pushes it. A failed
 * read is not counted, so a provider still lagging (`RegistrationUnavailable`) cannot
 * use up the refreshes. An expectation that never confirms is dropped after
 * `EXPECTATION_TTL_MS`.
 *
 * Expectations live in worker memory only: a worker restart between submit and
 * confirmation loses one, and the old delegation then shows until the hourly repair,
 * as before this existed. The worker's restart repair (`repairStakeAccountInfo` runs
 * on the first push after a start) usually covers that case anyway.
 */

export const EXPECTATION_TTL_MS = 30 * 60_000;
export const REFRESHES_AFTER_CONFIRM = 2;
export const MIN_REFRESH_GAP_MS = 15_000;

interface Expectation {
  submittedAt: number;
  refreshesAfterConfirm: number;
}

export class StakeAccountExpectations {
  private readonly pending = new Map<string, Expectation>();
  private lastRefreshAt: number | null = null;

  expect(txId: string, now: number): void {
    this.pending.set(txId, { submittedAt: now, refreshesAfterConfirm: 0 });
  }

  get size(): number {
    return this.pending.size;
  }

  ids(): string[] {
    return [...this.pending.keys()];
  }

  /**
   * Decides on one Gero Sync push. `confirmed` names the expected transactions whose
   * history row is confirmed now. Returns the ids a read of the account is due for now
   * (empty when none); pass them to `refreshed` once that read succeeded.
   */
  onPush(confirmed: ReadonlySet<string>, now: number): string[] {
    const due: string[] = [];
    for (const [id, expectation] of this.pending) {
      if (now - expectation.submittedAt > EXPECTATION_TTL_MS) {
        this.pending.delete(id);
      } else if (confirmed.has(id)) {
        due.push(id);
      }
    }
    if (due.length === 0) return [];
    if (this.lastRefreshAt !== null && now - this.lastRefreshAt < MIN_REFRESH_GAP_MS) return [];
    // Spaced by attempt, so a failing provider is not asked on every block.
    this.lastRefreshAt = now;
    return due;
  }

  /** A read started for `ids` succeeded: count it, and drop those that had their reads. */
  refreshed(ids: readonly string[]): void {
    for (const id of ids) {
      const expectation = this.pending.get(id);
      if (!expectation) continue;
      expectation.refreshesAfterConfirm += 1;
      if (expectation.refreshesAfterConfirm >= REFRESHES_AFTER_CONFIRM) this.pending.delete(id);
    }
  }
}
