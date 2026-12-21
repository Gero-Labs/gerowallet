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
 * account, twice, at least `MIN_REFRESH_GAP_MS` apart, because the REST provider can
 * index the block a little after Gero Sync pushes it. An expectation that never
 * confirms is dropped after `EXPECTATION_TTL_MS`.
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
   * history row is confirmed now. Returns true when the account should be read again.
   */
  onPush(confirmed: ReadonlySet<string>, now: number): boolean {
    let due = false;
    for (const [id, expectation] of this.pending) {
      if (now - expectation.submittedAt > EXPECTATION_TTL_MS) {
        this.pending.delete(id);
      } else if (confirmed.has(id)) {
        due = true;
      }
    }
    if (!due) return false;
    if (this.lastRefreshAt !== null && now - this.lastRefreshAt < MIN_REFRESH_GAP_MS) return false;
    this.lastRefreshAt = now;
    for (const id of confirmed) {
      const expectation = this.pending.get(id);
      if (!expectation) continue;
      expectation.refreshesAfterConfirm += 1;
      if (expectation.refreshesAfterConfirm >= REFRESHES_AFTER_CONFIRM) this.pending.delete(id);
    }
    return true;
  }
}
