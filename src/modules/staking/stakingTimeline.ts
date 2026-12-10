/**
 * When a delegation made now starts earning, from the synced tip. Cardano counts stake at epoch
 * boundaries: a delegation made in epoch N is in the snapshot taken as N ends, earns in N + 2, and
 * N + 2's reward is paid as N + 4 starts. Pure, so the arithmetic is tested without a store.
 */
export interface TimelineInput {
  /** The tip's epoch and its slot within the epoch. */
  readonly epoch: number;
  readonly epochSlot: number;
  /** Slots per epoch and seconds per slot (genesis). */
  readonly epochSlots: number;
  readonly slotSeconds: number;
  /** Now, and when the tip's block was made (ms), so time since the tip is counted. */
  readonly nowMs: number;
  readonly tipTimeMs?: number;
}

export interface TimelineStep {
  readonly epoch: number;
  /** When the step happens (ms); for the first step, now. */
  readonly at: number;
}

export interface StakingTimeline {
  readonly delegate: TimelineStep;
  readonly snapshot: TimelineStep;
  readonly earning: TimelineStep;
  readonly firstReward: TimelineStep;
  /** Whole days from now to the first reward. */
  readonly daysToFirstReward: number;
}

export function stakingTimeline(input: TimelineInput): StakingTimeline | null {
  const { epoch, epochSlot, epochSlots, slotSeconds, nowMs } = input;
  if (![epoch, epochSlot, epochSlots, slotSeconds, nowMs].every(Number.isFinite) || epochSlots <= 0 || slotSeconds <= 0) return null;
  const epochMs = epochSlots * slotSeconds * 1000;
  const sinceTip = input.tipTimeMs ? Math.max(0, nowMs - input.tipTimeMs) : 0;
  const nextBoundary = nowMs + Math.max(0, (epochSlots - epochSlot) * slotSeconds * 1000 - sinceTip);
  const firstReward = { epoch: epoch + 4, at: nextBoundary + 3 * epochMs };
  return {
    delegate: { epoch, at: nowMs },
    snapshot: { epoch: epoch + 1, at: nextBoundary },
    earning: { epoch: epoch + 2, at: nextBoundary + epochMs },
    firstReward,
    daysToFirstReward: Math.round((firstReward.at - nowMs) / 86_400_000),
  };
}
