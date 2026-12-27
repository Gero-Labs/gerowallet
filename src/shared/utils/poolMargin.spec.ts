import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { poolMarginLabel, poolMarginPercent } from './poolMargin';

describe('poolMarginPercent', () => {
  it.each([
    [0, '0'],
    [0.0049, '0.49'],
    [0.015, '1.5'],
    [0.029, '2.9'],
    [0.07, '7'],
    [0.9999, '99.99'],
    [1, '100'],
    ['0.05', '5'],
  ])('turns the on-chain fraction %s into %s percent', (margin, percent) => {
    expect(poolMarginPercent(margin)).toBe(percent);
  });

  it.each([null, undefined, '', 'n/a'])('gives a dash for %s, never a free pool', margin => {
    expect(poolMarginPercent(margin)).toBe('—');
  });
});

describe('poolMarginLabel', () => {
  it('carries the sign, and none beside the dash of an unreadable margin', () => {
    expect(poolMarginLabel(0.015)).toBe('1.5%');
    expect(poolMarginLabel(0)).toBe('0%');
    expect(poolMarginLabel(null)).toBe('—');
  });
});

describe('screens that show a pool fee', () => {
  it.each([
    ['the pool list', 'modules/staking/Staking.vue', 2],
    ['the staking card', 'modules/dashboard/components/StakingCard.vue', 1],
    ['the side panel pool sheet', 'sidepanel/components/staking/PoolListView.vue', 1],
    ['the vault pool picker', 'modules/gerovault/staking/VaultStakingPanel.vue', 1],
  ])('%s converts the margin everywhere it shows it', (_what, path, count) => {
    const source = readFileSync(resolve(__dirname, '../..', path), 'utf8');
    expect(source.match(/poolMargin(?:Label|Percent)\(\w+\.margin\)/g) ?? []).toHaveLength(count);
    expect(source.match(/\w+\.margin\b(?!-)/g) ?? []).toHaveLength(count);
  });
});
