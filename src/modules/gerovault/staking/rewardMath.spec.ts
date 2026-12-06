// The rewards maths, case for case with the iOS app's StakingEpochMathTests (gero-ios), so both
// wallets show the same estimate and the same series for the same account; and the epoch clock
// against a preprod tip read live from Koios (epoch 328 at block time 1796117792).
import { describe, expect, it } from 'vitest';
import { currentEpoch, epochStartMs, lastEpochsSeries, nextRewardEstimate, parseRewardRows, rewardsPerEpoch, type RewardRow } from './rewardMath';

const reward = (epoch: number, lovelace: number): RewardRow => ({ epoch, lovelace: BigInt(lovelace) });

describe('the epoch clock', () => {
  it('agrees with the chain: preprod epoch 328 at a tip of 1796117792, mainnet epoch 208 at its Shelley start', () => {
    expect(currentEpoch('preprod', 1_796_117_792_000)).toBe(328);
    expect(currentEpoch('mainnet', 1_596_059_091_000)).toBe(208);
    expect(currentEpoch('mainnet', epochStartMs('mainnet', 500))).toBe(500);
    expect(currentEpoch('mainnet', epochStartMs('mainnet', 500) - 1000)).toBe(499);
  });
});

describe('the next-reward estimate', () => {
  it('averages the last ten paying epochs, skipping an epoch that paid nothing', () => {
    const rows = Array.from({ length: 15 }, (_, i) => reward(601 + i, (i + 1) * 1_000_000)).concat([reward(616, 0)]);
    expect(nextRewardEstimate(rows)).toEqual({ lovelace: 10_500_000n, sampleCount: 10 });
  });

  it('uses what history there is and sums a member and a leader reward of one epoch', () => {
    expect(nextRewardEstimate([reward(650, 2_000_000), reward(650, 1_000_000), reward(652, 1_000_000)])).toEqual({ lovelace: 2_000_000n, sampleCount: 2 });
    expect(rewardsPerEpoch([reward(650, 2), reward(650, 1)])).toEqual([{ epoch: 650, lovelace: 3n }]);
  });

  it('has no estimate without a paying epoch', () => {
    expect(nextRewardEstimate([])).toBeUndefined();
    expect(nextRewardEstimate([reward(650, 0), reward(651, 0)])).toBeUndefined();
  });
});

describe('the chart series', () => {
  it('is twenty contiguous epochs with zeros filled in', () => {
    const series = lastEpochsSeries([reward(655, 230_000), reward(650, 520_000), reward(640, 880_000)], 657);
    expect(series).toHaveLength(20);
    expect(series[0].epoch).toBe(636);
    expect(series.at(-1)?.epoch).toBe(655);
    expect(series.filter(r => r.lovelace > 0n).map(r => r.epoch)).toEqual([640, 650, 655]);
    expect(series.find(r => r.epoch === 651)?.lovelace).toBe(0n);
  });

  it('reaches the latest epoch that could have paid', () => {
    const series = lastEpochsSeries([reward(640, 1_000_000)], 660);
    expect(series.at(-1)?.epoch).toBe(658);
    expect(series[0].epoch).toBe(639);
  });

  it('ends at the latest reward without a current epoch', () => {
    expect(lastEpochsSeries([reward(612, 1), reward(605, 1)], undefined, 5).map(r => r.epoch)).toEqual([608, 609, 610, 611, 612]);
    expect(lastEpochsSeries([], undefined)).toEqual([]);
  });
});

describe('reading the provider rows', () => {
  it('takes epoch and amount, as a decimal string or a safe integer, and drops what does not read', () => {
    expect(parseRewardRows([{ epoch: 650, amount: '2000000', pool_id: 'pool1x' }, { epoch: 651, amount: 5 }, { epoch: -1, amount: '1' }, { epoch: 652, amount: '1.5' }, null]))
      .toEqual([reward(650, 2_000_000), reward(651, 5)]);
    expect(() => parseRewardRows({})).toThrow();
  });
});
