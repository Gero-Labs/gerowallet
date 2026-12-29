import { describe, expect, it } from 'vitest';
import type { RuneBalance } from '@/api/ordinals-api';
import { mergeRuneBalances, ordinalsAddresses } from './ordinalsHoldings';

describe('ordinalsAddresses', () => {
  it('asks about the first address, its Taproot twin and every address holding coins, once each', () => {
    expect(ordinalsAddresses('a', 'tap', [{ address: 'b' }, { address: 'a' }, { address: 'b' }, {}])).toEqual(['a', 'tap', 'b']);
    expect(ordinalsAddresses('', null, [])).toEqual([]);
  });

  it('asks about 20 at most', () => {
    expect(ordinalsAddresses('a', null, Array.from({ length: 50 }, (_, i) => ({ address: `x${i}` })))).toHaveLength(20);
  });
});

describe('mergeRuneBalances', () => {
  it('adds up one rune held on two addresses', () => {
    const held = (id: string, balance: string) => ({ rune: { id }, balance }) as RuneBalance;
    expect(mergeRuneBalances([[held('1:1', '5'), held('2:2', '1')], null, [held('1:1', '9007199254740993')]]))
      .toEqual([held('1:1', '9007199254740998'), held('2:2', '1')]);
  });
});
