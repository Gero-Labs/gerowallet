import { describe, expect, it } from 'vitest';
import { toCashbackClaimable } from './cashback-api';

describe('toCashbackClaimable', () => {
  it('reads the eligible amounts', () => {
    expect(toCashbackClaimable({ data: { eligible: [{ tokenSymbol: 'ADA', tokenAmount: 3.5, totalEstimatedUsd: 1 }] } }))
      .toEqual([{ symbol: 'ADA', amount: 3.5 }]);
  });

  it('leaves out anything that is not a positive amount of a named token', () => {
    const eligible = [null, {}, { tokenSymbol: 'ADA', tokenAmount: 0 }, { tokenSymbol: 'ADA', tokenAmount: 'x' }, { tokenAmount: 5 }];
    expect(toCashbackClaimable({ data: { eligible } })).toEqual([]);
    for (const raw of [null, undefined, 'x', {}, { data: null }, { data: { eligible: 'x' } }]) expect(toCashbackClaimable(raw)).toEqual([]);
  });
});
