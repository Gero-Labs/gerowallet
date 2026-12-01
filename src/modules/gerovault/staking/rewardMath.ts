/**
 * Staking rewards per epoch, and the next payout estimated from them: the same maths as the iOS
 * app's Staking tab (`gero-ios` `StakingEpochMath.swift`, `StakingRewardMath`), so both wallets show
 * the same figures for the same account.
 *
 * - An epoch can pay a member and a leader reward: they are summed per epoch.
 * - The estimate is the average of the latest `window` (10) epochs that paid. With nothing paid yet
 *   there is no estimate: the screen says so instead of inventing one.
 * - The series is the last `count` (20) epochs, contiguous and oldest first, with epochs that paid
 *   nothing as zero, ending at the newer of the latest reward and the latest epoch that could have
 *   paid by now (the current epoch minus the two-epoch payout lag).
 *
 * The epoch line comes from the network's clock alone: one-second Shelley slots, 432,000 a epoch.
 */
import type { VaultNetwork } from '@/shared/gerovault';

export const SLOTS_PER_EPOCH = 432_000;
/** Rewards earned in epoch N are paid at the start of epoch N + 2. */
export const REWARD_PAYOUT_LAG = 2;
/** Stake delegated in epoch D earns from D + 2; that reward is paid at the start of D + 4. */
export const FIRST_REWARD_LAG = 4;

/** The first Shelley epoch of each network, its first slot and that slot's Unix time (seconds). */
const SHELLEY: Readonly<Record<VaultNetwork, { epoch: number; slot: number; unixSeconds: number }>> = Object.freeze({
  mainnet: { epoch: 208, slot: 4_492_800, unixSeconds: 1_596_059_091 },
  preprod: { epoch: 4, slot: 86_400, unixSeconds: 1_655_769_600 },
  preview: { epoch: 0, slot: 0, unixSeconds: 1_666_656_000 },
});

/** The epoch that holds `nowMs` on `network`'s clock. */
export function currentEpoch(network: VaultNetwork, nowMs: number): number {
  const s = SHELLEY[network];
  const slot = s.slot + Math.max(0, Math.floor(nowMs / 1000) - s.unixSeconds);
  return s.epoch + Math.floor((slot - s.slot) / SLOTS_PER_EPOCH);
}

/** When epoch `epoch` starts, in Unix milliseconds. */
export function epochStartMs(network: VaultNetwork, epoch: number): number {
  const s = SHELLEY[network];
  return (s.unixSeconds + (epoch - s.epoch) * SLOTS_PER_EPOCH) * 1000;
}

/** One reward row as the provider lists it. */
export interface RewardRow {
  readonly epoch: number;
  readonly lovelace: bigint;
}

export interface EpochReward {
  readonly epoch: number;
  readonly lovelace: bigint;
}

/** Rewards summed per epoch, newest first. */
export function rewardsPerEpoch(rows: readonly RewardRow[]): EpochReward[] {
  const totals = new Map<number, bigint>();
  for (const row of rows) totals.set(row.epoch, (totals.get(row.epoch) ?? 0n) + row.lovelace);
  return [...totals.entries()].map(([epoch, lovelace]) => ({ epoch, lovelace })).sort((a, b) => b.epoch - a.epoch);
}

export interface RewardEstimate {
  readonly lovelace: bigint;
  /** How many paying epochs the average is over (1 to the window). */
  readonly sampleCount: number;
}

/** The average of the latest `window` epochs that paid, or undefined when none has. */
export function nextRewardEstimate(rows: readonly RewardRow[], window = 10): RewardEstimate | undefined {
  const paying = rewardsPerEpoch(rows).filter(r => r.lovelace > 0n).slice(0, window);
  if (paying.length === 0) return undefined;
  const total = paying.reduce((sum, r) => sum + r.lovelace, 0n);
  return { lovelace: total / BigInt(paying.length), sampleCount: paying.length };
}

/** The last `count` epochs, contiguous and oldest first, with epochs that paid nothing as zero. */
export function lastEpochsSeries(rows: readonly RewardRow[], current: number | undefined, count = 20): EpochReward[] {
  const latestPaid = rows.length > 0 ? Math.max(...rows.map(r => r.epoch)) : undefined;
  const latestPossible = current === undefined ? undefined : current - REWARD_PAYOUT_LAG;
  const ends = [latestPaid, latestPossible].filter((e): e is number => e !== undefined);
  if (count <= 0 || ends.length === 0) return [];
  const end = Math.max(...ends);
  const totals = new Map(rewardsPerEpoch(rows).map(r => [r.epoch, r.lovelace]));
  return Array.from({ length: count }, (_, i) => end - count + 1 + i).map(epoch => ({ epoch, lovelace: totals.get(epoch) ?? 0n }));
}

/** Reads a provider's reward rows (`/api/account/rewards`): `epoch` and `amount` in lovelace. Rows that do not read are dropped. */
export function parseRewardRows(raw: unknown): RewardRow[] {
  if (!Array.isArray(raw)) throw new TypeError('The reward history does not read');
  const rows: RewardRow[] = [];
  for (const item of raw) {
    const row = item as { epoch?: unknown; amount?: unknown } | null;
    const epoch = row?.epoch;
    const amount = typeof row?.amount === 'number' && Number.isSafeInteger(row.amount) ? String(row.amount) : row?.amount;
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) continue;
    if (typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(amount)) continue;
    rows.push({ epoch, lovelace: BigInt(amount) });
  }
  return rows;
}
